import { registerRecoveryTests } from './backup-recovery.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { test, before } from 'node:test'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

let api
const root = tempV2Dir(join(tmpdir(), 'aurabot-backup-'))
const put = (rel, text) => {
  const file = join(root, rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const read = (rel) => readFileSync(join(root, rel), 'utf8')

before(async () => {
  process.env.AURABOT_DATA_DIR = root
  api = await import('../../packages/app/backup/backup.ts')
})

registerRecoveryTests({ put, root, read }, {
  get api() { return api },
  get isolatedBackup() { return isolatedBackup }
})

function isolatedBackup(t) {
  const previous = process.env.AURABOT_DATA_DIR
  const base = realpathSync(tmpdir())
  const sandbox = mkdtempSync(join(base, 'aurabot-backup-paths-'))
  const dir = join(sandbox, 'dive')
  mkdirSync(dir)
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    process.env.AURABOT_DATA_DIR = previous
    const resolved = realpathSync(sandbox)
    if (dirname(resolved) === base) cleanupDir(resolved)
  })
  const write = (rel, value) => {
    const path = join(dir, rel)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, value)
  }
  write('config.json', '{"ownerQQ":"1"}')
  return { dir, sandbox, write }
}

test('LA-17 恢复前预检整批目标及留底路径，拒绝目录链接并保留暂存供重试', async (t) => {
  const { dir, sandbox, write } = isolatedBackup(t)
  const rel = 'modules-data/life-advance/state-v2.json'
  const parent = dirname(join(dir, rel))
  const outside = join(sandbox, 'fixture')
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  mkdirSync(outside)
  writeFileSync(join(outside, 'sentinel'), '保留')
  write(rel, '归档状态')
  const archive = await api.createBackup()
  write('config.json', '{"ownerQQ":"2"}')
  write(rel, '当前状态')
  await api.stageRestore(archive.file)
  const saved = join(sandbox, 'saved')
  renameSync(parent, saved)
  symlinkSync(outside, parent, linkType)
  try {
    assert.throws(() => api.applyPendingRestore(789), /不安全或已变化的备份路径/)
    assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), '{"ownerQQ":"2"}')
    assert.equal(readFileSync(join(saved, 'state-v2.json'), 'utf8'), '当前状态')
    assert.deepEqual(readdirSync(outside), ['sentinel'])
    assert.ok(api.pendingRestore())
  } finally {
    unlinkSync(parent)
    renameSync(saved, parent)
  }
  const keep = join(dir, 'backups', 'pre-restore-789')
  symlinkSync(outside, keep, linkType)
  try {
    assert.throws(() => api.applyPendingRestore(789), /不安全或已变化的备份路径/)
    assert.equal(readFileSync(join(dir, rel), 'utf8'), '当前状态')
    assert.deepEqual(readdirSync(outside), ['sentinel'])
  } finally {
    unlinkSync(keep)
  }
  assert.equal(api.applyPendingRestore(789), 2)
  assert.equal(readFileSync(join(dir, rel), 'utf8'), '归档状态')
  assert.equal(readFileSync(join(keep, rel), 'utf8'), '当前状态')
})

test('LA-18 导出跳过枚举后身份改变的普通文件，并保留其余归档条目', async (t) => {
  const { dir, sandbox, write } = isolatedBackup(t)
  const rel = 'modules-data/life-advance/state-v2.json'
  write(rel, '原文件')
  const archive = await api.createBackup({
    onProgress({ done }) {
      if (done !== 1) return
      renameSync(join(dir, rel), join(sandbox, 'saved'))
      write(rel, '另一个文件')
    },
  })
  assert.deepEqual(archive.skipped, [rel])
  assert.equal(archive.files, 1)
  await api.stageRestore(archive.file)
  assert.equal(existsSync(join(dir, '.restore', rel)), false)
  assert.equal(readFileSync(join(dir, '.restore', 'config.json'), 'utf8'), '{"ownerQQ":"1"}')
  assert.equal(readFileSync(join(dir, rel), 'utf8'), '另一个文件')
})

test('恢复中途移动失败时回退已完成的移动，保留原文件和归档暂存', async (t) => {
  const { dir, write } = isolatedBackup(t)
  write('state.json', '归档状态')
  const archive = await api.createBackup()
  await api.stageRestore(archive.file)
  write('config.json', '{"ownerQQ":"2"}')
  write('state.json', '当前状态')
  const rename = fs.renameSync
  const from = join(dir, '.restore', 'state.json')
  const to = join(dir, 'state.json')
  const fault = t.mock.method(fs, 'renameSync', (source, destination) => {
    if (source === from && destination === to)
      throw Object.assign(new Error('模拟写入拒绝'), { code: 'EACCES' })
    return rename(source, destination)
  })
  syncBuiltinESMExports()
  try {
    assert.throws(() => api.applyPendingRestore(456), /模拟写入拒绝/)
  } finally {
    fault.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), '{"ownerQQ":"2"}')
  assert.equal(readFileSync(to, 'utf8'), '当前状态')
  assert.equal(readFileSync(from, 'utf8'), '归档状态')
  assert.ok(api.pendingRestore())
  assert.equal(api.applyPendingRestore(456), 2)
  assert.equal(readFileSync(to, 'utf8'), '归档状态')
})

test('LA-19 上传和命名下载拒绝链接，正常归档仍可缓存和暂存', async (t) => {
  const { dir, sandbox } = isolatedBackup(t)
  const archive = await api.createBackup()
  const bytes = readFileSync(archive.file)
  const backups = join(dir, 'backups')
  const saved = join(sandbox, 'saved-backups')
  const fixture = join(sandbox, 'fixture')
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  mkdirSync(fixture)
  writeFileSync(join(fixture, 'sentinel'), '原内容')
  renameSync(backups, saved)
  symlinkSync(fixture, backups, linkType)
  try {
    for (const name of [undefined, archive.name]) {
      await assert.rejects(api.stageReceivedBackup(bytes, name), /不安全或已变化的备份路径/)
    }
    assert.deepEqual(readdirSync(fixture), ['sentinel'])
    assert.equal(readFileSync(join(fixture, 'sentinel'), 'utf8'), '原内容')
    assert.equal(api.pendingRestore(), null)
  } finally {
    unlinkSync(backups)
    renameSync(saved, backups)
  }
  const incoming = join(backups, 'incoming.zip')
  const sentinel = join(fixture, 'sentinel')
  symlinkSync(
    process.platform === 'win32' ? fixture : sentinel,
    incoming,
    linkType === 'junction' ? linkType : 'file',
  )
  try {
    await assert.rejects(api.stageReceivedBackup(bytes), /不安全或已变化的备份路径/)
    assert.equal(readFileSync(sentinel, 'utf8'), '原内容')
  } finally {
    unlinkSync(incoming)
  }
  assert.equal((await api.stageReceivedBackup(bytes)).ok, true)
  assert.deepEqual(readFileSync(incoming), bytes)
  assert.equal((await api.stageReceivedBackup(bytes, archive.name)).ok, true)
  assert.deepEqual(readFileSync(archive.file), bytes)
  assert.equal(api.pendingRestore().files, 1)
})

test('LA-20 截断归档保留上次暂存，完整的存储条目可分块恢复', async (t) => {
  const { dir, write } = isolatedBackup(t)
  const media = Buffer.alloc(2 * 1024 ** 2 + 17, 0x42)
  write('stickers/example.png', media)
  const archive = await api.createBackup()
  assert.equal((await api.stageRestore(archive.file)).ok, true)
  const pending = api.pendingRestore()
  const broken = join(dir, 'partial-download.zip')
  writeFileSync(broken, readFileSync(archive.file).subarray(0, -8))
  await assert.rejects(api.stageRestore(broken), /不是有效的备份文件/)
  assert.deepEqual(api.pendingRestore(), pending)
  assert.deepEqual(readFileSync(join(dir, '.restore', 'stickers', 'example.png')), media)
  assert.equal(api.applyPendingRestore(457), 2)
  assert.deepEqual(readFileSync(join(dir, 'stickers', 'example.png')), media)
})

test('LA-21 提交标记移动失败时回退配置、模块登记和数据，再次恢复可提交', async (t) => {
  const { dir, sandbox, write } = isolatedBackup(t)
  const oldDir = join(sandbox, 'previous-data-location')
  const config = JSON.stringify({
    owners: [{ platform: 'qq', userId: '1' }],
    media: join(oldDir, 'media'),
  })
  const currentConfig = '{"ownerQQ":"2"}'
  write('config.json', config)
  write('state.json', '归档状态')
  write('modules/sample/.aurabot-source.json', '{}')
  const archive = await api.createBackup()
  await api.stageRestore(archive.file)
  const pending = { ...api.pendingRestore(), dataDir: oldDir }
  write('.restore-pending.json', JSON.stringify(pending))
  write('.restore-modules.json', '["previous"]')
  write('config.json', currentConfig)
  write('state.json', '当前状态')
  const rename = fs.renameSync
  const fault = t.mock.method(fs, 'renameSync', (source, destination) => {
    if (source === join(dir, '.restore-pending.json') && destination.endsWith('committed.json')) {
      throw Object.assign(new Error('模拟提交拒绝'), { code: 'EACCES' })
    }
    return rename(source, destination)
  })
  syncBuiltinESMExports()
  try {
    assert.throws(() => api.applyPendingRestore(458), /模拟提交拒绝/)
  } finally {
    fault.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), currentConfig)
  assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), '当前状态')
  assert.equal(readFileSync(join(dir, '.restore', 'config.json'), 'utf8'), config)
  assert.deepEqual(api.pendingModules(), ['previous'])
  assert.deepEqual(api.pendingRestore(), pending)
  assert.equal(api.applyPendingRestore(458), 2)
  assert.equal(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).media, join(dir, 'media'))
  assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), '归档状态')
  assert.deepEqual(api.pendingModules(), ['sample'])
  assert.equal(api.pendingRestore(), null)
})

test('Dive 只导入主机主人确认的 Canvas 完整 ZIP，重启生效并保留来源', async t => {
  const { dir, sandbox, write } = isolatedBackup(t)
  const { bindHostPeer } = await import('../../src/core/runtime/host-owner.ts')
  const { registerBackups } = await import('../../packages/app/panel/system/backups.ts')
  const routes = new Map()
  const jobs = registerBackups({
    http: { route: (name, fn) => routes.set(name, fn), readBody: async req => req.body },
    getConfig: () => ({}), detectGit: async () => false,
  })
  t.after(() => jobs.dispose())
  const request = (body, kind = 'owner') => {
    const req = { method: 'POST', headers: { 'x-aurabot-backup': '1' }, body }
    bindHostPeer(req, { principal: { kind } })
    return routes.get(body ? '/backup/import-canvas' : '/backup/state')(req)
  }
  const target = join(sandbox, 'canvas/.backup/zips')
  mkdirSync(target, { recursive: true })
  const out = await api.createBackup({ version: '2.0.0-canvas.8' })
  const source = join(target, out.name)
  renameSync(out.file, source)
  const original = readFileSync(source)
  write('config.json', '{"ownerQQ":"2"}')
  const archive = (await request()).canvas
  assert.equal(archive.name, out.name)
  assert.equal((await request(null, 'guest')).canvas, undefined)
  const body = { archive, confirmed: true }
  assert.equal((await request(body, 'guest')).ok, false)
  assert.equal((await request({ archive })).ok, false)
  assert.equal((await request({ ...body, archive: { ...archive, name: '../other.zip' } })).ok, false)
  assert.equal(api.pendingRestore(), null)
  const result = await request(body)
  assert.equal(result.ok, true, result.message)
  assert.equal((await request(body)).ok, false)
  const current = () => JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).ownerQQ
  assert.equal(current(), '2')
  api.applyPendingRestore()
  assert.equal(current(), '1')
  assert.deepEqual(readFileSync(source), original)
  const fake = await api.createBackup({ version: '2.0.0-dive.1', now: new Date('2099-01-01') })
  renameSync(fake.file, join(target, fake.name))
  assert.match((await request({ archive: (await request()).canvas, confirmed: true })).message, /Canvas/)
  assert.equal(api.pendingRestore(), null)
})
