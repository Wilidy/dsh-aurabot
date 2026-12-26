import { spawn } from 'node:child_process'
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
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDir } from '../../../src/core/store/index.ts'

const workDir = () => dataDir('backups', '.gitee')

const archiveRoot = (wd) => join(wd, 'backups')
const baseOf = (name) => name.replace(/\.zip(\.part\d+)?$/, '')
const GIT_TIMEOUT = 30 * 60 * 1000
const SPLIT_MAX_DEFAULT = 95 * 1024 * 1024
const MARKER = '.aurabot-backup-marker'

const NAME_RE = /^[A-Za-z0-9_.-]+$/

const BRANCH_RE = /^[A-Za-z0-9._/-]+$/

const BACKUP_ZIP_RE = /^aurabot-(?:backup|config)-\d{8}-\d{4}\.zip$/

export interface PushHooks {
  spawn: typeof spawn | null
  fetch: typeof fetch | null
  splitMax: number | null
}

export const pushHooks: PushHooks = { spawn: null, fetch: null, splitMax: null }

export function redact(text, token) {
  const s = String(text ?? '')
  if (!token) return s
  return s.split(token).join('***')
}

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

export function prunePlan(dirs, keep) {
  const valid = dirs
    .filter((d) => /^aurabot-backup-\d{8}-\d{4}$/.test(d))
    .sort()
    .reverse()
  const n = Math.max(1, keep)
  return { keep: valid.slice(0, n), drop: valid.slice(n) }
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

export type LogSink = (entry: { out?: string; err?: string; code?: number }) => void

export interface RepoRef {
  owner: string
  repo: string
  branch?: string
}

export interface PushTarget extends RepoRef {
  provider?: string
  token?: string
  keep?: number
  autoCreate?: boolean
  forceOverwrite?: boolean
  webdav?: {
    url?: string
    username?: string
    password?: string

    configOnly?: boolean
  }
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
  await copyFile(file, join(cwd, snapshot))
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

async function assertPrivate(r) {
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
      `Gitee 仓库 ${r.owner}/${r.repo} 不是私有仓库，已拒绝推送：备份里有你全部的聊天记录、记忆和账号凭证，推到公开仓库等于把它们挂到网上。去 Gitee 把它改成「私有」，或换一个私有仓库名`,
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

function webdavSettings(r) {
  const w = r.webdav || {}
  const raw = String(w.url || '').trim()
  if (!raw) throw new Error('先在面板填 WebDAV 服务器地址（例如 https://dav.jianguoyun.com/dav/）')
  let u
  try {
    u = new URL(raw)
  } catch {
    throw new Error('WebDAV 地址格式不对，要填完整的 http(s) 地址')
  }
  if (!/^https?:$/.test(u.protocol)) throw new Error('WebDAV 地址必须以 http:// 或 https:// 开头')
  if (u.username || u.password) throw new Error('WebDAV 地址里不要写用户名密码，填到下面的两栏里')
  if (u.search || u.hash) throw new Error('WebDAV 地址只填服务器地址，不要带 ? 或 #')
  const username = String(w.username || '').trim()
  const password = String(w.password || '')
  if (!username || !password) throw new Error('先在面板填 WebDAV 用户名和密码/应用授权码')
  let base = raw.replace(/\/+$/, '')

  if (
    u.hostname.toLowerCase() === 'dav.jianguoyun.com' &&
    (u.pathname === '/' || u.pathname === '')
  )
    base += '/dav'

  const folder = /\/aurabot-backups$/i.test(new URL(base).pathname)
    ? base + '/'
    : base + '/aurabot-backups/'
  return {
    base,
    folder,
    username,
    password,
    auth: 'Basic ' + Buffer.from(username + ':' + password).toString('base64'),
  }
}

async function ensureWebdavFolder(r) {
  const s = webdavSettings(r)
  const res = await webdavFetch(s.folder, {
    method: 'MKCOL',
    headers: { authorization: s.auth },
    timeout: 15000,
    password: s.password,
  })

  if (res.ok || res.status === 405) return s
  if (res.status === 401 || res.status === 403)
    throw new Error('WebDAV 用户名或密码/应用授权码不对（HTTP ' + res.status + '）')
  if (res.status === 409)
    throw new Error('WebDAV 服务器地址不对：父目录不存在，检查地址是否填到了正确的云盘根目录')
  if (res.status === 410)
    throw new Error(
      'WebDAV 服务器地址不对（HTTP 410）：坚果云要填 https://dav.jianguoyun.com/dav/，不是只填域名根目录',
    )
  throw new Error(
    'WebDAV 自动创建 aurabot-backups 文件夹失败（HTTP ' + res.status + '）：检查账号有没有写权限',
  )
}

interface WebdavRequest {
  method?: string
  headers?: Record<string, string>
  body?: string | Uint8Array
  timeout?: number
  password?: string
}

async function webdavFetch(
  url: string,
  { method = 'GET', headers = {}, body, timeout = 15000, password = '' }: WebdavRequest = {},
): Promise<Response> {
  const doFetch = pushHooks.fetch || fetch
  try {
    return await doFetch(url, {
      method,
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    })
  } catch (error) {
    throw new Error(redact('WebDAV 连不上：' + (error?.message || error), password))
  }
}

async function webdavList(folder: string, auth: string, password: string): Promise<string[]> {
  const res = await webdavFetch(folder, {
    method: 'PROPFIND',
    headers: { authorization: auth, depth: '1', 'content-type': 'application/xml; charset=utf-8' },
    body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>',
    timeout: 15000,
    password,
  })
  if (!res.ok) {
    if (res.status === 401 || res.status === 403)
      throw new Error('WebDAV 用户名或密码/应用授权码不对（HTTP ' + res.status + '）')
    if (res.status === 404)
      throw new Error('WebDAV 上找不到 aurabot-backups 文件夹，检查服务器地址或权限')
    throw new Error('WebDAV 列目录失败（HTTP ' + res.status + '）')
  }
  let text = ''
  try {
    text = await res.text()
  } catch {
    return []
  }
  const names = new Set<string>()
  for (const m of text.matchAll(/<(?:[A-Za-z0-9_-]+:)?href[^>]*>([^<]+)</gi)) {
    let href = m[1].replace(/&amp;/g, '&')
    try {
      href = decodeURIComponent(href)
    } catch {}
    const name = href.split('/').filter(Boolean).pop() || ''
    if (BACKUP_ZIP_RE.test(name)) names.add(name)
  }
  return [...names]
}

export async function listWebdavBackups(r) {
  const s = await ensureWebdavFolder(r)
  const names = await webdavList(s.folder, s.auth, s.password)
  return { ok: true, files: names.sort().reverse() }
}

export async function downloadWebdavBackup(r, name) {
  const file = String(name || '')
  if (!BACKUP_ZIP_RE.test(file)) throw new Error('备份文件名不对')
  const s = await ensureWebdavFolder(r)
  const res = await webdavFetch(s.folder + encodeURIComponent(file), {
    headers: { authorization: s.auth },
    timeout: 30 * 60 * 1000,
    password: s.password,
  })
  if (!res.ok)
    throw new Error(
      'WebDAV 下载失败（HTTP ' + res.status + '）：检查文件是否还在、账号有没有读权限',
    )
  let buf
  try {
    buf = Buffer.from(await res.arrayBuffer())
  } catch (error) {
    throw new Error('WebDAV 下载内容读不出来：' + redact(error.message, s.password))
  }
  if (!buf.length) throw new Error('WebDAV 下载到的文件是空的')
  return { name: file, buffer: buf }
}

async function pushBackupWebdav(
  r: PushTarget,
  { onLog = () => {}, sourceName = '' }: { onLog?: LogSink; sourceName?: string } = {},
) {
  const { folder, password, auth } = await ensureWebdavFolder(r)
  const dir = join(dataDir('backups'))
  const all = existsSync(dir)
    ? readdirSync(dir)
        .filter((n) => BACKUP_ZIP_RE.test(n))
        .sort()
        .reverse()
    : []
  let name = String(sourceName || '')
  if (name) {
    if (!BACKUP_ZIP_RE.test(name)) throw new Error('要上传的备份文件名不对')
    if (!all.includes(name)) throw new Error('本机 backups 里找不到要上传的备份：' + name)
  } else {
    const re = r.webdav?.configOnly === true ? /^aurabot-config-/ : /^aurabot-backup-/
    name = all.find((n) => re.test(n)) || ''
  }
  if (!name) throw new Error('还没有备份文件：先「立即备份」一次，或等每天到点自动打包')
  const full = join(dir, name)
  let buf
  try {
    buf = await readFile(full)
  } catch (error) {
    throw new Error('读不了最新备份文件：' + redact(error.message, password))
  }
  onLog({ out: `上传 ${name}（${Math.round(buf.length / 1024)} KB）到 WebDAV…` })
  const put = await webdavFetch(folder + encodeURIComponent(name), {
    method: 'PUT',
    headers: { authorization: auth, 'content-type': 'application/zip' },
    body: buf,
    timeout: 30 * 60 * 1000,
    password,
  })
  if (!put.ok)
    throw new Error(
      'WebDAV 上传失败（HTTP ' + put.status + '）：检查地址是不是文件夹、账号有没有写权限',
    )
  let dropped = 0
  let kept = 1
  let warning = ''
  try {
    const remote = await webdavList(folder, auth, password)
    const keep = Math.max(1, Math.round(Number(r.keep) || 7))
    const prefix = name.startsWith('aurabot-config-') ? 'aurabot-config-' : 'aurabot-backup-'
    const sorted = [...new Set([name, ...remote.filter((n) => n.startsWith(prefix))])]
      .sort()
      .reverse()
    kept = Math.min(keep, sorted.length)
    const old = sorted.slice(keep)
    for (const oldName of old) {
      const del = await webdavFetch(folder + encodeURIComponent(oldName), {
        method: 'DELETE',
        headers: { authorization: auth },
        timeout: 15000,
        password,
      })
      if (del.ok) dropped++
      else warning = '上传成功，但旧备份 ' + oldName + ' 没删掉（HTTP ' + del.status + '）'
    }
  } catch (error) {
    warning = '上传成功，但清理旧备份失败：' + redact(error.message, password)
  }
  const keep = Math.max(1, Math.round(Number(r.keep) || 7))
  return {
    ok: true,
    name,
    folder,
    parts: 1,
    kept,
    dropped,
    message: `已上传 ${name} 到 WebDAV（远端保留最近 ${keep} 份${dropped ? '，清了 ' + dropped + ' 份旧的' : ''}）${warning ? '；' + warning : ''}`,
  }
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
