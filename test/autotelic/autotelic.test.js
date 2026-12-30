import { registerConversationTests } from './autotelic-conversation.cases.js'
import { normalize } from '../../src/core/config/index.ts'
import { schemaDefaults, schemaToSettings } from '../../src/core/config/shape/schema.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAuditor } from '../../packages/modules/autotelic/impl/observe/audit.ts'
import { apply, config } from '../../packages/modules/autotelic/index.ts'
import { createMood } from '../../packages/modules/mood/state.ts'
import { cleanupDir } from '../helpers/cleanup.js'
import { hostCtx } from '../helpers/chat-facade.js'

function tmpDir(t, name) {
  const root = mkdtempSync(join(tmpdir(), `aurabot-autotelic-${name}-`))
  t.after(() => cleanupDir(root))
  return root
}

function mkAuditor(t, name, { chatMap = {}, owned = () => true, flushMs = 1, ownRoot = '' } = {}) {
  const dir = tmpDir(t, name)
  const debug = []
  const auditor = createAuditor({
    dir,
    chatOfSession: (sid) => chatMap[sid] || '',
    isOwnedSession: owned,
    log: { debug: (...v) => debug.push(v.join(' ')) },
    flushMs,
    ownRoot,
  })
  t.after(() => auditor.dispose())
  return { dir, auditor, debug }
}

function chainFile(dir) {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.jsonl`
}

registerConversationTests({ mkAuditor, chainFile, tmpDir })

function contextFor(root, routes, enabled = false) {
  const rootConfig = { owners: [{ platform: 'qq', userId: '' }] }
  const route = (path, handler) => {
    routes[path] = handler
  }
  return {
    dataDir: (...parts) => join(root, 'modules-data', 'autotelic', ...parts),
    config: { ...schemaDefaults(config), enabled },
    server: { get: route, post: route },
    root: { config: rootConfig, read: () => rootConfig },
    ...hostCtx({ autotelicAuditOn: enabled }),
    setInterval() {},
    tool() {},
    provide() {},
    logger: { debug() {}, info() {}, warn() {} },
  }
}

async function collectEmotions(t, snapshots) {
  const ctx = contextFor(tmpDir(t, 'emotion'), {})
  const mood = {}
  const get = ctx.get
  ctx.get = (name) => (name === 'mood' ? mood : get(name))
  let heartbeat
  ctx.setInterval = (fn, ms) => {
    if (ms === 60_000) heartbeat = fn
  }
  const { observe } = apply(ctx, ctx.config)
  for (const snapshot of snapshots) {
    mood.state = typeof snapshot === 'function' ? snapshot : () => snapshot
    await heartbeat()
  }
  return observe.list({ source: 'emotion' })
}

test('#831 首次心跳忽略已经衰减到阈值以下的情绪残值', async (t) => {
  const file = join(tmpDir(t, 'mood'), 'mood.json')
  const mood = createMood({
    filePath: () => file,
    getConfig: () => ({ mood: { enabled: true, halfLifeHours: 5 } }),
  })
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 })
  mood.feel('happy', { weight: 0.45 })
  t.mock.timers.tick(25 * 3_600_000)
  assert.equal(mood.state().emotions.happy, 0.0140625)
  assert.equal(mood.state().emotionTop, null)
  assert.deepEqual(await collectEmotions(t, [mood.state]), [])
})

test('#831 连续的同一主情绪只记一次，消退后重现可再记', async (t) => {
  const happy = { key: 'happy' }
  const rows = await collectEmotions(t, [
    { emotionsAt: 1, emotionTop: happy, emotions: { happy: 0.45 } },
    { emotionsAt: 2, emotionTop: happy, emotions: { happy: 0.28 } },
    { emotionsAt: 3, emotionTop: null, emotions: { happy: 0.01 } },
    { emotionsAt: 4, emotionTop: happy, emotions: { happy: 0.45 } },
  ])
  assert.deepEqual(rows.map((r) => r.ts), [1, 4])
  assert.ok(rows.every((r) => r.tag === '牵挂' && r.text.includes('「happy」')))
})

test('#831 旧快照、读取失败和无效时间戳不改变主情绪去重状态', async (t) => {
  const warm = { key: 'warm' }
  const calm = { key: 'calm' }
  const rows = await collectEmotions(t, [
    { emotionsAt: 10, emotionTop: warm },
    { emotionsAt: 12, emotionTop: warm },
    { emotionsAt: 11, emotionTop: null },
    { emotionsAt: 12, emotionTop: calm },
    () => { throw new Error('暂时读不到心情') },
    { emotionsAt: 20 },
    { emotionsAt: Infinity, emotionTop: null },
    { emotionsAt: 13, emotionTop: warm },
    { emotionsAt: 14, emotionTop: calm },
  ])
  assert.deepEqual(rows.map((r) => r.ts), [10, 14])
  assert.match(rows[1].text, /「calm」/)
})

test('模块启动后公开状态路由与审计信息', async (t) => {
  const root = tmpDir(t, 'module')
  const routes = {}
  const ctx = contextFor(root, routes)
  const exported = apply(ctx, ctx.config)
  assert.equal(typeof exported.auditDir, 'function')
  assert.equal(typeof exported.schedule.tick, 'function', 'v5：模块导出排程器（双轨触发）')
  assert.equal(typeof exported.runRound, 'function', 'v5：模块导出一轮回味（决策环入口）')
  assert.equal(
    ctx.dataDir('audit').includes(join('modules-data', 'autotelic', 'audit')),
    true,
    '审计目录在 modules-data/autotelic/audit，不多一层',
  )
  const status = await routes['/autotelic/status']()
  assert.equal(status.ok, true)
  assert.equal(status.enabled, true)
  assert.equal(status.audit.wired, false, 'host 没接线时如实报告「未开启」')
  assert.equal(status.audit.today, 0)
  assert.equal(status.audit.chain.ok, true, '空目录 = 完好的空链')
  assert.deepEqual(status.tasks, [], '默认关时账本是空的')
  const takeover = await routes['/autotelic/takeover-status']()
  assert.equal(takeover.on, false)
  assert.deepEqual(takeover.takeover, { active: false, targets: [] })
  assert.deepEqual(
    Object.keys(routes).sort(),
    [
      '/autotelic/confirm',
      '/autotelic/day',
      '/autotelic/decisions',
      '/autotelic/feedback',
      '/autotelic/journal',
      '/autotelic/plan',
      '/autotelic/preview',
      '/autotelic/proposals',
      '/autotelic/run',
      '/autotelic/skills',
      '/autotelic/status',
      '/autotelic/step',
      '/autotelic/takeover',
      '/autotelic/takeover-status',
      '/autotelic/tune',
    ].sort(),
    'v5：状态/手动回味(plan、run 别名)/单步退役提示/确认闸/反馈回路/决策审计/复盘刊物/技能/提案/某天记录/接管与还原/接管状态/调参',
  )
})

test('模块壳：host 接线后状态路由显示「审计已开启」与当日条数', async (t) => {
  const root = tmpDir(t, 'module-wired')
  const routes = {}
  const ctx = contextFor(root, routes, true)
  apply(ctx, ctx.config)

  const auditDir = join(root, 'modules-data', 'autotelic', 'audit')
  mkdirSync(auditDir, { recursive: true })
  writeFileSync(join(auditDir, chainFile(auditDir)), '\n', 'utf8')
  const status = await routes['/autotelic/status']()
  assert.equal(status.audit.wired, true)
  assert.equal(status.audit.chain.total, 0)
  const preview = await routes['/autotelic/preview']()
  assert.equal(preview.ok, true)
  assert.ok(Array.isArray(preview.recent))
  assert.equal(preview.nextFireAt, preview.schedule.nextFireAt)
  assert.ok(preview.observe.total >= preview.recent.length)
})

test('声明式配置：settings 覆盖所有用户可见键，内部键不进面板', () => {
  const keys = schemaToSettings(config)
    .filter((field) => !field.hidden)
    .map((s) => s.key)

  const INTERNAL = ['takenOver', 'takeoverExtra', 'presetIdOverride']
  const visible = Object.keys(schemaDefaults(config))
    .filter((k) => !INTERNAL.includes(k))
    .sort()
  assert.deepEqual(
    keys.sort(),
    visible,
    'settings 数组与 defaults 对齐（内部键除外；面板按数组生成）',
  )
  for (const k of INTERNAL)
    assert.equal(keys.includes(k), false, `内部键 ${k} 不该出现在面板表单里`)
  assert.equal(normalize({}).modules.autotelic.enabled, true, '默认启动自主计划')
  assert.equal(
    normalize({ modules: { autotelic: { enabled: false } } }).modules.autotelic.enabled,
    false,
    '保留显式停用',
  )
  assert.equal(schemaDefaults(config).presetIdOverride, false, 'presetId 覆盖开关默认关（§9）')
  assert.equal(
    schemaDefaults(config).takeover,
    false,
    '接管默认关（主人手动点才生效，TAKEOVER §3）',
  )
  assert.equal(
    schemaDefaults(config).constraintRules,
    '',
    '强制约束规则默认空（主人没写约束=她只有代码层硬禁区）',
  )
  assert.equal(schemaDefaults(config).autoConfirmOwner, false, 'touch-owner 默认全要确认（§3.5）')

  for (const retired of [
    'minCuriosity',
    'maxCandidates',
    'allowFreeTasks',
    'evalModel',
    'allowAct',
  ]) {
    assert.equal(keys.includes(retired), false, `${retired} 已随 v3 决策管线退役`)
    assert.equal(retired in schemaDefaults(config), false, `${retired} 不再有默认值`)
  }
})
