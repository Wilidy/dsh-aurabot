import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { devNull } from 'node:os'
import { copyFile, link, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDir } from '../../../src/core/store/index.ts'
import { pushHooks, redact, prunePlan, type LogSink, type PushTarget } from './push-common.ts'
import { pushBackupWebdav } from './webdav.ts'

export {
  type PushHooks,
  pushHooks,
  redact,
  prunePlan,
  type LogSink,
  type RepoRef,
  type PushTarget,
} from './push-common.ts'
export { listWebdavBackups, downloadWebdavBackup } from './webdav.ts'

const workDir = () => dataDir('backups', '.gitee')

const archiveRoot = (wd) => join(wd, 'backups')
const baseOf = (name) => name.replace(/\.zip(\.part\d+)?$/, '')
const GIT_TIMEOUT = 30 * 60 * 1000
const SPLIT_MAX_DEFAULT = 95 * 1024 * 1024
const MARKER = '.aurabot-backup-marker'

const NAME_RE = /^[A-Za-z0-9_.-]+$/

const BRANCH_RE = /^[A-Za-z0-9._/-]+$/

const cleanUrl = (r) => `https://gitee.com/${r.owner}/${r.repo}.git`

const HELPER_USER_RE = /^[\w.-]{1,64}$/

export function gitEnv(token: string, username = ''): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '2',
  }

  if (process.platform !== 'win32') env.GIT_CONFIG_GLOBAL = devNull

  env.GIT_AUTHOR_NAME = 'Aurabot'
  env.GIT_AUTHOR_EMAIL = 'aurabot@localhost'
  env.GIT_COMMITTER_NAME = 'Aurabot'
  env.GIT_COMMITTER_EMAIL = 'aurabot@localhost'
  env.AURABOT_GITEE_TOKEN = token

  const user = HELPER_USER_RE.test(String(username)) ? String(username) : 'oauth2'
  env.GIT_CONFIG_KEY_0 = 'credential.helper'

  env.GIT_CONFIG_VALUE_0 = ''
  env.GIT_CONFIG_KEY_1 = 'credential.helper'
  env.GIT_CONFIG_VALUE_1 = `!f() { if [ "$1" = get ]; then printf '%s\\n' "username=${user}" "password=$AURABOT_GITEE_TOKEN"; fi; }; f`
  return env
}

export interface GitResult {
  code: number
  out: string
  err: string
}

interface RunGitOptions {
  cwd: string
  token: string
  username?: string
  onLog?: LogSink
}

function runGit(
  args: string[],
  { cwd, token, username = '', onLog = () => {} }: RunGitOptions,
): Promise<GitResult> {
  const doSpawn = pushHooks.spawn || spawn
  return new Promise<GitResult>((resolve) => {
    const child = doSpawn('git', args, { cwd, windowsHide: true, env: gitEnv(token, username) })
    let out = ''
    let err = ''
    let done = false
    const timer = setTimeout(() => {
      done = true
      try {
        child.kill()
      } catch {}
      resolve({
        code: -1,
        out: redact(out, token),
        err: redact(err, token) + '\n超时：半小时还没推完，先断了',
      })
    }, GIT_TIMEOUT)
    child.stdout?.on('data', (d) => {
      out += d
    })
    child.stderr?.on('data', (d) => {
      err += d
    })
    child.on('error', (error) => {
      if (!done) {
        done = true
        clearTimeout(timer)
        resolve({ code: -1, out: redact(out, token), err: redact(error.message, token) })
      }
    })
    child.on('close', (code) => {
      if (!done) {
        done = true
        clearTimeout(timer)
        resolve({ code: code ?? -1, out: redact(out, token), err: redact(err, token) })
      }
    })
  }).then((r) => {
    onLog(r)
    return r
  })
}

export async function hasLocalGit() {
  return (await runGit(['--version'], { cwd: process.cwd(), token: '' })).code === 0
}

export async function recordLocalBackup({ file, name }: { file: string; name: string }) {
  const cwd = dataDir('backups', '.local-git')
  mkdirSync(cwd, { recursive: true })
  const git = async (args: string[]) => {
    const result = await runGit(args, { cwd, token: '' })
    if (result.code !== 0) throw new Error(result.err.trim() || 'Git 操作失败')
    return result.out.trim()
  }
  if (!existsSync(join(cwd, '.git'))) await git(['init', '--quiet'])
  const snapshot = 'backup.zip'
  // Replace the working copy atomically. Never write through a link to the previous export.
  const tmp = join(cwd, randomUUID() + '.tmp')
  try {
    await link(file, tmp).catch(async error => {
      if (!['EPERM', 'EACCES', 'EXDEV', 'ENOTSUP', 'ENOSYS'].includes(error.code)) throw error
      await copyFile(file, tmp)
    })
    await rename(tmp, join(cwd, snapshot))
  } finally {
    await rm(tmp, { force: true })
  }
  await git(['add', '--', snapshot])
  const changed = await git(['diff', '--cached', '--name-only', '--', snapshot])
  if (changed) await git(['commit', '-m', name, '--', snapshot])
  return git(['rev-parse', '--short', 'HEAD'])
}

const human = (r, what) => {
  if (/git.*不是内部或外部命令|ENOENT|command not found/i.test(r.err + r.out))
    return `这台电脑没装 git（${what} 失败）。装一个 git 再试：https://git-scm.com/downloads`
  if (/could not read Username|terminal prompts disabled/i.test(r.err))
    return 'Gitee 认证失败：检查仓库 owner/令牌权限；当前使用 HTTPS 用户名+私人令牌认证，不会把令牌写进 URL 或 .git/config'
  if (/Authentication failed|403|401/i.test(r.err))
    return 'Gitee 令牌不对或过期了：去 Gitee 设置→私人令牌重新生成一个，填进面板再试'
  if (/not found|does not appear to be a git repository|repository.*not.*exist/i.test(r.err))
    return 'Gitee 上找不到这个仓库：确认仓库名没写错，或在 Gitee 上先建一个（私有的）'
  if (/pre-receive hook declined/i.test(r.err + r.out))
    return 'Gitee 拒收了这次推送：多半是单文件超过 100MB（超过 95MB 会自动分卷，还报这个就是仓库容量满了，去 Gitee 清掉一些旧提交或调小「远端留几份」）'
  const detail = (r.err || r.out || '').trim().split('\n').filter(Boolean).slice(-3).join('；')
  return `${what}失败${detail ? '：' + detail : ''}`
}

async function giteeApi(r, path, init) {
  const doFetch = pushHooks.fetch || fetch
  const token = String(r.token || '')
  const url = `https://gitee.com/api/v5${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`
  let res
  try {
    res = await doFetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) })
  } catch (error) {
    throw new Error(redact('Gitee 接口连不上：' + (error?.message || error), token))
  }
  return res
}

export async function assertPrivate(r, action = '推送') {
  const token = String(r.token || '')
  const res = await giteeApi(
    r,
    `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`,
    { method: 'GET' },
  )
  if (res.status === 404) return { exists: false }
  if (!res.ok)
    throw new Error(
      'Gitee 仓库校验失败（HTTP ' +
        res.status +
        '）：令牌可能不对，或没有 repo 读权限，去 Gitee 设置→私人令牌检查一下',
    )
  let info
  try {
    info = await res.json()
  } catch (error) {
    throw new Error(
      redact('Gitee 仓库校验失败：返回内容读不出来（' + (error?.message || error) + '）', token),
    )
  }
  if (info.private !== true)
    throw new Error(
      `Gitee 仓库 ${r.owner}/${r.repo} 不是私有仓库，已拒绝${action}。备份包含聊天记录、记忆和账号凭证，请先把仓库改成私有或换用私有仓库。`,
    )
  return { exists: true }
}

async function createRepo(r) {
  const res = await giteeApi(r, '/user/repos', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: r.repo, private: true, auto_init: false }),
  })
  if (!res.ok)
    throw new Error(
      'Gitee 上自动建仓库失败（HTTP ' +
        res.status +
        '）：令牌可能没有 projects 权限，去 Gitee 手动建一个私有仓库再试',
    )
}

async function ensureRemote(wd: string, r: PushTarget, token: string, onLog: LogSink) {
  let git = await runGit(['remote', 'set-url', 'origin', cleanUrl(r)], {
    cwd: wd,
    token,
    username: r.owner,
    onLog,
  })
  if (git.code !== 0) {
    git = await runGit(['remote', 'add', 'origin', cleanUrl(r)], {
      cwd: wd,
      token,
      username: r.owner,
      onLog,
    })
    if (git.code !== 0) throw new Error(human(git, 'git remote'))
  }

  let config = ''
  try {
    config = readFileSync(join(wd, '.git', 'config'), 'utf8')
  } catch {}
  if (token && config.includes(token)) {
    rmSync(join(wd, '.git'), { recursive: true, force: true })
    throw new Error(
      '检测到推送中转目录里残留了明文令牌（旧版本写的），已把中转目录清掉。重新点一次「立即推送」就会用干净方式重建',
    )
  }
}

async function resetHistory(
  wd: string,
  r: PushTarget,
  name: string,
  version: string,
  token: string,
  onLog: LogSink,
) {
  rmSync(join(wd, '.git'), { recursive: true, force: true })
  let git = await runGit(['init', '-b', r.branch || 'master'], {
    cwd: wd,
    token,
    username: r.owner,
    onLog,
  })
  if (git.code !== 0) throw new Error(human(git, 'git init'))
  git = await runGit(['remote', 'add', 'origin', cleanUrl(r)], {
    cwd: wd,
    token,
    username: r.owner,
    onLog,
  })
  if (git.code !== 0) throw new Error(human(git, 'git remote'))
  await runGit(['add', '-A'], { cwd: wd, token, username: r.owner, onLog })
  const commit = await runGit(
    [
      'commit',
      '-m',
      `backup ${name}${version ? ' (aurabot v' + version + ')' : ''} (clean history)`,
    ],
    { cwd: wd, token, username: r.owner, onLog },
  )
  if (commit.code !== 0 && !/nothing to commit/i.test(commit.err + commit.out))
    throw new Error(human(commit, 'git commit'))
}

export async function pushBackup(remote, options = {}) {
  const r = remote || {}
  if (String(r.provider || 'gitee') === 'webdav') return pushBackupWebdav(r, options)
  return pushBackupGitee(r, options)
}
async function pushBackupGitee(
  r: PushTarget,
  { version = '', onLog = () => {} }: { onLog?: LogSink; version?: string } = {},
) {
  const token = String(r.token || '')
  if (!r.owner || !r.repo) throw new Error('先在面板填 Gitee 用户名和仓库名')
  if (!token) throw new Error('先在面板填 Gitee 私人令牌（要 projects + repo 权限）')

  if (!NAME_RE.test(String(r.owner)))
    throw new Error(
      'Gitee 用户名格式不对：只能用字母、数字、点、下划线和连字符（去 Gitee 主页确认一下那串 ID）',
    )
  if (!NAME_RE.test(String(r.repo)))
    throw new Error(
      '仓库名格式不对：只能用字母、数字、点、下划线和连字符，不能带路径或特殊字符（如 ../other、a/b、a?b）',
    )
  const branch = String(r.branch || 'master')
  if (
    !BRANCH_RE.test(branch) ||
    branch.includes('..') ||
    branch.startsWith('-') ||
    branch.startsWith('/')
  )
    throw new Error(
      '分支名格式不对：只能用字母、数字、点、下划线、连字符和斜杠，且不能以 - 或 .. 开头',
    )
  const dir = join(dataDir('backups'))
  const zips = existsSync(dir)
    ? readdirSync(dir)
        .filter((n) => /^aurabot-backup-\d{8}-\d{4}\.zip$/.test(n))
        .sort()
        .reverse()
    : []
  if (!zips.length) throw new Error('还没有备份文件：先「立即备份」一次，或等每天到点自动打包')
  const name = zips[0]
  const base = baseOf(name)
  const wd = workDir()
  mkdirSync(wd, { recursive: true })
  const root = archiveRoot(wd)
  mkdirSync(root, { recursive: true })

  for (const f of readdirSync(wd).filter((f) =>
    /^aurabot-backup-\d{8}-\d{4}\.zip(\.part\d+)?$/.test(f),
  )) {
    const b = baseOf(f)
    mkdirSync(join(root, b), { recursive: true })
    try {
      renameSync(join(wd, f), join(root, b, f))
    } catch {
      copyFileSync(join(wd, f), join(root, b, f))
      rmSync(join(wd, f), { force: true })
    }
  }

  if (!existsSync(join(wd, '.git'))) {
    let git = await runGit(['init', '-b', branch], { cwd: wd, token, username: r.owner, onLog })
    if (git.code !== 0) throw new Error(human(git, 'git init'))
    git = await runGit(['remote', 'add', 'origin', cleanUrl(r)], {
      cwd: wd,
      token,
      username: r.owner,
      onLog,
    })
    if (git.code !== 0) throw new Error(human(git, 'git remote'))
  } else {
    await ensureRemote(wd, r, token, onLog)
  }

  onLog({ out: '推送前校验目标仓库私有性…' })
  let exists = await assertPrivate(r)
  if (!exists.exists) {
    if (r.autoCreate !== false) {
      onLog({ err: '远端没有仓库，试着自动建一个私有的…' })
      await createRepo(r)
      exists = await assertPrivate(r)
      if (!exists.exists)
        throw new Error(
          '自动建仓后仍然查不到这个仓库：去 Gitee 网页上看一眼（可能是网络延迟），稍后重试',
        )
    } else {
      throw new Error('Gitee 上找不到这个仓库：确认仓库名没写错，或在 Gitee 上先建一个（私有的）')
    }
  }

  let check = await runGit(['ls-remote', '--heads', 'origin'], {
    cwd: wd,
    token,
    username: r.owner,
    onLog,
  })
  if (check.code !== 0) throw new Error(human(check, '连接仓库'))

  if (!existsSync(join(wd, MARKER)))
    writeFileSync(
      join(wd, MARKER),
      `aurabot 云备份推送中转目录\n目标：gitee.com/${r.owner}/${r.repo}\n远端仓库根的同名文件用来识别「这是备份专用仓」。\n`,
    )
  const remoteHasContent = /refs\/heads\//.test(check.out || '')
  const mayAutoForce = r.autoCreate !== false && (r.forceOverwrite === true || !remoteHasContent)
  const refuseAutoForce = (why) => {
    throw new Error(
      why +
        '。为安全起见不会自动覆盖：确认这个仓库确实是备份专用（空仓或本来就是备份仓）后，到面板云备份里勾上「允许覆盖已有内容的仓库」再推',
    )
  }

  const dirs = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
  const plan = prunePlan(
    [...dirs.filter((d) => d !== base), base],
    Math.max(1, Math.round(Number(r.keep) || 7)),
  )
  for (const old of plan.drop) {
    rmSync(join(root, old), { recursive: true, force: true })
    await runGit(['rm', '-r', '-f', '--ignore-unmatch', `backups/${old}`], {
      cwd: wd,
      token,
      username: r.owner,
      onLog,
    })
  }

  const outDir = join(root, base)
  mkdirSync(outDir, { recursive: true })
  const splitMax = pushHooks.splitMax || SPLIT_MAX_DEFAULT
  const size = statSync(join(dir, name)).size
  const pushed = []
  if (size <= splitMax) {
    copyFileSync(join(dir, name), join(outDir, name))
    pushed.push(name)
  } else {
    const data = await readFile(join(dir, name))
    const count = Math.ceil(size / splitMax)
    for (let i = 0; i < count; i++) {
      const part = `${name}.part${String(i + 1).padStart(2, '0')}`
      await writeFile(
        join(outDir, part),
        data.subarray(i * splitMax, Math.min(size, (i + 1) * splitMax)),
      )
      pushed.push(part)
    }

    for (const stale of readdirSync(outDir).filter((f) => !pushed.includes(f))) {
      rmSync(join(outDir, stale), { force: true })
      await runGit(['rm', '-f', '--ignore-unmatch', `backups/${base}/${stale}`], {
        cwd: wd,
        token,
        username: r.owner,
        onLog,
      })
    }
  }
  await runGit(['add', '-A'], { cwd: wd, token, username: r.owner, onLog })

  let commit = await runGit(
    ['commit', '-m', `backup ${name}${version ? ' (aurabot v' + version + ')' : ''}`],
    { cwd: wd, token, username: r.owner, onLog },
  )
  if (commit.code !== 0 && !/nothing to commit/i.test(commit.err + commit.out))
    throw new Error(human(commit, 'git commit'))
  const doPush = (extra = []) =>
    runGit(['push', '-u', 'origin', 'HEAD:' + branch, ...extra], {
      cwd: wd,
      token,
      username: r.owner,
      onLog,
    })
  const declined = (p) => /pre-receive hook declined/i.test(p.err + p.out)
  const diverged = (p) => /fetch first|non-fast-forward/i.test(p.err + p.out)
  let push = await doPush()
  if (declined(push)) {
    if (!mayAutoForce)
      refuseAutoForce(
        'Gitee 拒收了这次推送：要清掉远端历史重推（多半是以前失败尝试留下的超限大文件）',
      )
    onLog({ err: '被 Gitee 拒收：推送历史里有超限大文件，重置历史再来一次…' })
    await resetHistory(wd, r, name, version, token, onLog)
    push = await doPush(['--force'])
  } else if (diverged(push)) {
    if (!mayAutoForce) refuseAutoForce('远端仓库里已经有内容（不是本工具推出来的备份仓）')
    onLog({ err: '远端有旧历史，直接覆盖推送…' })
    push = await doPush(['--force'])
    if (declined(push)) {
      await resetHistory(wd, r, name, version, token, onLog)
      push = await doPush(['--force'])
    }
  }
  if (push.code !== 0) throw new Error(human(push, 'git push'))
  const splitNote =
    pushed.length > 1 ? `（${pushed.length} 卷，每卷 <100MB，恢复时按顺序合并）` : `（${name}）`
  return {
    ok: true,
    name,
    folder: `backups/${base}`,
    parts: pushed.length,
    kept: plan.keep.length,
    dropped: plan.drop.length,
    message: `已推送 backups/${base}/${splitNote}（远端保留 ${plan.keep.length} 份${plan.drop.length ? '，清了 ' + plan.drop.length + ' 份旧的' : ''}）`,
  }
}
