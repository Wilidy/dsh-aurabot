import test from 'node:test'
import assert from 'node:assert/strict'
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { importPreviousV2 } from '../../src/core/store/import-version.ts'
import { prepareStorage } from '../../src/core/store/layout.ts'

function fixture(t, emptyTarget = false) {
  const base = mkdtempSync(join(tmpdir(), 'aurabot-import-empty-'))
  const root = join(base, 'v2')
  const files = {
    'config/.layout-v2': '2\n',
    'config/global.json': '{"enabled":true,"label":"previous-v2"}\n',
    'logs/chat/example.jsonl': '{"content":"previous history"}\n',
    'mappings/owned-sessions.jsonl': 'previous sessions\n',
  }
  for (const [relative, content] of Object.entries(files)) {
    const path = join(base, relative)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, content)
  }
  if (emptyTarget) mkdirSync(root)
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const sourceUnchanged = () => {
    for (const [relative, content] of Object.entries(files))
      assert.equal(readFileSync(join(base, relative), 'utf8'), content, relative)
  }
  const imported = () => {
    for (const [relative, content] of Object.entries(files))
      assert.equal(readFileSync(join(root, relative), 'utf8'), content, relative)
    sourceUnchanged()
  }
  return { base, root, sourceUnchanged, imported }
}

test('目标不存在时独立导入旧 V2 配置、流水和会话映射', (t) => {
  const { root, imported } = fixture(t)
  importPreviousV2(root)
  imported()
})

test('预建空目标目录时仍导入旧 V2，数据库与源库独立', (t) => {
  const { base, root, imported } = fixture(t, true)
  mkdirSync(join(base, 'data/framework'), { recursive: true })
  const source = join(base, 'data/framework/example.sqlite')
  const db = new DatabaseSync(source)
  try {
    db.exec("CREATE TABLE sample (label TEXT); INSERT INTO sample VALUES ('before')")
  } finally {
    db.close()
  }
  importPreviousV2(root)
  imported()
  const copy = new DatabaseSync(join(root, 'data/framework/example.sqlite'))
  try {
    assert.equal(copy.prepare('SELECT label FROM sample').get().label, 'before')
    copy.exec("UPDATE sample SET label='after'")
  } finally {
    copy.close()
  }
  const original = new DatabaseSync(source)
  try {
    assert.equal(original.prepare('SELECT label FROM sample').get().label, 'before')
  } finally {
    original.close()
  }
})

test('prepareStorage 不会把预建空目录静默初始化成没有旧数据的新库', (t) => {
  const { base, root, imported } = fixture(t, true)
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = base
  try {
    prepareStorage()
    imported()
    assert.equal(readFileSync(join(root, 'config/.layout-v2'), 'utf8'), '2\n')
  } finally {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  }
})

test('未初始化的非空目标必须拒绝导入且保留现有文件', (t) => {
  const { root, sourceUnchanged } = fixture(t, true)
  writeFileSync(join(root, 'keep.txt'), 'do not overwrite')
  assert.throws(() => importPreviousV2(root), /未初始化/)
  assert.equal(readFileSync(join(root, 'keep.txt'), 'utf8'), 'do not overwrite')
  assert.equal(existsSync(join(root, 'config/.layout-v2')), false)
  sourceUnchanged()
})

test('已经初始化的目标不重新导入或覆盖新配置', (t) => {
  const { root, sourceUnchanged } = fixture(t, true)
  mkdirSync(join(root, 'config'))
  writeFileSync(join(root, 'config/.layout-v2'), '2\n')
  writeFileSync(join(root, 'config/global.json'), '{"label":"current-v2"}')
  importPreviousV2(root)
  assert.equal(readFileSync(join(root, 'config/global.json'), 'utf8'), '{"label":"current-v2"}')
  sourceUnchanged()
})

test('从空目录导入后重复调用不会覆盖新配置或重复复制', (t) => {
  const { base, root, imported, sourceUnchanged } = fixture(t, true)
  importPreviousV2(root)
  imported()
  writeFileSync(join(root, 'config/global.json'), '{"label":"changed"}')
  importPreviousV2(root)
  assert.equal(readFileSync(join(root, 'config/global.json'), 'utf8'), '{"label":"changed"}')
  assert.equal(readdirSync(base).some((name) => name.startsWith('.v2-import-')), false)
  sourceUnchanged()
})

test('复制失败后保留空目标与源数据，清理暂存目录并允许重试', (t) => {
  const { base, root, imported, sourceUnchanged } = fixture(t, true)
  const copy = t.mock.method(fs, 'copyFileSync', () => {
    throw new Error('模拟复制失败')
  })
  syncBuiltinESMExports()
  try {
    assert.throws(() => importPreviousV2(root), /模拟复制失败/)
  } finally {
    copy.mock.restore()
    syncBuiltinESMExports()
  }
  assert.deepEqual(readdirSync(root), [])
  assert.equal(readdirSync(base).some((name) => name.startsWith('.v2-import-')), false)
  sourceUnchanged()
  importPreviousV2(root)
  imported()
})

test('复制期间目标变为非空时拒绝替换并保留新写入的文件', (t) => {
  const { base, root, sourceUnchanged } = fixture(t, true)
  const originalCopy = fs.copyFileSync
  const copy = t.mock.method(fs, 'copyFileSync', (...args) => {
    originalCopy(...args)
    writeFileSync(join(root, 'keep.txt'), 'created during import')
  })
  syncBuiltinESMExports()
  try {
    assert.throws(() => importPreviousV2(root))
  } finally {
    copy.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(readFileSync(join(root, 'keep.txt'), 'utf8'), 'created during import')
  assert.equal(existsSync(join(root, 'config/.layout-v2')), false)
  assert.equal(readdirSync(base).some((name) => name.startsWith('.v2-import-')), false)
  sourceUnchanged()
})
