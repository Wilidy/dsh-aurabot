import { createPluginScope } from '../../../src/core/module/context/scope.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { careSuggestion } from '../../../packages/modules/autotelic/impl/plan/upcoming.ts'
import { apply } from '../../../packages/modules/purpose/index.ts'
import { openOwnerChannel } from '../../../packages/modules/purpose/owners.ts'
import { normalize } from '../../../src/core/config/index.ts'
import { personaNow } from '../../../src/persona/personas.ts'
import { isOwnerOf } from '../../../src/core/config/owners.ts'
import { hostCtx } from '../../helpers/chat-facade.js'

test('主人私聊按平台、机器人登录身份及人格投递，失效的生成与工具不能沿用', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-purpose-platform-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const disposers = []
  const lifetime = new AbortController()
  t.after(() => {
    lifetime.abort()
    for (const fn of disposers.reverse()) fn()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  })
  const bob = { platform: 'telegram', botId: 'work', type: 'private', id: '1234' }
  const alice = { ...bob, platform: 'qq', botId: 'other' }
  const targets = [bob, alice]
  const cfg = normalize({
    enabled: true,
    owners: targets.map((t) => ({ ...t, userId: t.id })),
    speakUp: { reminderEnabled: true },
    ext: { purpose: { enabled: true, minMaterials: 0 } },
  })
  const bots = targets.map((t) => ({
    platform: t.platform,
    id: t.botId,
    selfId: t.botId + '-login',
    status: 'online',
  }))
  const services = new Map(),
    sent = [],
    prompts = []
  const sendPrivateMessage = async function (id, el) {
    sent.push({
      target: { platform: this.platform, botId: this.id, type: 'private', id },
      text: el.attrs.content,
    })
    return { id: 'sent' }
  }
  for (const bot of bots) bot.sendPrivateMessage = sendPrivateMessage
  let tools,
    during,
    answer = '<message>排练顺利吗？</message><message>明天见<br/>晚安</message>\n【目的】私人备忘'
  const wakes = new Map()
  const reminderFns = []
  const privatePrompt = (where) =>
    reminderFns
      .map((fn) => fn(where))
      .filter(Boolean)
      .join('\n')
  const initialPersona = cfg.persona.current
  const card = { id: '', name: '小羽', body: '你喜欢听音乐。' }
  const ctx = {
    scope: createPluginScope(lifetime.signal),
    config: { enabled: true, history: 15 },
    root: { config: cfg, read: () => cfg, update() {} },
    ...hostCtx({ personas: { current: () => card.body }, hub: {} }),
    bots: { list: () => bots, get: (id, p) => bots.find((b) => b.id === id && b.platform === p) },
    services: {
      get: () => ({
        level: ({ id, platform, botId }) => (isOwnerOf(cfg, id, platform, botId) ? 4 : 1),
      }),
    },
    dataDir: (file) => join(dir, file),
    get: (name) => services.get(name),
    require: (name) => services.get(name),
    provide: (k, v) => services.set(k, v),
    logger: { info() {}, warn() {}, debug() {} },
    on(event, fn) {
      if (event === 'dispose') disposers.push(fn)
    },
    prompt: {
      turn: (_, fn) => reminderFns.push(fn),
      context: (_, fn) => reminderFns.push(fn),
    },
    scheduler: {
      every() {},
      at(name, at, run) {
        wakes.set(at, run)
        return () => wakes.delete(at)
      },
    },
    tool: (factory) => {
      tools = factory
    },
    server: { get() {}, post() {} },
    llm: {
      generate: async (prompt) => {
        prompts.push(prompt)
        await during?.()
        return answer
      },
    },
  }
  services.set('persona', { current: () => card })
  services.set('conversation-style', { prompt: (target) => '表达设置 ' + target.botId })
  const rows = new Map()
  const roomOf = (target, self, persona) =>
    JSON.stringify([target.platform, target.botId, target.type, target.id, self, persona])
  services.set('room-timeline', {
    enabled: () => true,
    read: (target, self, persona) => {
      const room = roomOf(target, self, persona)
      return {
        room,
        busy: false,
        revision: (rows.get(room) || []).length,
        messages: rows.get(room) || [],
      }
    },
    record: (target, self, persona, line) => {
      const room = roomOf(target, self, persona)
      rows.set(room, [...(rows.get(room) || []), line])
    },
  })
  const timeline = services.get('room-timeline')
  const say = (target, text) =>
    timeline.record(target, ctx.bots.get(target.botId, target.platform).selfId, card.id, {
      role: 'user',
      speaker: '主人',
      text,
      at: Date.now(),
    })
  say(bob, '明天要第一次上台演出，有点紧张。')
  say(alice, '保密的另一场音乐会')
  const purpose = apply(ctx)
  const accountKey = (target, selfId) => JSON.stringify([target.platform, target.botId, selfId])
  const bobKey = accountKey(bob, bots[0].selfId)
  cfg.inboundAccess = {
    ...cfg.inboundAccess,
    privateUsers: [{ platform: bob.platform, botId: bob.botId, id: 'friend-1' }],
  }
  cfg.speakUp.accounts = {
    [bobKey]: { idleMinutes: 10, allow: ['friend-1', 'not-allowed'] },
    [accountKey(alice, bots[1].selfId)]: { idleMinutes: 180, reminderEnabled: false },
  }
  assert.equal(purpose.settings(alice).idleMinutes, 180)
  assert.equal(purpose.settings(bob).idleMinutes, 10)
  assert.equal(purpose.settings(bob).reminderEnabled, true)
  assert.deepEqual(purpose.settings(bob).allow, ['friend-1'])
  assert.deepEqual(tools({ target: alice, chat: { kind: 'private', userId: alice.id } }), [])
  assert.ok(purpose.select({ ...bob, id: 'friend-1' }))
  assert.equal(purpose.select({ ...alice, id: 'friend-1' }), undefined)
  assert.equal(purpose.select({ ...bob, id: 'not-allowed' }), undefined)
  cfg.inboundAccess.privateUsers = []
  assert.equal(purpose.select({ ...bob, id: 'friend-1' }), undefined)
  assert.equal((await purpose.fire()).outcome, 'select-owner')
  assert.deepEqual(purpose.targets(), targets)
  assert.equal((await purpose.fire('手动', bob)).outcome, 'sent')
  assert.deepEqual(prompts.at(-1).usageContext.target, bob)
  assert.equal(prompts.at(-1).usageContext.task, '生成私聊')
  assert.match(prompts.at(-1).system, /你喜欢听音乐/)
  assert.doesNotMatch(prompts.at(-1).system, /表达设置 work/)
  assert.deepEqual(sent, [
    { target: bob, text: '排练顺利吗？' },
    { target: bob, text: '明天见\n晚安' },
  ])
  assert.match(prompts[0].text, /第一次上台/)
  assert.doesNotMatch(prompts[0].text, /保密的另一场音乐会/)
  assert.deepEqual(
    timeline
      .read(bob, bots[0].selfId, card.id)
      .messages.slice(-2)
      .map((row) => row.text),
    sent.map((row) => row.text),
  )

  const alsoWork = { ...bob, botId: 'work-2' }
  bots.push({
    platform: bob.platform,
    id: alsoWork.botId,
    selfId: 'second-login',
    status: 'online',
    sendPrivateMessage,
  })
  delete cfg.owners.find((owner) => owner.platform === bob.platform).botId
  assert.deepEqual(purpose.targets(), [bob, alice, alsoWork])
  assert.equal((await purpose.fire()).outcome, 'select-owner')
  assert.equal((await purpose.fire('手动', alsoWork)).outcome, 'sent')
  assert.deepEqual(
    sent.splice(2).map((row) => row.target),
    [alsoWork, alsoWork],
  )

  cfg.debug = true
  assert.equal((await purpose.fire('手动', bob)).outcome, 'sent')
  cfg.debug = false

  const where = { target: bob, chat: { kind: 'private', userId: bob.id } }
  const list = tools(where).find((t) => t.name === 'aura-tool-purpose_plan')
  assert.deepEqual(await list.execute({ action: 'list' }), [])
  assert.deepEqual(tools({ ...where, target: { ...bob, id: 'another' } }), [])
  assert.deepEqual(tools({ ...where, target: { ...bob, type: 'group' } }), [])

  const tomorrow = new Date(Date.now() + 86400000)
  const at =
    tomorrow.getFullYear() +
    '-' +
    String(tomorrow.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(tomorrow.getDate()).padStart(2, '0') +
    ' 12:00'
  cfg.persona.dataOwner = initialPersona
  cfg.persona.current = 'xiaohui'
  const secondCard = { id: 'xiaohui', name: '小绘精灵', body: '你是小绘精灵。' }
  services.set('persona', {
    current: () => (personaNow(cfg) === secondCard.id ? secondCard : card),
  })
  timeline.record(bob, bots[0].selfId, secondCard.id, {
    role: 'user',
    speaker: '主人',
    text: '今天是合奏彩排。',
    at: Date.now(),
  })
  const engine = purpose.select(bob)
  const reminder = engine.addReminder(at, '排练')
  assert.equal(reminder.ok, true)
  assert.equal(purpose.state(bob).reminders[0].id, reminder.id)
  assert.equal(purpose.closeReminder(reminder.id, alice).ok, false)
  cfg.persona.current = initialPersona
  assert.deepEqual(purpose.state(bob).reminders, [])
  cfg.persona.current = 'xiaohui'
  assert.equal(purpose.closeReminder(reminder.id, bob).ok, true)
  const due = purpose
    .select(bob)
    .addReminder(at.replace('12:00', '14:50'), '下午 3 点面试，还有 10 分钟', '明天下午有面试')
  services.set('upcoming-care', { suggest: careSuggestion })
  assert.equal(due.ok, true)
  const actualNow = Date.now
  const beforeDelivery = sent.length
  try {
    const dueAt = purpose.state(bob).reminders[0].at
    const evening = new Date(dueAt)
    evening.setDate(evening.getDate() - 1)
    evening.setHours(20, 0, 0, 0)
    Date.now = () => evening.getTime()
    answer = '[沉默]'
    assert.equal((await purpose.fire('手动', bob)).outcome, 'silent')
    assert.match(prompts.at(-1).text, /明天下午有面试/)
    assert.equal(purpose.state(bob).reminders[0].careReviewed, true)
    assert.equal(sent.length, beforeDelivery)
    assert.deepEqual(purpose.state(alice).reminders, [])
    const callsBeforeAlarm = prompts.length
    answer = '<message>面试还有十分钟，加油！</message>'
    Date.now = () => dueAt + 1
    const record = timeline.record
    timeline.record = () => {
      throw new Error('模拟平台确认后聊天记录写入失败')
    }
    try {
      assert.equal(await purpose.select(bob).tick(), true)
    } finally {
      timeline.record = record
    }
    assert.deepEqual(purpose.state(bob).reminders, [])
    const deliveries = sent.splice(beforeDelivery)
    assert.equal(prompts.length, callsBeforeAlarm + 1)
    assert.match(prompts.at(-1).text, /精确预约.*下午 3 点面试/)
    assert.deepEqual(
      deliveries.map((row) => row.text),
      ['面试还有十分钟，加油！'],
    )
    for (const item of deliveries) assert.deepEqual(item.target, bob)

    Date.now = () => evening.getTime()
    const second = engine.addReminder(
      at.replace('12:00', '14:50'),
      '资格复试',
      '第一次参加资格复试',
    )
    assert.equal(second.ok, true)
    answer = '<message>明天复试加油，今晚早点休息。</message>'
    assert.equal((await purpose.fire('手动', bob)).outcome, 'sent')
    assert.match(prompts.at(-1).text, /第一次参加资格复试/)
    assert.deepEqual(sent.splice(beforeDelivery), [
      { target: bob, text: '明天复试加油，今晚早点休息。' },
    ])
    assert.equal(purpose.state(bob).reminders[0].id, second.id)
    const appointments = tools(where)
    const plan = appointments.find((tool) => tool.name === 'aura-tool-purpose_plan')
    const grocery = await plan.execute({ action: 'create', mode: 'alarm', at: at.replace('12:00', '14:50'), note: '买水果' })
    assert.equal(grocery.ok, true)
    const morning = new Date(dueAt)
    morning.setHours(9, 0, 0, 0)
    Date.now = () => morning.getTime()
    say(bob, '我太紧张了')
    assert.match(privatePrompt(where), /不确定要不要取消约定提醒时.*问是否保留/)
    assert.match(privatePrompt(where), /资格复试/)
    say(bob, '今天不要跟我讨论工作了')
    assert.match(privatePrompt(where), /purpose_plan.*明确取消用 cancel/)
    assert.equal((await plan.execute({ action: 'cancel', id: second.id })).ok, true)
    assert.doesNotMatch(privatePrompt(where), /资格复试/)
    assert.match(privatePrompt(where), /买水果/)
    const promised = await plan.execute({ action: 'create', mode: 'remind', at, note: '打卡' })
    assert.ok(promised.ok)
    assert.match(privatePrompt(where), /打卡/)
    assert.equal(wakes.size, 1)
    const stale = [...wakes.values()][0]
    const later = at.replace('12:00', '13:00')
    assert.ok((await plan.execute({ action: 'reschedule', id: promised.id, at: later })).ok)
    assert.equal(wakes.size, 1)
    assert.equal(wakes.has(new Date(later.replace(' ', 'T')).getTime()), true)
    await stale()
    assert.equal((await plan.execute({ action: 'complete', id: promised.id })).ok, false)
    assert.ok((await plan.execute({ action: 'cancel', id: promised.id })).ok)
    assert.equal(wakes.size, 0)
    Date.now = () => dueAt
    answer = '<message>回来的时候买点水果吧。</message>'
    const transport = bots[0].sendPrivateMessage
    let lateCancellation
    bots[0].sendPrivateMessage = async function (...args) {
      lateCancellation = await plan.execute({ action: 'cancel', id: grocery.id })
      return transport.apply(this, args)
    }
    try {
      assert.equal(await purpose.select(bob).tick(), true)
    } finally {
      bots[0].sendPrivateMessage = transport
    }
    assert.equal(lateCancellation.ok, false)
    assert.deepEqual(sent.splice(beforeDelivery), [{ target: bob, text: '回来的时候买点水果吧。' }])
  } finally {
    Date.now = actualNow
  }

  const review = () =>
    purpose.brokerReview({ to: 'private:1234#telegram/work', text: '原消息', moduleId: 'news' })
  answer = '原样'
  assert.deepEqual(await review(), {
    ok: true,
    send: true,
    text: '原消息',
    reviewed: true,
  })
  assert.match(prompts.at(-1).system, /小绘精灵/)
  assert.match(prompts.at(-1).text, /合奏彩排/)
  assert.doesNotMatch(prompts.at(-1).text, /第一次上台|保密的另一场音乐会/)
  during = () => {
    cfg.persona.current = initialPersona
  }
  assert.equal((await review()).send, false)
  during = undefined
  answer = '[沉默]'
  assert.equal((await purpose.fire('手动', bob)).outcome, 'silent')
  answer = '过期的草稿'
  const generateDraft = async () => {
    const channel = openOwnerChannel(ctx, bob, bots[0], () => true)
    const raw = await channel.generate('准备发言')
    return channel.send(raw)
  }
  const isolated = openOwnerChannel(ctx, bob, bots[0], () => true)
  const older = {},
    newer = {}
  during = undefined
  await isolated.generate('旧计划', older)
  say(bob, '刚聊过了')
  await isolated.generate('新计划', newer)
  assert.equal(await isolated.send('旧问候', 'purpose', older), false)
  during = () => say(alice, '另一个账号的消息')
  const independent = await isolated.generate('本会话仍有效', newer)
  assert.equal(independent, answer)
  during = () => say(bob, '已经演完啦。')
  assert.equal(await generateDraft(), false)
  during = () => {
    cfg.persona.current = 'other-card'
  }
  assert.equal(await generateDraft(), false)
  cfg.persona.current = initialPersona
  const aliceEngine = purpose.select(alice)
  during = () => {
    bots[0].selfId = 'new-login'
  }
  assert.equal(await generateDraft(), false)
  assert.deepEqual(timeline.read(bob, 'new-login', card.id).messages, [])
  assert.equal((await list.execute({ action: 'list' })).ok, false)
  assert.equal(purpose.select(alice), aliceEngine)
  during = () => {
    cfg.owners = cfg.owners.filter((owner) => owner.platform !== 'telegram')
  }
  say(bob, '换号后的单独会话。')
  assert.equal(await generateDraft(), false)
  assert.equal(sent.length, 4)
})

test('提前关心只考虑本地时间前一晚，同一个预约只评估一次', () => {
  const at = new Date(2026, 11, 2, 14, 50).getTime()
  const appointment = { id: 'interview', at, careTopic: '明天下午面试', careReviewed: false }
  const evening = new Date(2026, 11, 1, 20).getTime()
  assert.equal(careSuggestion([appointment], evening)?.id, appointment.id)
  assert.equal(careSuggestion([appointment], evening - 4 * 3600_000), undefined)
  assert.equal(careSuggestion([appointment], at), undefined)
  assert.equal(careSuggestion([{ ...appointment, careReviewed: true }], evening), undefined)
  assert.equal(careSuggestion([{ ...appointment, careTopic: '' }], evening), undefined)
})
