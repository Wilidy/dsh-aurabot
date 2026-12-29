import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { importPreviousV2 } from '../../src/core/store/import-version.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  readdirSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { prepareStorage, storageRoot } from '../../src/core/store/layout.ts'
import { needsStorageSetup, prepareDirectory } from '../../src/core/store/storage-setup.ts'
import { execFileSync } from 'node:child_process'
import { saveDirectory, versionStorageRoot, V2_DATA_FOLDER } from '../../src/core/store/version-root.ts'
import { dataDir } from '../../src/core/store/index.ts'
import { applyPendingReset, scheduleReset } from '../../packages/app/backup/reset.ts'

function fixture(t) {
  const host = mkdtempSync(join(tmpdir(), 'aurabot-version-home-'))
  const base = join(host, 'plugins-data', 'aurabot')
  mkdirSync(base, { recursive: true })
  const { DSH_HOME, AURABOT_DATA_DIR } = process.env
  process.env.DSH_HOME = host
  delete process.env.AURABOT_DATA_DIR
  t.after(() => {
    for (const [k, v] of Object.entries({ DSH_HOME, AURABOT_DATA_DIR })) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(host, { recursive: true, force: true })
  })
  return base
}
test('首次选择后新进程读取相同数据位置，环境变量仍优先', t => {
  const base = fixture(t)
  const folder = join(process.env.DSH_HOME, '新 目录', 'canvas')
  assert.equal(needsStorageSetup(), true)
  saveDirectory(prepareDirectory(folder))
  prepareStorage()
  assert.equal(needsStorageSetup(), false)
  assert.equal(storageRoot(), join(folder, 'dive'))
  const source = new URL('../../src/core/store/version-root.ts', import.meta.url).href
  const script = 'import { storageRoot } from ' + JSON.stringify(source) + '; process.stdout.write(storageRoot())'
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }), storageRoot())
  assert.equal(existsSync(join(base, 'dive')), false)
  process.env.AURABOT_DATA_DIR = join(base, 'other')
  assert.equal(storageRoot(), join(base, 'other', 'dive'))
})

test('旧安装沿用原库，拒绝接管无关目录或将 V1 子目录设为新位置', t => {
  const base = fixture(t)
  const dir = join(process.env.DSH_HOME, '目录')
  mkdirSync(join(dir, 'dive'), { recursive: true })
  writeFileSync(join(dir, 'dive/other.txt'), 'untouched')
  assert.throws(() => prepareDirectory(dir), /已有其他文件/)
  assert.throws(() => prepareDirectory(join(base, 'memory-assets')), /旧数据子目录/)
  assert.equal(prepareDirectory(base), base)
  prepareStorage()
  assert.equal(needsStorageSetup(), false)
})

test('正式版、Dive 和 Canvas 独立定位，不嵌套也不继承旧数据', t => {
  const base = fixture(t)
  const canvas = join(base, 'canvas')
  const dive = join(base, 'dive')
  const stable = join(base, V2_DATA_FOLDER)
  for (const path of [base, canvas, dive, stable]) {
    assert.equal(versionStorageRoot(path, '2.0.0-canvas.4'), canvas)
    assert.equal(versionStorageRoot(path, '2.0.0-dive.1'), dive)
    assert.equal(versionStorageRoot(path, '2.0.0'), stable)
    assert.equal(versionStorageRoot(path, '2.1.3+build.2'), stable)
    assert.equal(versionStorageRoot(path, '2.1.0-candy.2'), stable)
  }
  assert.equal(versionStorageRoot(join(base, 'v2'), '2.0.0'), stable)
  assert.equal(versionStorageRoot(join(base, 'v2'), '2.0.0-dive.1'), dive)
  for (const path of [base, canvas]) {
    mkdirSync(join(path, 'config'), { recursive: true })
    writeFileSync(join(path, 'config/.layout-v2'), '2')
  }
  assert.equal(versionStorageRoot(dive, '2.0.0-echo.1'), join(base, 'echo'))
  importPreviousV2(dive)
  assert.equal(existsSync(join(dive, 'config')), false)
  importPreviousV2(stable)
  assert.equal(existsSync(join(stable, 'config')), false)
})

test('V1 与 Beta 可独立回退，首次启动和重置均只写入 Dive', (t) => {
  const base = fixture(t)
  writeFileSync(join(base, 'config.json'), '{"owner":"v1"}')
  mkdirSync(join(base, 'v2/config'), { recursive: true })
  writeFileSync(join(base, 'v2/config/global.json'), '{"owner":"beta"}')
  prepareStorage()
  assert.equal(storageRoot(), join(base, 'dive'))
  assert.equal(existsSync(dataDir('config.json')), false)
  writeFileSync(join(storageRoot(), 'config/global.json'), '{}')
  writeFileSync(dataDir('sandbox-record'), 'v2 only')
  scheduleReset(false)
  applyPendingReset()
  prepareStorage()
  assert.deepEqual(readdirSync(base).sort(), ['config.json', 'dive', 'v2'])
  assert.equal(readFileSync(join(base, 'v2/config/global.json'), 'utf8'), '{"owner":"beta"}')
  assert.equal(readFileSync(join(base, 'config.json'), 'utf8'), '{"owner":"v1"}')
  assert.equal(existsSync(dataDir('sandbox-record')), false)
})
for (const prebuilt of [false, true])
  test('独立复制旧 v2 配置和数据库，断开写入后不再重新导入，预建目录=' + prebuilt, (t) => {
    const base = fixture(t)
    if (prebuilt) mkdirSync(join(base, 'v2'))
    const target = join(base, 'v2')
    for (const name of ['config', 'data/framework', 'logs', 'mappings'])
      mkdirSync(join(base, name), { recursive: true })
    writeFileSync(join(base, 'config/.layout-v2'), '2\n')
    writeFileSync(join(base, 'config/global.json'), '{"enabled":true}')
    writeFileSync(join(base, 'data/framework/dev-build.pid'), '123')
    writeFileSync(join(base, 'mappings/owned-sessions.jsonl'), 'history')
    const pluginHome = join(base, 'data/homes/example')
    const pluginData = join(base, 'data/plugins/@local/example')
    for (const dir of [pluginHome, pluginData]) mkdirSync(dir, { recursive: true })
    symlinkSync(
      pluginData,
      join(pluginHome, 'data'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    writeFileSync(join(pluginData, 'record'), 'from old v2')
    const old = new DatabaseSync(join(base, 'data/framework/example.sqlite'))
    let fresh
    try {
      old.exec(
        "PRAGMA journal_mode=WAL; CREATE TABLE sample (label TEXT); INSERT INTO sample VALUES ('before')",
      )
      importPreviousV2(target)
      fresh = new DatabaseSync(join(target, 'data/framework/example.sqlite'), { open: true })
      assert.equal(fresh.prepare('SELECT label FROM sample').get().label, 'before')
      importPreviousV2(target)
      fresh.exec("UPDATE sample SET label='after'")
      assert.equal(old.prepare('SELECT label FROM sample').get().label, 'before')
    } finally {
      fresh?.close()
      old.close()
    }
    assert.equal(
      readFileSync(join(target, 'data/plugins/@local/example/record'), 'utf8'),
      'from old v2',
    )
    assert.equal(existsSync(join(target, 'data/homes/example/data')), false)
    assert.equal(readFileSync(join(pluginHome, 'data/record'), 'utf8'), 'from old v2')
    assert.equal(existsSync(join(target, 'data/framework/dev-build.pid')), false)
    assert.equal(readFileSync(join(target, 'mappings/owned-sessions.jsonl'), 'utf8'), 'history')
    rmSync(join(target, 'mappings/owned-sessions.jsonl'))
    importPreviousV2(target)
    assert.equal(existsSync(join(target, 'mappings/owned-sessions.jsonl')), false)
    assert.equal(readFileSync(join(base, 'mappings/owned-sessions.jsonl'), 'utf8'), 'history')
    process.env.AURABOT_DATA_DIR = join(base, 'v2')
    assert.equal(storageRoot(), join(base, 'dive'))
  })

for (const fault of ['none', 'nonempty', 'copy', 'race'])
  test('预建空目录迁移保护 ' + fault, (t) => {
    const base = fixture(t)
    const dir = join(base, 'v2')
    process.env.AURABOT_DATA_DIR = dir
    mkdirSync(dir)
    mkdirSync(join(base, 'config'))
    const config = '{"legacy":true}'
    writeFileSync(join(base, 'config/.layout-v2'), '2')
    writeFileSync(join(base, 'config/global.json'), config)
    const sentinel = join(dir, 'new')
    if (fault === 'nonempty') writeFileSync(sentinel, '新数据')
    if (fault === 'copy' || fault === 'race') {
      const copy = fs.copyFileSync
      const mock = t.mock.method(fs, 'copyFileSync', (...args) => {
        if (fault === 'copy') throw Error('copy failed')
        writeFileSync(sentinel, '新数据')
        return copy(...args)
      })
      syncBuiltinESMExports()
      try {
        assert.throws(() => importPreviousV2(dir))
      } finally {
        mock.mock.restore()
        syncBuiltinESMExports()
      }
      if (fault === 'copy') assert.deepEqual(readdirSync(dir), [])
    }
    if (fault === 'nonempty' || fault === 'race') {
      assert.throws(() => importPreviousV2(dir), /未初始化/)
      assert.equal(readFileSync(sentinel, 'utf8'), '新数据')
    } else {
      importPreviousV2(dir)
      const file = join(dir, 'config/global.json')
      assert.equal(readFileSync(file, 'utf8'), config)
      writeFileSync(file, '{}')
      importPreviousV2(dir)
      assert.equal(readFileSync(file, 'utf8'), '{}')
    }
    assert.equal(readFileSync(join(base, 'config/global.json'), 'utf8'), config)
    assert.ok(!readdirSync(base).some((name) => name.startsWith('.v2-import-')))
  })

test('Dive 不从父级自动提取旧 Beta 档案，显式档案路径不重复拼接', t => {
  const base = fixture(t)
  mkdirSync(join(base, 'config'))
  writeFileSync(join(base, 'config/.layout-v2'), '2')
  writeFileSync(join(base, 'config/global.json'), '{"old":true}')
  process.env.AURABOT_DATA_DIR = base
  prepareStorage()
  assert.equal(storageRoot(), join(base, 'dive'))
  assert.equal(existsSync(join(storageRoot(), 'config/global.json')), false)
  process.env.AURABOT_DATA_DIR = storageRoot()
  assert.equal(storageRoot(), join(base, 'dive'))
  assert.equal(readFileSync(join(base, 'config/global.json'), 'utf8'), '{"old":true}')
})
