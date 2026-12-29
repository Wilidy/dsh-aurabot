import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lstat, mkdtemp, open, rm } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dataDir } from '../../../src/core/store/index.ts'
import { assertPrivate, gitEnv, pushHooks, type PushTarget } from './backup-push.ts'
import { MAX_ZIP, stageRestore } from './backup.ts'

type Source = 'local' | 'gitee'
type Repo = { cwd: string; scratch: string; ref: string; source: Source; remote?: PushTarget }
type Revision = { revision: string; timestamp: number; name: string }
const hash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const backupName = /^aurabot-backup-\d{8}-\d{4}(?:\d{5})?\.zip$/

async function git(repo: Repo, args: string[], output?: FileHandle) {
  const remote = repo.remote
  const env = gitEnv(remote?.token ?? '', remote?.owner)
  env.GIT_CONFIG_GLOBAL = join(repo.scratch, 'empty-global-config')
  env.GIT_NO_REPLACE_OBJECTS = '1'
  env.GIT_ALLOW_PROTOCOL = 'https'
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_INDEX_FILE', 'GIT_CONFIG_PARAMETERS']) delete env[key]
  const child = (pushHooks.spawn ?? spawn)('git', args, {
    cwd: repo.cwd, env, windowsHide: true, timeout: 300_000,
    stdio: ['ignore', output ? output.fd : 'pipe', 'ignore'],
  })
  let text = ''
  return new Promise<string>((resolve, reject) => {
    const fail = () => reject(Error('无法读取 Git 备份，请检查 Git、仓库、分支和网络连接。'))
    child.stdout?.setEncoding('utf8').on('data', chunk => {
      text += chunk
      if (text.length > 1024 * 1024) child.kill()
    })
    child.once('error', fail)
    child.once('close', code => code === 0 && text.length <= 1024 * 1024 ? resolve(text) : fail())
  })
}

async function withRepository<T>(
  source: Source,
  remote: PushTarget | undefined,
  read: (repo: Repo | null, scratch: string) => Promise<T>,
) {
  const scratch = await mkdtemp(join(tmpdir(), 'aurabot-git-history-'))
  try {
    if (source === 'local') {
      const cwd = dataDir('backups', '.local-git')
      for (const dir of [dataDir('backups'), cwd, join(cwd, '.git')]) {
        const stat = await lstat(dir).catch(error => {
          if (error.code !== 'ENOENT') throw error
        })
        if (!stat) return read(null, scratch)
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('本地 Git 备份目录无效。')
      }
      return await read({ source, cwd, scratch, ref: 'HEAD' }, scratch)
    }
    if (source !== 'gitee' || !remote || remote.provider === 'webdav' || remote.provider === 'local')
      throw Error('当前未配置 Gitee 云备份。')
    const { owner, repo: name, branch = 'master' } = remote
    if (!remote.token || ![owner, name].every(v => /^[\w-][\w.-]*$/.test(v) && v && !v.includes('..')) ||
      !/^[\w][\w./-]*$/.test(branch) || branch.includes('..') || branch.endsWith('/'))
      throw Error('请先保存有效的 Gitee 私有仓库、分支和令牌。')
    if (!(await assertPrivate(remote, '读取')).exists) throw Error('没有找到已配置的 Gitee 私有仓库。')
    const repo: Repo = { source, cwd: scratch, scratch, ref: 'FETCH_HEAD', remote }
    await git(repo, ['init', '--bare', '--quiet'])
    await git(repo, ['-c', 'http.followRedirects=false', 'fetch', '--quiet', '--no-tags',
      '--no-recurse-submodules', '--depth=5', 'https://gitee.com/' + owner + '/' + name + '.git',
      'refs/heads/' + branch])
    return await read(repo, scratch)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

async function revisions(repo: Repo | null): Promise<Revision[]> {
  if (!repo) return []
  const text = await git(repo, ['log', '--first-parent', '-5', '--format=%H%x09%ct%x09%s', repo.ref, '--'])
  return text.split(/\r?\n/).flatMap(line => {
    const [revision, seconds, subject] = line.split('\t')
    const name = repo.source === 'local' ? subject :
      /^backup (aurabot-backup-\d{8}-\d{4}\.zip)(?: |$)/.exec(subject || '')?.[1]
    if (!hash.test(revision) || !backupName.test(name) || !/^\d{1,12}$/.test(seconds)) return []
    return [{ revision, name, timestamp: Number(seconds) * 1000 }]
  }).slice(0, 5)
}

async function archiveBlobs(repo: Repo, { revision, name }: Revision) {
  const local = repo.source === 'local'
  const base = 'backups/' + name.slice(0, -4) + '/'
  const path = local ? 'backup.zip' : base + name
  const raw = await git(repo, ['ls-tree', '-rlz', revision, '--',
    ...(local ? [path] : ['.aurabot-backup-marker', base])])
  const rows = raw.split('\0').filter(Boolean).map(row => {
    const match = /^100644 blob ([a-f0-9]+)\s+(\d+)\t([^\t\n]+)$/.exec(row)
    if (!match || !hash.test(match[1])) throw Error('备份中有无效的 Git 文件。')
    return { oid: match[1], size: Number(match[2]), file: match[3] }
  })
  if (!local && !rows.some(row => row.file === '.aurabot-backup-marker'))
    throw Error('没有找到 AuraBot 云备份仓库标识。')
  const files = rows.filter(row => row.file !== '.aurabot-backup-marker')
  if (!files.length || files.length > 1024) throw Error('没有找到有效的备份文件。')
  if (!local && !files.some(row => row.file === path)) {
    const part = (file: string) => Number(file.slice(path.length + 5))
    files.sort((a, b) => part(a.file) - part(b.file))
    if (files.some(({ file }, i) => file !== path + '.part' + String(i + 1).padStart(2, '0')))
      throw Error('云备份分卷缺失或编号不连续。')
  } else if (files.length !== 1 || files[0].file !== path) {
    throw Error('备份文件名称不符或存在多份互相冲突的分卷。')
  }
  if (files.some(({ size }) => !Number.isSafeInteger(size) || size < 1) ||
    files.reduce((n, file) => n + file.size, 0) > MAX_ZIP) throw Error('备份大小无效。')
  return files
}

export function gitHistory(source: Source, remote?: PushTarget) {
  return withRepository(source, remote, revisions)
}

export async function stageGitRevision(
  source: Source,
  revision: string,
  remote: PushTarget | undefined,
  check: () => void,
) {
  if (typeof revision !== 'string' || !hash.test(revision)) throw Error('请选择有效的 Git 记录。')
  return withRepository(source, remote, async (repo, scratch) => {
    const selected = (await revisions(repo)).find(row => row.revision === revision)
    if (!repo || !selected) throw Error('此备份已不在最近 5 条记录中，请刷新列表。')
    const blobs = await archiveBlobs(repo, selected)
    const target = join(scratch, 'restore.zip')
    const file = await open(target, 'wx', 0o600)
    try {
      let expected = 0
      for (const blob of blobs) {
        await git(repo, ['cat-file', 'blob', blob.oid], file)
        expected += blob.size
        if ((await file.stat()).size !== expected) throw Error('读取的备份文件不完整。')
      }
    } finally {
      await file.close()
    }
    check()
    const { files } = await stageRestore(target, check)
    return { ok: true, files, name: selected.name, message: '备份校验通过，重启 DSH 后恢复数据。' }
  })
}
