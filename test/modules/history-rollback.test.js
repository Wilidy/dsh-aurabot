import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import {
  applyPendingReset,
  applyPendingRollback,
  cancelRollback,
  createFullSnapshot,
  listHistorySnapshots,
  rollbackPending,
  scheduleReset,
  scheduleRollback,
} from '../../packages/app/backup/reset.ts'

function snapshotTest(title, run) {
  for (const leaf of ['dive', 'canvas', 'v2']) {
    test(title + ' · ' + leaf, t => run(t, leaf))
  }
}

snapshotTest('历史回滚：先归档当前数据再从历史快照恢复，且原始快照完整保留可重复回滚', (t, leaf) => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-rollback-test-'))
  const profile = join(root, 'dive')
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = leaf === 'dive' ? root : join(root, leaf)
  t.after(() => {
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    cleanupDir(root)
  })

  mkdirSync(join(profile, 'config'), { recursive: true })
  writeFileSync(
    join(profile, 'config', 'settings.json'),
    JSON.stringify({ marker: 'v1-snapshot' }),
    'utf8',
  )
  writeFileSync(join(profile, 'config.json'), JSON.stringify({ marker: 'v1-root' }), 'utf8')

  scheduleReset(true)
  const archived = applyPendingReset()
  assert.ok(archived && existsSync(archived), '重置时应产生历史备份快照')

  mkdirSync(join(profile, 'config'), { recursive: true })
  writeFileSync(
    join(profile, 'config', 'settings.json'),
    JSON.stringify({ marker: 'v2-current' }),
    'utf8',
  )
  writeFileSync(join(profile, 'config.json'), JSON.stringify({ marker: 'v2-root' }), 'utf8')

  const list = listHistorySnapshots()
  assert.equal(list.length, 1)
  const snap = list[0]
  assert.ok(snap.files >= 1)

  scheduleRollback(snap.id)
  assert.equal(rollbackPending(), true)
  cancelRollback()
  assert.equal(rollbackPending(), false)

  scheduleRollback(snap.id)
  const result = applyPendingRollback()
  assert.ok(result, '重启应用回滚应成功执行')
  assert.equal(result.snapshotId, snap.id)
  assert.ok(existsSync(result.archivedCurrent), '回滚前应先将当前数据自动备份为新快照')

  const restored = JSON.parse(readFileSync(join(profile, 'config', 'settings.json'), 'utf8'))
  assert.equal(restored.marker, 'v1-snapshot', '应已完整恢复为目标快照内容')

  const afterList = listHistorySnapshots()
  assert.equal(afterList.length, 2, '原快照应完整保留，同时新增回滚前快照')
  assert.ok(
    afterList.some((item) => item.id === snap.id),
    '原快照不可被消费删除',
  )
  assert.equal(rollbackPending(), false)
})

snapshotTest('共享完整快照备份：手动完整备份与重置前备份共用同一目录结构且支持直接回滚', (t, leaf) => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-full-snapshot-test-'))
  const profile = join(root, 'dive')
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = leaf === 'dive' ? root : join(root, leaf)
  t.after(() => {
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    cleanupDir(root)
  })

  mkdirSync(join(profile, 'config'), { recursive: true })
  mkdirSync(join(profile, 'data', 'plugins', 'demo'), { recursive: true })
  mkdirSync(join(profile, 'logs'), { recursive: true })
  writeFileSync(join(profile, 'config', 'global.json'), JSON.stringify({ marker: 'manual-v1' }), 'utf8')
  writeFileSync(join(profile, 'data', 'plugins', 'demo', 'state.db'), 'sqlite-bytes', 'utf8')
  writeFileSync(join(profile, 'logs', 'history.log'), 'keep-me', 'utf8')
  writeFileSync(join(profile, 'dev-build.pid'), '99999', 'utf8')

  const progress = []
  const created = createFullSnapshot({
    kind: 'backup',
    onProgress: (p) => progress.push({ ...p }),
  })
  assert.equal(created.kind, 'backup')
  assert.equal(created.label, '手动完整备份')
  assert.ok(existsSync(created.path))
  assert.equal(created.files, 3, '应完整复制配置、插件数据与日志，跳过运行态 pid 文件')
  assert.ok(progress.length >= 2)
  assert.equal(existsSync(join(created.path, 'dev-build.pid')), false)

  writeFileSync(join(profile, 'config', 'global.json'), JSON.stringify({ marker: 'manual-v2' }), 'utf8')
  const listed = listHistorySnapshots()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, created.id)
  assert.equal(listed[0].kind, 'backup')

  scheduleRollback(created.id)
  const rolled = applyPendingRollback()
  assert.equal(rolled.snapshotId, created.id)
  assert.equal(
    JSON.parse(readFileSync(join(profile, 'config', 'global.json'), 'utf8')).marker,
    'manual-v1',
  )
  assert.equal(
    readFileSync(join(profile, 'data', 'plugins', 'demo', 'state.db'), 'utf8'),
    'sqlite-bytes',
  )
  assert.equal(created.path.startsWith(join(profile, '.backup')), true, '快照应统一存放在 当前档案的 .backup 下')
})

snapshotTest('防嵌套膨胀：连续多次完整备份与重置均跳过 .backup，绝不出现递归嵌套备份', (t, leaf) => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-no-nesting-test-'))
  const profile = join(root, 'dive')
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = leaf === 'dive' ? root : join(root, leaf)
  t.after(() => {
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    cleanupDir(root)
  })

  mkdirSync(join(profile, 'config'), { recursive: true })
  mkdirSync(join(profile, 'data', 'plugins', 'demo'), { recursive: true })
  writeFileSync(join(profile, 'config', 'global.json'), JSON.stringify({ marker: 'round-1' }), 'utf8')
  writeFileSync(join(profile, 'data', 'plugins', 'demo', 'payload.txt'), 'A'.repeat(2048), 'utf8')

  const snap1 = createFullSnapshot({ kind: 'backup' })
  const snap2 = createFullSnapshot({ kind: 'backup' })
  const snap3 = createFullSnapshot({ kind: 'backup' })

  assert.equal(snap1.files, 2)
  assert.equal(snap2.files, 2, '第二次备份不应把第一次的 .backup 打包进去')
  assert.equal(snap3.files, 2, '第三次备份体积与文件数应保持恒定')
  assert.equal(snap2.sizeBytes, snap1.sizeBytes)
  assert.equal(snap3.sizeBytes, snap1.sizeBytes)
  assert.equal(existsSync(join(snap2.path, '.backup')), false)
  assert.equal(existsSync(join(snap3.path, '.backup')), false)

  for (let i = 1; i <= 3; i++) {
    mkdirSync(join(profile, 'config'), { recursive: true })
    writeFileSync(
      join(profile, 'config', 'global.json'),
      JSON.stringify({ marker: `reset-${i}` }),
      'utf8',
    )
    scheduleReset(true)
    const archived = applyPendingReset()
    assert.ok(archived && archived.startsWith(join(profile, '.backup')))
    assert.equal(
      existsSync(join(archived, '.backup')),
      false,
      `第 ${i} 次重置归档中不得包含 .backup`,
    )
  }

  const all = listHistorySnapshots()
  assert.equal(all.length, 6, '3 次手动备份 + 3 次重置归档全部平铺在 .backup 内')
  for (const item of all) {
    assert.equal(existsSync(join(item.path, '.backup')), false)
  }
})
