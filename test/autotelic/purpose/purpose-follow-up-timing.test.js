import { registerTimingTests } from './purpose-follow-up-timing-timing.cases.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReminders } from '../../../packages/modules/purpose/impl/module/reminders.ts'

const now = new Date(2026, 11, 2, 16).getTime()
const morning = now - 6 * 3600_000
const privateLine = (text) => ({
  id: 'original',
  source: 'qq',
  kind: 'owner',
  who: '主人',
  text,
  at: morning,
  meta: { type: 'private' },
})

registerTimingTests({ privateLine, now, morning })

test('到期的联系、交流和过期意图跳过生成', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'purpose-separate-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  t.mock.method(Date, 'now', () => morning)
  const cfg = { enabled: true, speakUp: { reminderEnabled: true, reminderLimit: 6 } }
  const lines = []
  const sent = []
  const plans = createReminders({
    noteSocialDelivery() {},
    getConfig: () => cfg,
    purposeDir: (name) => join(directory, name),
    log: { info() {}, warn() {} },
    hub: {},
    clean: (text) => text,
    channel: {
      target: { id: 'owner' },
      recent: () => lines,
      busy: () => false,
      available: () => true,
      generate: () => {
        sent.push('生成')
      },
      send: async (text) => {
        sent.push(text)
        return true
      },
    },
  })
  const add = (note, mode, expires) => plans.addIntention('2026-12-02 16:00', note, 'follow-up', '', mode, expires)
  assert.equal(add('无效模式', 'other').ok, false)
  assert.equal(add('过早', 'topic', '2026-12-02 15:55').ok, false)
  assert.equal(add('确认联系', 'contact').ok, true)
  assert.equal(add('确认交流', 'exchange').ok, true)
  assert.equal(add('取衣服', 'topic', '2026-12-02 16:01').ok, true)
  lines.push({ role: 'user', at: morning + 60000, text: '你好' }, { role: 'assistant', at: morning + 70000, text: '嗨' })
  Date.now.mock.mockImplementation(() => now + 120000)
  await plans.tickReminders()
  assert.deepEqual(plans.intentionList(), [])
  assert.deepEqual(sent, [])
})

function commitment(t, mode = 'remind') {
  const dir = mkdtempSync(join(tmpdir(), 'purpose-checkin-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const at = h => new Date(2026, 11, 2, h).getTime()
  let clock = at(7)
  t.mock.method(Date, 'now', () => clock)
  const lines = [], sent = []
  const channel = {
    target: { id: 'owner' }, available: () => true, busy: () => false,
    recent: () => lines,
    generate: () => '记得打卡',
    send: async text => { sent.push(text); return true },
  }
  const plans = createReminders({
    noteSocialDelivery() {},
    getConfig: () => ({ enabled: true, speakUp: { reminderEnabled: true } }),
    purposeDir: name => join(dir, name), log: { info() {}, warn() {} },
    hub: {}, clean: text => text, channel,
  })
  const task = plans.addIntention('2026-12-02 09:00', '打卡', 'follow-up', '', 'topic', '', mode, '2026-12-02 08:00')
  assert.equal(task.ok, true)
  clock = at(8)
  const say = (text, role = 'user') => lines.push({ role, at: clock, text })
  const run = async (minute = 0) => {
    clock = at(9) + minute * 60_000
    await Promise.all([plans.tickReminders(), plans.tickReminders()])
  }
  return { channel, sent, plans, task, say, run }
}

test('八点已确认或已自然提醒，九点不再发，精确预约不受影响', async t => {
  for (const [text, role] of [['我打完卡了', 'user'], ['记得打卡哦', 'assistant']]) {
    const { say, plans, run, sent } = commitment(t)
    assert.ok(plans.addReminder('2026-12-02 09:00', '打卡').ok)
    say(text, role)
    await plans.tickReminders()
    assert.equal(plans.intentionList().length, 0)
    await run()
    assert.deepEqual(sent, ['记得打卡'])
    Date.now.mock.restore()
  }
})

test('提及、否定、询问不算完成，忙于生成时新进展优先', async t => {
  const { plans, task, say, run, sent, channel } = commitment(t)
  for (const text of ['今天要打卡', '我还没打卡', '你打卡了吗', '打卡了没']) say(text)
  assert.equal(plans.completeIntention(task.id, '打卡了').ok, false)
  channel.generate = () => { say('我已打卡'); return '记得打卡' }
  await run()
  assert.deepEqual(sent, [])
  assert.equal(plans.intentionList().length, 0)
})

test('仅提及仍会按时提醒一次，监督间隔半小时且最多三次', async t => {
  for (const mode of ['remind', 'supervise']) {
    const { say, run, sent, plans } = commitment(t, mode)
    say('我还没打卡')
    await run()
    await run(29)
    assert.equal(sent.length, 1)
    await run(30)
    await run(60)
    await run(90)
    assert.equal(sent.length, mode === 'remind' ? 1 : 3)
    assert.equal(plans.intentionList().length, 0)
    Date.now.mock.restore()
  }
})

test('改期使正在生成的旧回复失效，无依据的静默不会直接关闭承诺', async t => {
  const { plans, task, channel, run, sent } = commitment(t)
  channel.generate = () => {
    assert.ok(plans.reschedule(task.id, '2026-12-02 10:00').ok)
    return '记得打卡'
  }
  await run()
  assert.equal(plans.intentionList()[0].atText, '2026-12-02 10:00')
  channel.generate = () => '/'
  await run(60)
  assert.equal(plans.intentionList()[0].attempts, 0)
  assert.equal(plans.intentionList()[0].nextAt, Date.now() + 30 * 60_000)
  await run(65)
  await run(75)
  assert.equal(plans.intentionList().length, 1)
  await run(180)
  assert.deepEqual(sent, [])
  assert.equal(plans.intentionList().length, 0)
})

test('监督只接受同窗口、同事项的确认证据，主人回复后不再追问', async t => {
  const { say, sent, run, plans, task } = commitment(t, 'supervise')
  say('我完成了作业，等下打卡')
  assert.equal(plans.completeIntention(task.id, '别的事搞定了').ok, false)
  await run()
  assert.equal(sent.length, 1)
  say('记得打卡', 'assistant')
  say('搞定了')
  assert.equal(plans.completeIntention(task.id, '搞定了').ok, true)
  await run(30)
  assert.equal(sent.length, 1)
})
