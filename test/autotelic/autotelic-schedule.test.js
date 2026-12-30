import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  scheduleConfig,
  quietOf,
  computeNextFire,
  createSchedule,
} from '../../packages/modules/autotelic/impl/plan/schedule.ts'
import { cleanupDir } from '../helpers/cleanup.js'

const BASE = {
  enabled: true,
  awakeFrom: 8,
  awakeTo: 23,
  minIntervalMinutes: 90,
  maxIntervalMinutes: 240,
  maxPerDay: 3,
}

function at(dayOffset = 0, h = 10, m = 0) {
  const d = new Date()
  d.setDate(d.getDate() + dayOffset)
  d.setHours(h, m, 0, 0)
  return d.getTime()
}

function tmpFile(t, name = 'schedule.json') {
  const dir = mkdtempSync(join(tmpdir(), 'autotelic-sched-'))
  t.after(() => cleanupDir(dir))
  return join(dir, name)
}

function makeSchedule(t, { settings = BASE, file = null, runImpl } = {}) {
  const calls = []
  let clock = at(0, 12, 0)
  const sch = createSchedule({
    settings: () => ({ ...settings }),
    file: file || '',
    now: () => clock,
    random: () => 0,
    run: async (reason, meta) => {
      calls.push({ reason, meta, at: clock })
      if (runImpl) return runImpl(reason, meta)
      return { ok: true }
    },
    hooks: { onError: () => {} },
  })
  return {
    sch,
    calls,
    clockOf: () => clock,
    setClock: (h, m = 0, dayOffset = 0) => {
      clock = at(dayOffset, h, m)
    },
  }
}

test('scheduleConfig：默认值 + 钳制', () => {
  const cfg = scheduleConfig({})
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.minIntervalMinutes, 90)
  assert.equal(cfg.maxPerDay, 3)
  const clamped = scheduleConfig({
    minIntervalMinutes: 1,
    maxIntervalMinutes: 99999,
    maxPerDay: -3,
    awakeFrom: 30,
  })
  assert.equal(clamped.minIntervalMinutes, 5)
  assert.equal(clamped.maxIntervalMinutes, 2880)
  assert.equal(clamped.maxPerDay, 0)
  assert.equal(clamped.awakeFrom, 24)
  assert.equal(scheduleConfig({ enabled: false }).enabled, false)
})

test('quietOf：醒着窗口取补集；全天醒 = 不启用安静（start===end）', () => {
  assert.deepEqual(quietOf(scheduleConfig({ awakeFrom: 8, awakeTo: 23 })), {
    quietStart: '23:00',
    quietEnd: '08:00',
  })
  assert.deepEqual(quietOf(scheduleConfig({ awakeFrom: 9, awakeTo: 24 })), {
    quietStart: '00:00',
    quietEnd: '09:00',
  })
  assert.deepEqual(
    quietOf(scheduleConfig({ awakeFrom: 0, awakeTo: 24 })),
    { quietStart: '00:00', quietEnd: '00:00' },
    '全天醒：安静视为不启用',
  )
})

test('computeNextFire：区间随机 + 安静时段推离', () => {
  const cfg = scheduleConfig(BASE)
  const noon = at(0, 12, 0)

  const at1 = computeNextFire({ now: noon, cfg, lastRunAt: noon, countToday: 0, random: () => 0 })
  assert.equal(at1 - noon, 90 * 60_000, 'random=0 → minInterval')
  const at2 = computeNextFire({ now: noon, cfg, lastRunAt: noon, countToday: 0, random: () => 1 })
  assert.equal(at2 - noon, 240 * 60_000, 'random=1 → maxInterval')

  const night = at(0, 23, 30)
  const at3 = computeNextFire({ now: night, cfg, lastRunAt: night, countToday: 0, random: () => 0 })
  assert.ok(new Date(at3).getHours() >= 8, '不落安静时段')

  const at4 = computeNextFire({ now: noon, cfg, lastRunAt: noon, countToday: 3, random: () => 0 })
  // Compare the following calendar day, including month and year rollovers.
  assert.equal(at4, at(1, 8))
})

test('computeNextFire：主人回话直方图轻推（样本≥5 向高回话小时偏）', () => {
  const cfg = scheduleConfig(BASE)
  const noon = at(0, 12, 0)
  const noHist = computeNextFire({
    now: noon,
    cfg,
    lastRunAt: noon,
    countToday: 0,
    random: () => 0,
  })

  const hist = new Array(24).fill(0)
  hist[14] = 5
  const withHist = computeNextFire({
    now: noon,
    cfg,
    lastRunAt: noon,
    countToday: 0,
    replyHours: hist,
    random: () => 0,
  })
  assert.equal(new Date(withHist).getHours(), 14, '直方图把落点轻推到主人常回话的 14 点')
  assert.equal(new Date(noHist).getHours(), 13, '无直方图不偏置（12 点 + 90min = 13 点）')
})

test('tick：总开关关闭 → wait(disabled)，不写状态不跑 run', async (t) => {
  const { sch, calls } = makeSchedule(t, { settings: { ...BASE, enabled: false } })
  const r = await sch.tick()
  assert.equal(r.action, 'wait')
  assert.equal(r.reason, 'disabled')
  assert.equal(calls.length, 0)
})

test('tick：安静时段 → wait(quiet)，不跑 run', async (t) => {
  const { sch, calls, setClock } = makeSchedule(t)
  setClock(2, 0)
  const r = await sch.tick()
  assert.equal(r.reason, 'quiet')
  assert.equal(calls.length, 0)
})

test('tick：当日上限 → wait(daily-max)', async (t) => {
  const file = tmpFile(t)
  const { sch, calls } = makeSchedule(t, { file, settings: { ...BASE, maxPerDay: 1 } })
  const t0 = at(0, 12, 0)
  await sch.tick(t0)
  const r1 = await sch.tick(at(0, 12, 46))
  assert.equal(r1.action, 'run', '第一轮到点跑')
  assert.equal(calls.length, 1)
  const r2 = await sch.tick(at(0, 12, 47))
  assert.equal(r2.reason, 'daily-max', '当日次数用尽（闸在 nextFireAt 之前判）')
  assert.equal(calls.length, 1)
})

test('tick：没到点 → wait(waiting)；到点 → run 且计数/状态落盘', async (t) => {
  const file = tmpFile(t)
  const { sch, calls } = makeSchedule(t, { file })
  const t0 = at(0, 12, 0)

  const r1 = await sch.tick(t0)
  assert.equal(r1.reason, 'waiting')
  assert.equal(calls.length, 0)

  const r2 = await sch.tick(t0 + 90 * 60_000)
  assert.equal(r2.action, 'run')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].meta.scheduled, true, '定时轨标记')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(saved.countToday, 1, '当日计数落盘')
  assert.equal(saved.day, new Date(t0).toDateString())
  assert.ok(saved.nextFireAt > t0 + 90 * 60_000, '跑完排下一次')
})

test('tick：in-flight 时撞上 → skipped-busy（坑#8，防重入自建标记）', async (t) => {
  let releaseRun
  const gate = new Promise((resolve) => {
    releaseRun = resolve
  })
  const { sch, calls } = makeSchedule(t, { runImpl: () => gate })
  const t0 = at(0, 12, 0)
  await sch.tick(t0)
  const first = sch.tick(t0 + 90 * 60_000)
  await new Promise((r) => setTimeout(r, 10))
  const busy = await sch.tick(t0 + 91 * 60_000)
  assert.equal(busy.action, 'skipped-busy', '在途时 tick 跳过')
  releaseRun()
  const done = await first
  assert.equal(done.action, 'run')
  assert.equal(calls.length, 1, '只跑了一轮，没有并发')
})

test('fire：跳过排程闸（间隔/当日次数），但不跳总开关与安静时段', async (t) => {
  const { sch, calls, setClock } = makeSchedule(t, { settings: { ...BASE, maxPerDay: 1 } })

  await sch.fire('面板：现在想想')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].meta.scheduled, false, '手动轨标记')
  await sch.fire('再来一次')
  assert.equal(calls.length, 2, '排程闸不拦手动')

  setClock(3, 0)
  const r = await sch.fire('半夜想想')
  assert.equal(r.outcome, 'skipped-quiet')
  assert.equal(calls.length, 2)
})

test('fire：总开关关 → skipped-disabled；防重入 → skipped-busy', async (t) => {
  let releaseRun
  const gate = new Promise((resolve) => {
    releaseRun = resolve
  })
  const { sch, calls, setClock } = makeSchedule(t, { runImpl: () => gate })
  await sch.tick(at(0, 12, 0))
  const first = sch.fire('面板：现在想想')
  await new Promise((r) => setTimeout(r, 10))
  const second = await sch.fire('又想想')
  assert.equal(second.outcome, 'skipped-busy', '在途时手动也跳过（坑#8）')
  releaseRun()
  await first
  assert.equal(calls.length, 1)
  setClock(3, 0)
})

test('fire：总开关关闭 → skipped-disabled', async (t) => {
  const { sch, calls } = makeSchedule(t, { settings: { ...BASE, enabled: false } })
  const r = await sch.fire('面板：现在想想')
  assert.equal(r.outcome, 'skipped-disabled')
  assert.equal(calls.length, 0)
})

test('ignite：事件入口走 fire 语义，且带事件侧冷却防风暴', async (t) => {
  const { sch, calls } = makeSchedule(t, { settings: { ...BASE, igniteCooldownMinutes: 45 } })
  const t0 = at(0, 12, 0)
  const r1 = await sch.ignite('技能沉淀完成', t0)
  assert.equal(r1.outcome, 'run')
  assert.ok(calls[0].reason.includes('点火'), 'reason 带点火标记')
  assert.equal(calls[0].meta.scheduled, false)
  const r2 = await sch.ignite('重要对话结束', t0 + 10 * 60_000)
  assert.equal(r2.outcome, 'skipped-ignite-cooldown', '45 分钟内第二次事件被冷却')
  assert.ok(r2.retryAt > t0, '给出重试时刻')
  const r3 = await sch.ignite('重要对话结束', t0 + 46 * 60_000)
  assert.equal(r3.outcome, 'run', '冷却过了照常点火')
})

test('自动事件和定时计划共享每日预算，手动运行仍可用', async (t) => {
  const { sch } = makeSchedule(t, { settings: { ...BASE, maxPerDay: 1 } })
  const noon = at(0, 12, 0)
  assert.equal((await sch.ignite('新观察', noon)).outcome, 'run')
  assert.equal((await sch.ignite('再次触发', noon + 3600_000)).outcome, 'skipped-daily-max')
  assert.equal((await sch.tick(noon + 3600_000)).reason, 'daily-max')
  assert.equal((await sch.fire('手动', noon + 3600_000)).outcome, 'run')
})

test('recordReply：按素材 id 去重记账进 24 桶，持久化', async (t) => {
  const file = tmpFile(t)
  const { sch } = makeSchedule(t, { file })
  const t0 = at(0, 10, 0)
  sch.recordReply(t0, 'qq:1')
  sch.recordReply(t0, 'qq:1')
  sch.recordReply(t0 + 60_000, 'qq:2')
  const v = sch.view(t0)
  assert.equal(v.replyHours[10], 2, '去重后记 2 条')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(saved.replyHours[10], 2, '落盘')
  assert.ok(saved.replyHoursSeen.includes('qq:1'))
})

test('跨天：countToday 清零；状态文件断电不丢账', async (t) => {
  const file = tmpFile(t)
  const { sch } = makeSchedule(t, { file, settings: { ...BASE, maxPerDay: 2 } })
  const t0 = at(0, 12, 0)
  await sch.tick(t0)
  await sch.tick(t0 + 90 * 60_000)
  const v1 = sch.view(t0 + 91 * 60_000)
  assert.equal(v1.countToday, 1)

  const v2 = sch.view(at(1, 12, 0))
  assert.equal(v2.countToday, 0, '跨天清零')
  assert.equal(v2.lastRunAt, t0 + 90 * 60_000, 'lastRunAt 保留')
})

test('状态文件损坏：回退内存态不抛错', async (t) => {
  const file = tmpFile(t)
  writeFileSync(file, 'broken', 'utf8')
  const { sch, calls } = makeSchedule(t, { file })
  const r = await sch.tick(at(0, 12, 0))
  assert.equal(r.reason, 'waiting')
  assert.equal(calls.length, 0)
})

test('view：面板字段齐全（enabled/quiet/inFlight/countToday/nextFireAt/lastOutcome）', async (t) => {
  const { sch } = makeSchedule(t)
  await sch.tick(at(0, 12, 0))
  const v = sch.view(at(0, 12, 1))
  assert.equal(v.enabled, true)
  assert.deepEqual(v.quiet, { quietStart: '23:00', quietEnd: '08:00' })
  assert.equal(v.inFlight, false)
  assert.equal(v.countToday, 0)
  assert.ok(v.nextFireAt > 0)
  assert.equal(v.lastOutcome, '')
})
