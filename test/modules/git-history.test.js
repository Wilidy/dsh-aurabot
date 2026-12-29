import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tempV2Dir } from '../helpers/v2-data.js'
import { bindHostPeer } from '../../src/core/runtime/host-owner.ts'

const data = tempV2Dir(join(tmpdir(), 'aurabot-git-rollback-'))
process.env.AURABOT_DATA_DIR = data
const { createBackup, pendingRestore, cancelRestore } = await import('../../packages/app/backup/backup.ts')
const { gitEnv, hasLocalGit, pushHooks, recordLocalBackup } = await import('../../packages/app/backup/backup-push.ts')
const { registerBackups } = await import('../../packages/app/panel/system/backups.ts')
const { normalize } = await import('../../src/core/config/index.ts')
const routes = new Map()
const config = { backup: { remote: { provider: 'local' } } }
const backup = registerBackups({
  http: { route: (key, handler) => routes.set(key, handler), readBody: async req => req.body },
  getConfig: () => config,
})
const request = (name, body, kind = 'owner') => {
  const req = { method: 'POST', headers: { 'x-aurabot-backup': '1' }, body }
  bindHostPeer(req, { principal: { kind } })
  return routes.get('/backup/git/' + name)(req)
}
const history = (source = 'local') => request('history', { source })
const rollback = (revision, source = 'local') =>
  request('rollback', { source, revision, confirmed: true })
const current = join(data, 'config.json')
const env = { ...gitEnv(''), GIT_CONFIG_GLOBAL: join(dirname(data), 'empty-global-config') }
const skip = !(await hasLocalGit())

test('本地默认开启每日备份，保留用户关闭选项和旧版云端配置', () => {
  const defaults = normalize({}).backup.remote
  assert.equal(defaults.provider, 'local')
  assert.equal(defaults.enabled, true)
  assert.equal(normalize({backup: {remote: {provider: 'local', enabled: false}}}).backup.remote.enabled, false)
  const legacy = normalize({backup: {remote: {owner: 'test', repo: 'test'}}}).backup.remote
  assert.equal(legacy.provider, 'gitee')
  assert.equal(legacy.enabled, false)
  assert.equal(normalize({backup: {remote: {provider: 'webdav'}}}).backup.remote.enabled, false)
})

test('无 Git 时依然按时完成本地打包且仅保留最近三份，云备份可单独启用', async t => {
  let timer
  let cfg = normalize({ enabled: true, backup: { remote: { provider: 'local', enabled: false } } })
  const api = new Map()
  const completed = []
  const jobs = registerBackups({
    http: { route: (key, fn) => api.set(key, fn), readBody: async req => req.body },
    detectGit: async () => false,
    isUnloaded: () => false,
    log: { info: () => completed.shift()?.resolve(), error: (_, error) => completed.shift()?.reject(error) },
    getConfig: () => cfg,
    setConfig: next => { cfg = next },
  })
  t.after(() => jobs.dispose())
  const save = body => api.get('/backup/remote/config')({
    method: 'POST', headers: { 'x-aurabot-backup': '1' }, body,
  })
  const state = api.get('/backup/remote/state')
  assert.ok((await save({ provider: 'webdav', enabled: true })).ok)
  assert.ok((await state()).nextAt)
  assert.ok((await save({ provider: 'local', enabled: true })).ok)
  assert.ok((await state()).nextAt)
  const clock = t.mock.method(globalThis, 'setTimeout', fn => { timer = fn; return { unref() {} } })
  jobs.scheduleRemoteBackup()
  const names = []
  for (let i = 0; i < 4; i++) {
    const job = Promise.withResolvers()
    completed.push(job)
    await timer()
    await job.promise
    const status = await api.get('/backup/state')()
    names.unshift(status.zipJob.result.name)
    assert.deepEqual(status.list.map(item => item.name), names.slice(0, 3))
  }
  clock.mock.restore()
  assert.ok((await state()).nextAt)
  assert.ok((await save({ enabled: false })).ok)
  assert.equal((await state()).nextAt, null)
})

test('Git 备份仅允许主机主人操作，拒绝未确认、任意版本和 WebDAV', async () => {
  assert.equal((await request('history', { source: 'local' }, 'visitor')).ok, false)
  assert.equal((await request('rollback', { source: 'local', confirmed: true }, 'visitor')).ok, false)
  assert.match((await request('rollback', { source: 'local' })).message, /确认/)
  assert.equal((await history('webdav')).ok, false)
  assert.equal((await history('gitee')).ok, false)
  assert.equal((await rollback('HEAD~1')).ok, false)
  assert.equal(pendingRestore(), null)
})

test('本地 Git 仅最近 5 条可回滚，保留工作区和当前数据，不覆盖已预约恢复', { skip }, async t => {
  t.after(cancelRestore)
  assert.deepEqual((await history()).list, [])
  const cwd = join(data, 'backups', '.local-git')
  const snapshots = []
  for (let i = 0; i < 6; i++) {
    writeFileSync(current, JSON.stringify({ example: i }))
    const { file } = await createBackup({ version: 'test-' + i })
    const name = 'aurabot-backup-20260101-000' + i + '.zip'
    await recordLocalBackup({ file, name })
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, env, encoding: 'utf8' }).trim()
    snapshots.unshift({ revision, name })
  }
  const before = readFileSync(join(cwd, 'backup.zip'))
  const result = await history()
  assert.equal(result.ok, true, result.message)
  assert.deepEqual(result.list.map(({ name, revision }) => ({ name, revision })), snapshots.slice(0, 5))
  assert.match((await rollback(snapshots[5].revision)).message, /最近 5/)
  const staged = await rollback(snapshots[4].revision)
  assert.equal(staged.ok, true, staged.message)
  assert.equal(pendingRestore().version, 'test-1')
  assert.equal(backup.restoreBusy(), true)
  assert.equal((await routes.get('/backup/restore-path')({
    method: 'POST', headers: { 'x-aurabot-backup': '1' }, body: { path: join(cwd, 'backup.zip') },
  })).ok, false)
  assert.match((await rollback(snapshots[0].revision)).message, /待恢复/)
  assert.equal(pendingRestore().version, 'test-1')
  assert.equal(readFileSync(current, 'utf8'), '{"example":5}')
  assert.deepEqual(readFileSync(join(cwd, 'backup.zip')), before)
  cancelRestore()
  assert.equal(backup.restoreBusy(), false)
})

test('本地 Git 覆盖同一个导出文件，提交历史可回滚，其他 ZIP 不参与轮换', { skip }, async t => {
  const { rotateLocalArchives } = await import('../../packages/app/backup/local-archives.ts')
  const dir = join(data, 'backups')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'unrelated.zip'), 'untouched')
  const names = []
  for (const version of ['first', 'second']) {
    const result = await createBackup({ version, local: true })
    const bytes = readFileSync(result.file)
    names.unshift(result.name)
    await recordLocalBackup(result)
    rotateLocalArchives(result, true)
    assert.deepEqual(readdirSync(dir).filter(n => n.startsWith('aurabot-backup')), ['aurabot-backup.zip'])
    assert.deepEqual(readFileSync(result.file), bytes)
  }
  assert.equal(readFileSync(join(dir, 'unrelated.zip'), 'utf8'), 'untouched')
  const revisions = (await history()).list.slice(0, 2)
  assert.deepEqual(revisions.map(r => r.name), names)
  t.after(cancelRestore)
  assert.equal((await rollback(revisions[1].revision)).ok, true)
  assert.equal(pendingRestore().version, 'first')
})

test('云端 Git 只读已保存的私有仓库，自动合并分卷，缺卷拒绝恢复', { skip }, async t => {
  const cwd = join(dirname(data), 'cloud')
  mkdirSync(cwd)
  const git = (...args) => execFileSync('git', args, { cwd, env })
  git('init', '-q', '-b', 'main')
  const remote = { provider: 'gitee', owner: 'fixture', repo: 'test', branch: 'main', token: 'fixture-secret' }
  config.backup.remote = remote
  writeFileSync(current, '{"example":7}')
  const { file } = await createBackup({ version: 'cloud-v' })
  const name = 'aurabot-backup-20260101-0600.zip'
  const path = join(cwd, 'backups', name.slice(0, -4), name)
  mkdirSync(dirname(path), { recursive: true })
  const zip = readFileSync(file)
  writeFileSync(join(cwd, '.aurabot-backup-marker'), 'fixture')
  writeFileSync(path + '.part01', zip.subarray(0, 100))
  writeFileSync(path + '.part02', zip.subarray(100))
  git('add', '-A')
  git('commit', '-q', '-m', 'backup ' + name)
  t.after(() => {
    pushHooks.fetch = pushHooks.spawn = null
    cancelRestore()
  })
  pushHooks.fetch = async () => Response.json({ private: false })
  pushHooks.spawn = (cmd, args, options) => {
    assert.ok(!args.join(' ').includes(remote.token))
    if (!args.includes('fetch')) return spawn(cmd, args, options)
    assert.equal(args.at(-2), 'https://gitee.com/fixture/test.git')
    assert.equal(args.at(-1), 'refs/heads/main')
    return spawn(cmd, [...args.slice(0, -2), pathToFileURL(cwd).href, args.at(-1)], {
      ...options, env: { ...options.env, GIT_ALLOW_PROTOCOL: 'file' },
    })
  }
  assert.match((await history('gitee')).message, /私有仓库/)
  pushHooks.fetch = async () => Response.json({ private: true })
  const result = await history('gitee')
  assert.equal(result.ok, true, result.message)
  assert.equal(result.list[0].name, name)
  const staged = await rollback(result.list[0].revision, 'gitee')
  assert.equal(staged.ok, true, staged.message)
  assert.equal(pendingRestore().version, 'cloud-v')
  cancelRestore()
  git('mv', path + '.part02', path + '.part03')
  git('commit', '-q', '-m', 'backup ' + name)
  const latest = await history('gitee')
  assert.match((await rollback(latest.list[0].revision, 'gitee')).message, /分卷/)
  assert.equal(pendingRestore(), null)
})
