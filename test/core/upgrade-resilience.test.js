import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareStorage, storageRoot } from '../../src/core/store/layout.ts'
import { storageBase } from '../../src/core/store/version-root.ts'
import { acquireInstance } from '../../src/core/runtime/instance.ts'
import { backupV1, v1Inventory } from '../../src/core/store/migrations/v1-archive.ts'
import { databaseMissing } from '../../packages/app/panel/system/database-hint.ts'
import { startupFailureHint } from '../../packages/app/startup-failure.ts'
import { createFakeDsh } from '../helpers/fake-dsh.js'

const dirLink = process.platform === 'win32' ? 'junction' : 'dir'

function env(t, values) {
  const saved = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })
}

function temp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return realpathSync(dir)
}

test('数据目录是软链接或目录联接时按真实路径启动，v2 目录本身仍不能是链接', (t) => {
  const host = temp(t, 'aurabot-linked-home-')
  const real = join(host, 'other-disk', 'aurabot')
  mkdirSync(real, { recursive: true })
  mkdirSync(join(host, 'plugins-data'))
  symlinkSync(real, join(host, 'plugins-data', 'aurabot'), dirLink)
  writeFileSync(join(real, 'config.json'), '{"owner":"v1"}')
  env(t, { DSH_HOME: host, AURABOT_DATA_DIR: undefined })

  assert.equal(storageBase(), real)
  assert.equal(storageRoot(), join(real, 'v2'))
  prepareStorage()
  assert.ok(existsSync(join(real, 'v2', 'config', '.layout-v2')))

  const plain = temp(t, 'aurabot-plain-home-')
  env(t, { DSH_HOME: plain })
  assert.equal(storageBase(), join(plain, 'plugins-data', 'aurabot'))

  const inner = temp(t, 'aurabot-inner-link-')
  mkdirSync(join(inner, 'elsewhere'))
  symlinkSync(join(inner, 'elsewhere'), join(inner, 'v2'), dirLink)
  env(t, { AURABOT_DATA_DIR: inner })
  assert.throws(() => prepareStorage(), /链接/)
})

test('V1 模块里的软链接被跳过并计数，不再让整份 V1 数据读取失败，备份也不带链接', async (t) => {
  const dir = temp(t, 'aurabot-v1-links-')
  env(t, { AURABOT_DATA_DIR: dir, DSH_HOME: undefined })
  writeFileSync(join(dir, 'config.json'), '{"persona":{"current":"dafeiyu"}}')
  const bin = join(dir, 'modules', 'my-mod', 'node_modules', '.bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(dir, 'modules', 'my-mod', 'index.mjs'), 'export const name = "x"')
  writeFileSync(join(dir, 'modules', 'my-mod', 'node_modules', 'tool.js'), '')
  symlinkSync('../tool.js', join(bin, 'tool'))

  const inventory = await v1Inventory()
  assert.deepEqual(inventory.skipped, [join('modules', 'my-mod', 'node_modules', '.bin', 'tool')])
  assert.equal(inventory.backupCount, 3)
  assert.ok(inventory.revision)

  const archive = await backupV1(inventory)
  assert.ok(existsSync(archive))
  assert.equal(
    existsSync(join(archive, '..', 'v1', 'modules', 'my-mod', 'node_modules', '.bin', 'tool')),
    false,
  )
  assert.ok(existsSync(join(archive, '..', 'v1', 'modules', 'my-mod', 'index.mjs')))
})

test('导入聊天记录缺数据库时说出具体要开的模块', () => {
  const sqlite = { id: 'database-sqlite', name: 'database-sqlite', databaseBackend: true, running: null }
  const database = { id: 'database', name: '数据库', running: 'builtin' }
  assert.match(databaseMissing([database, sqlite]), /启用「database-sqlite」，/)
  assert.doesNotMatch(databaseMissing([{ ...database, running: null }, sqlite]), /数据库/)
  assert.match(
    databaseMissing([{ ...database, running: null }, { ...sqlite, running: 'builtin' }]),
    /「数据库」（database）/,
  )
  assert.equal(databaseMissing([database, { ...sqlite, running: 'builtin' }]), '')
})

test('启动早期失败时挂最小面板：引导接口返回真实原因，其他接口也不再是 404', async (t) => {
  const dir = temp(t, 'aurabot-startup-fail-')
  env(t, { AURABOT_DATA_DIR: dir, DSH_HOME: undefined })
  mkdirSync(join(dir, 'v2'))
  writeFileSync(join(dir, 'v2', 'my-notes.txt'), '用户自己的文件')

  const fake = createFakeDsh({ brain: async () => '嗯' })
  t.after(() => fake.dispose())
  const host = await import('../../packages/app/index.ts')
  const api = host.apply(fake.ctx)
  assert.equal(api.startupError.kind, 'STORAGE')

  const boot = (await fake.call('/panel/bootstrap', null, {}, '127.0.0.1')).json()
  assert.equal(boot.ok, false)
  assert.equal(boot.code, 'STARTUP_FAILED')
  assert.match(boot.reason.message, /无法确认旧数据目录属于 AuraBot/)
  assert.match(boot.reason.hint, /移到别处/)
  const other = (await fake.call('/panel/state', null, {}, '127.0.0.1')).json()
  assert.equal(other.code, 'STARTUP_FAILED')
  assert.ok(fake.routes.has('/aurabot/api/panel/v1/rollback'))
  assert.ok(fake.logs.some((line) => /AuraBot 未能启动/.test(line)))
})

test('另一个实例占着数据时，面板说明是实例锁', async (t) => {
  const dir = temp(t, 'aurabot-startup-locked-')
  env(t, { AURABOT_DATA_DIR: dir, DSH_HOME: undefined })
  const release = acquireInstance()
  t.after(release)

  const fake = createFakeDsh({ brain: async () => '嗯' })
  t.after(() => fake.dispose())
  const host = await import('../../packages/app/index.ts')
  const api = host.apply(fake.ctx)
  assert.equal(api.startupError.kind, 'INSTANCE_LOCKED')
  const boot = (await fake.call('/panel/bootstrap', null, {}, '127.0.0.1')).json()
  assert.equal(boot.reason.kind, 'INSTANCE_LOCKED')
  assert.match(boot.reason.hint, /另一个 DSH/)
  assert.match(startupFailureHint('发现未初始化的 v2 目录，请先备份并移出：x'), /移到别处/)
})
