import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { createTaskSchedules } from '../../packages/modules/chat/subagent/schedules.ts'

const ROOM = 'group:g1#qq/bot1'
const CFG = { enabled: true, files: { enabled: true } }

function env(t, over = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aura-schedules-'))
  const file = join(dir, 'plans.json')
  if (over.seed) writeFileSync(file, JSON.stringify(over.seed))
  const wakes = []
  const warns = []
  const state = {
    online: true,
    running: false,
    wake: async (room, text, opts) => {
      wakes.push({ room, text, opts })
      opts.claim?.()
      return { ok: true }
    },
    ...over,
  }
  const schedules = createTaskSchedules({
    file,
    botOf: () => ({ status: state.online ? 'online' : 'offline', selfId: 'bot1' }),
    getConfig: () => CFG,
    eligible: () => true,
    wake: (room, text, opts) => state.wake(room, text, opts),
    log: { warn: (...a) => warns.push(a) },
    running: () => state.running,
  })
  t.after(() => {
    schedules.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  return { schedules, file, wakes, warns, state }
}

const read = (file) => JSON.parse(readFileSync(file, 'utf8'))

async function until(fn, ms = 8000) {
  for (let i = 0; i < ms / 100; i++) {
    if (fn()) return true
    await delay(100)
  }
  return false
}

const oneShot = (next, extra = {}) => ({
  id: 'plan-one', sid: 's1', room: ROOM, login: 'bot1', rank: 5,
  scope: 'workspace', user: 'u1', instruction: 'go', next, ...extra,
})

test('one-shot due in window: wakes the original session then consumes the plan', async (t) => {
  const { schedules, file, wakes } = env(t, { seed: [oneShot(Date.now() - 50)] })
  assert.ok(await until(() => wakes.length === 1), 'expected one wake')
  assert.equal(wakes[0].opts.id, 'plan-one')
  assert.match(wakes[0].text, /定时操作到期/)
  assert.ok(await until(() => read(file).length === 0), 'one-shot plan should be consumed')
  assert.equal(schedules.get('plan-one'), undefined)
})

test('stale occurrence (>=60s late) is skipped, never replayed after downtime', async (t) => {
  const { file, wakes } = env(t, { seed: [oneShot(Date.now() - 120000)] })
  assert.ok(await until(() => read(file).length === 0), 'stale one-shot should be dropped')
  await delay(300)
  assert.equal(wakes.length, 0, 'a stale occurrence must not wake the session')
})

test('an occurrence still running is not overlapped by the next tick', async (t) => {
  const e = env(t, { seed: [oneShot(Date.now() - 50)], running: true })
  assert.ok(await until(() => read(e.file).length === 0), 'overlapped occurrence should advance')
  await delay(300)
  assert.equal(e.wakes.length, 0)
})

test('cron plan recomputes (and does not fire) when the timezone changes', async (t) => {
  const prevTZ = process.env.TZ
  process.env.TZ = 'America/New_York'
  t.after(() => { if (prevTZ === undefined) delete process.env.TZ; else process.env.TZ = prevTZ })
  const { file, wakes } = env(t, { seed: [{ ...oneShot(Date.now() - 50), cron: '0 9 * * *', zone: 'UTC' }] })
  assert.ok(await until(() => read(file)[0]?.zone === 'America/New_York'), 'zone should be updated')
  await delay(300)
  assert.equal(wakes.length, 0, 'a zone change must re-arm, not fire the stale occurrence')
  assert.ok(read(file)[0].next > Date.now(), 'next should be recomputed into the future')
})

test('manage rejects ambiguous, missing, past or timezone-less times', (t) => {
  const { schedules } = env(t)
  const ctx = { room: ROOM, user: 'u1', sid: 's1', rank: 5 }
  const at = new Date(Date.now() + 60000).toISOString()
  assert.throws(() => schedules.manage(ctx, { action: 'schedule', goal: 'g', at, cron: '0 9 * * *' }), /一种执行时间/)
  assert.throws(() => schedules.manage(ctx, { action: 'schedule', goal: 'g' }), /一种执行时间/)
  const noTz = new Date(Date.now() + 86400000).toISOString().replace(/Z$/, '')
  assert.throws(() => schedules.manage(ctx, { action: 'schedule', goal: 'g', at: noTz }), /含时区的未来时间/)
  assert.throws(() => schedules.manage(ctx, { action: 'schedule', goal: 'g', at: new Date(Date.now() - 60000).toISOString() }), /含时区的未来时间/)
  assert.throws(() => schedules.manage(ctx, { action: 'schedule', goal: 'x'.repeat(6001), at }), /验收标准/)
})

test('manage rejects a duplicate plan and lists / unschedules the rest', (t) => {
  const { schedules, file } = env(t)
  const ctx = { room: ROOM, user: 'u1', sid: 's1', rank: 5 }
  const first = schedules.manage(ctx, { action: 'schedule', goal: 'G', cron: '0 9 * * *' })
  assert.equal(first.ok, true)
  assert.throws(() => schedules.manage(ctx, { action: 'schedule', goal: 'G', cron: '0 9 * * *' }), /已有相同计划/)
  assert.match(schedules.manage(ctx, { action: 'schedules' }).message, /plan-/)
  assert.equal(schedules.manage(ctx, { action: 'unschedule', id: first.id }).ok, true)
  assert.equal(read(file).length, 0)
  assert.match(schedules.manage(ctx, { action: 'schedules' }).message, /没有定时操作/)
  assert.throws(() => schedules.manage(ctx, { action: 'unschedule', id: first.id }), /找不到对应计划/)
})

test('take hands an admitted plan to the task tool exactly once', async (t) => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const e = env(t, {
    seed: [oneShot(Date.now() - 50)],
    wake: async (room, text, opts) => {
      e.wakes.push({ room, text, opts })
      await gate
      opts.claim?.()
      return { ok: true }
    },
  })
  assert.ok(await until(() => e.wakes.length === 1), 'expected the plan to be admitted')
  const plan = e.schedules.take('plan-one')
  assert.equal(plan.instruction, 'go')
  assert.throws(() => e.schedules.take('plan-one'), /本次已执行/)
  release()
  e.schedules.dispose()
})

test('a damaged plan file is preserved and refuses management', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aura-schedules-'))
  const file = join(dir, 'plans.json')
  writeFileSync(file, 'not-json{')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const warns = []
  const schedules = createTaskSchedules({
    file,
    botOf: () => ({ status: 'online', selfId: 'bot1' }),
    getConfig: () => CFG,
    eligible: () => true,
    wake: async () => ({ ok: true }),
    log: { warn: (...a) => warns.push(a) },
    running: () => false,
  })
  t.after(() => schedules.dispose())
  assert.throws(() => schedules.manage({ room: ROOM, user: 'u1', sid: 's1', rank: 5 }, { action: 'schedules' }), /没有可用的定时任务权限/)
  assert.equal(readFileSync(file, 'utf8'), 'not-json{', 'the damaged file must be left untouched')
  assert.ok(warns.length, 'damage should be logged')
})

test('旧分组释放后，迟到的计划回执不能消费计划或覆盖新实例写入的记录', async t => {
  const gate = Promise.withResolvers()
  const done = Promise.withResolvers()
  const e = env(t, {
    seed: [oneShot(Date.now() - 50)],
    wake: async (room, text, opts) => {
      e.wakes.push({ room, text, opts })
      await gate.promise
      done.resolve()
      return { ok: false, reason: 'disabled' }
    },
  })
  assert.ok(await until(() => e.wakes.length === 1))
  e.schedules.dispose()
  const fresh = [{ ...oneShot(Date.now() + 60000), id: 'plan-new' }]
  writeFileSync(e.file, JSON.stringify(fresh))
  const { opts } = e.wakes[0]
  assert.equal(opts.current(), false)
  assert.throws(() => opts.claim(), /失效/)
  gate.resolve()
  await done.promise
  await delay(0)
  assert.deepEqual(read(e.file), fresh)
})
