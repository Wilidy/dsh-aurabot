import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addPendingPurpose, buildPurposePrompt, collectMaterials, createPurposeState, formGoalHypotheses, goalToCandidate, minePurposeSeeds, normalizePurposeState } from '../../../packages/modules/purpose/impl/engine/index.ts'
import { followUpStatus, pendingSocialText } from '../../../packages/modules/purpose/impl/module/follow-up.ts'
import { openOwnerChannel } from '../../../packages/modules/purpose/owners.ts'
import { createBroker } from '../../../packages/modules/purpose/impl/module/broker.ts'
import { createReminders } from '../../../packages/modules/purpose/impl/module/reminders.ts'
import { normalize } from '../../../src/core/config/index.ts'

export function registerTimingTests({ privateLine, now, morning }) {
  test('普通告别只留下原话，旧版已经存下的告别目标也不再选中', () => {
    for (const text of ['我要去上课啦', '我先去开会了！', '要去上班了']) {
      const materials = [privateLine(text)]
      assert.deepEqual(minePurposeSeeds({ materials, now }), [])
      const oldGoal = {
        owner: 'owner',
        domain: 'care',
        intent: '想知道后来怎么样',
        evidence: [{ id: 'original', text, at: morning }],
        lastSeenAt: now,
      }
      assert.deepEqual(formGoalHypotheses({ materials, now, goals: [oldGoal] }).goals, [])
    }
  })

  test('有具体担忧的去向仍可跟进，重新扫描和读盘都保留原话时间', () => {
    const text = '我要去上课啦，今天第一次做课程演讲，有点紧张'
    const materials = [privateLine(text)]
    const repeated = collectMaterials({
      now,
      ownerKey: 'private:owner',
      conversations: [
        {
          key: 'private:owner',
          type: 'private',
          recentMessages: [morning - 60_000, morning].map((time) => ({ text, time, isOwner: true })),
        },
      ],
    })
    assert.equal(repeated.items[0].at, morning)
    const first = formGoalHypotheses({ materials, now })
    const saved = JSON.parse(JSON.stringify(first))
    const second = formGoalHypotheses({ ...saved, materials, now: now + 3600_000 })
    const goal = second.goals.find((row) => row.owner === 'owner')
    assert.equal(goal.lastSeenAt, morning)
    const selected = goalToCandidate({ ...goal, lastSeenAt: now })
    assert.equal(selected.evidence, text)
    assert.equal(selected.at, morning)
    const prompt = buildPurposePrompt({ selected, now })
    assert.ok(prompt.includes('6 小时前的依据：' + text))
    assert.ok(prompt.includes('已经说过结果'))
    const state = createPurposeState(now)
    addPendingPurpose(state, {
      text: '想听听第一次演讲的感受',
      at: selected.at,
      evidence: selected.evidence,
      now,
    })
    const pending = normalizePurposeState(JSON.parse(JSON.stringify(state)), now).pending[0]
    assert.equal(pending.evidence, text)
    assert.equal(pending.at, morning)
    const due = collectMaterials({
      now,
      followUpRecords: [
        {
          id: 'fact',
          saidAt: morning,
          text,
          followUp: { at: now - 1000, tries: 0, question: '演讲感觉如何？' },
        },
      ],
    }).items[0]
    assert.equal(due.at, morning)
  })

  test('到点复看时读入后文；已结束可以沉默，新消息能拦住在途草稿，明确预约照常送达', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'purpose-follow-up-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const target = { platform: 'test', botId: 'school-bot', type: 'private', id: 'parent' }
    const cfg = normalize({
      enabled: true,
      owners: [{ ...target, userId: target.id }],
      ext: { purpose: { enabled: true } },
      speakUp: { enabled: true, reminderEnabled: true },
    })
    const rows = [],
      sent = [],
      calls = []
    const say = (text, at) => rows.push({ role: 'user', speaker: '主人', text, at })
    const timeline = {
      enabled: () => true,
      read: () => ({ messages: rows.slice(), revision: rows.length, busy: false }),
      record: (_target, _self, _persona, line) => rows.push(line),
    }
    const bot = {
      platform: target.platform,
      id: target.botId,
      selfId: 'school',
      status: 'online',
      sendPrivateMessage: async (_id, el) => {
        sent.push(el.attrs.content)
        return { id: String(sent.length) }
      },
    }
    let answer = '[沉默]',
      during
    const ctx = {
      root: { config: cfg },
      chat: { muted: () => false },
      bots: { list: () => [bot], get: () => bot },
      get: (key) => (key === 'room-timeline' ? timeline : undefined),
      require: () => timeline,
      llm: {
        generate: async (request) => {
          calls.push(JSON.parse(request.text))
          during?.()
          return answer
        },
      },
    }
    const channel = openOwnerChannel(ctx, target, bot, () => true)
    assert.equal(channel.available(), true)
    const setup = () =>
      createReminders({
        noteSocialDelivery() {},
        getConfig: () => cfg,
        channel,
        hub: {},
        clean: (text) => (text === '[沉默]' ? '' : text),
        log: { info() {}, warn() {} },
        purposeDir: (file) => join(dir, file),
      })
    t.mock.method(Date, 'now', () => morning)
    let reminders = setup()
    say('我今天第一次讲公开课，有点紧张', morning)
    const plan = (time, note) =>
      assert.equal(reminders.addIntention('2026-12-02 ' + time, note, 'follow-up').ok, true)
    plan('15:59', '公开课的感受')
    plan('16:00', '晚上的排练')
    plan('16:01', '备课近况')
    assert.equal(reminders.addReminder('2026-12-02 16:02', '带上教案').ok, true)
    reminders = setup()
    say('下课了，公开课很顺利！今天先不说这个了。', now - 3600_000)
    Date.now.mock.mockImplementation(() => now)
    await reminders.tickReminders(now)
    assert.deepEqual(sent, [])
    assert.equal(calls.length, 1)
    assert.match(calls[0].instruction, /已有结果/)
    assert.deepEqual(
      calls[0].history.map((row) => [row.text, Date.parse(row.time)]),
      [
        ['我今天第一次讲公开课，有点紧张', morning],
        ['下课了，公开课很顺利！今天先不说这个了。', now - 3600_000],
      ],
    )
    assert.equal(reminders.reminderList().length, 1)
    assert.equal(reminders.intentionList().length, 1)
    Date.now.mock.mockImplementation(() => now + 60_000)
    during = () => say('教案也准备好了', Date.now())
    answer = '<message>备课感觉怎么样？</message>'
    await reminders.tickReminders(Date.now())
    assert.deepEqual(sent, [])
    assert.equal(calls.length, 2)
    during = undefined
    answer = '<message>出门前别忘了教案。</message>'
    Date.now.mock.mockImplementation(() => now + 120_000)
    await reminders.tickReminders(Date.now())
    assert.deepEqual(sent, ['出门前别忘了教案。'])
    assert.match(calls[2].instruction, /精确预约.*带上教案/s)
  })

  test('课上发生的事已有结论且明确结束话题，只拦截相关自主跟进', () => {
    const lines = [
      { role: 'user', at: morning, text: '第一次试讲，有点紧张。' },
      { role: 'user', at: now - 1, text: '试讲很顺利，老师夸了我的例子。今天先不说这个了。' },
    ]
    assert.equal(followUpStatus(lines, '想知道试讲的感受', morning, now), 'declined')
    assert.equal(followUpStatus(lines, '明天排练要带什么乐器', morning, now), undefined)
    assert.equal(followUpStatus(lines, '想知道试讲的感受', morning, now + 86400_000), undefined)
    lines.push({ role: 'user', at: now, text: '我又想起试讲时的一件事，我们聊聊吧' })
    assert.equal(followUpStatus(lines, '想知道试讲的感受', morning, now), undefined)
  })

  test('同一件事已有明确结果就收尾，不把假设、否定或未解的担忧当作结果', () => {
    const topic = '第一次试讲，有点紧张。'
    const status = (text) => followUpStatus([{ role: 'user', at: now, text }], topic, morning, now)
    assert.equal(status('试讲很顺利，老师夸了我的例子。'), 'answered')
    for (const text of ['如果试讲很顺利就好了。', '试讲不太顺利，我还在担心。', '排练很顺利。']) {
      assert.equal(status(text), undefined)
    }
  })

  test('自然追问后到点仍由模型决策，预约提醒独立存在', async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'purpose-separate-'))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    t.mock.method(Date, 'now', () => morning)
    const cfg = { enabled: true, speakUp: { reminderEnabled: true, reminderLimit: 1 } }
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
        generate: prompt => prompt.includes('精确预约') ? '记得取反馈' : '/',
        send: async (text) => {
          sent.push(text)
          return true
        },
      },
    })
    const first = plans.addIntention('2026-12-02 16:00', '面试结果', 'follow-up')
    assert.equal(plans.addIntention('2026-12-02 16:00', '面试结果', 'follow-up').id, first.id)
    const reminder = plans.addReminder('2026-12-02 16:00', '取面试反馈')
    assert.ok(reminder.ok)
    assert.equal(plans.addReminder('2026-12-02 16:00', '取面试反馈').id, reminder.id)
    lines.push({ role: 'assistant', at: morning + 60_000, text: '面试结果怎么样？' })
    Date.now.mock.mockImplementation(() => now)
    await Promise.all([plans.tickReminders(), plans.tickReminders()])
    await plans.tickReminders()
    assert.deepEqual(sent, ['记得取反馈'])
    assert.deepEqual(plans.intentionList(), [])
    assert.deepEqual(plans.reminderList(), [])
  })

  test('两个并发来源读到同一会话时只投递仍有效的草稿', async () => {
    const target = { platform: 'test', botId: 'one', type: 'private', id: 'host' }
    const cfg = normalize({ enabled: true, owners: [{ ...target, userId: target.id }] })
    const rows = [],
      sent = []
    const timeline = {
      enabled: () => true,
      read: () => ({ messages: [...rows], revision: rows.length, busy: false }),
      record: (_target, _self, _persona, row) => rows.push(row),
    }
    const bot = {
      platform: target.platform,
      id: target.botId,
      selfId: 'logged-in',
      status: 'online',
      async sendPrivateMessage(_id, el) {
        await Promise.resolve()
        sent.push(el.attrs.content)
        return { id: String(sent.length) }
      },
    }
    const channel = openOwnerChannel(
      {
        root: { config: cfg },
        chat: { muted: () => false },
        bots: { list: () => [bot], get: () => bot },
        llm: { generate: async () => '<message>早呀</message>' },
        get: (name) => (name === 'room-timeline' ? timeline : undefined),
        require: () => timeline,
      },
      target,
      bot,
      () => true,
    )
    const one = {},
      two = {}
    await Promise.all([
      channel.generate('来自自主念头', one),
      channel.generate('来自定时主动私聊', two),
    ])
    assert.deepEqual(
      await Promise.all([
        channel.send('<message>早呀</message>', 'intention', one),
        channel.send('<message>早呀</message>', 'purpose', two),
      ]),
      [true, false],
    )
    assert.deepEqual(sent, ['早呀'])
    const later = {}
    await channel.generate('另一件事', later)
    assert.equal(
      await channel.send(
        '<message>早安！</message><message>昨晚饭局怎么样？</message>',
        'purpose',
        later,
      ),
      true,
    )
    assert.deepEqual(sent, ['早呀', '早安！', '昨晚饭局怎么样？'])
  })

  test('不同事项共用“结果怎么样”时，不能替另一个念头结案', () => {
    const lines = [{ role: 'assistant', at: now, text: '笔试结果怎么样？' }]
    assert.equal(followUpStatus(lines, '面试结果怎么样？', morning, now), undefined)
    assert.equal(followUpStatus(lines, '笔试结果怎么样？', morning, now), 'asked')
  })

  test('删掉草稿中已经完成的早安时保留饭局跟进、气泡及普通句子', () => {
    const history = [{ role: 'user', text: '早啊', at: morning }]
    const content = (text) => pendingSocialText(history, text, morning, now)
    assert.equal(
      content('<message>早呀，昨晚饭局怎么样？</message>'),
      '<message>昨晚饭局怎么样？</message>',
    )
    assert.equal(
      content('<message>早安。</message><message><b>今晚</b>几点到？</message>'),
      '<message><b>今晚</b>几点到？</message>',
    )
    assert.equal(content('早上好！'), '')
    assert.equal(content('早上好像会下雨'), '早上好像会下雨')
    assert.equal(content('早知道就约午饭了'), '早知道就约午饭了')
    assert.equal(content('他昨天发了一句“早呀”'), '他昨天发了一句“早呀”')
  })

  test('预约和自主念头保留模型决定的开场问候，插件代发仍去重', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'purpose-mixed-greeting-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    t.mock.method(Date, 'now', () => morning)
    const cfg = normalize({
      enabled: true,
      owners: [{ platform: 'sandbox', userId: 'owner' }],
      speakUp: { enabled: true, reminderEnabled: true },
    })
    const text = '早呀，昨晚饭局怎么样？'
    const calls = []
    const channel = {
      target: { platform: 'sandbox', type: 'private', botId: 'bot', id: 'owner' },
      recent: () => [{ role: 'user', at: morning, text: '早安' }],
      available: () => true,
      busy: () => false,
      facts: async () => [],
      review: async () => '原样',
      generate: async () => text,
      send: async (value, cause) => {
        calls.push([value, cause])
        return true
      },
    }
    const deps = {
      getConfig: () => cfg,
      channel,
      hub: {},
      log: { info() {}, warn() {} },
      moodOf: () => null,
      memoryOf: () => null,
    }
    const plans = createReminders({
      noteSocialDelivery() {},
      ...deps,
      clean: (value) => value,
      purposeDir: (file) => join(dir, file),
    })
    assert.ok(plans.addIntention('2026-12-02 16:00', '昨晚饭局', 'follow-up').ok)
    assert.ok(plans.addReminder('2026-12-02 16:00', text).ok)
    Date.now.mock.mockImplementation(() => now)
    await plans.tickReminders()
    await plans.tickReminders()
    assert.deepEqual(calls, [
      [text, 'reminder'],
      [text, 'intention'],
    ])
    assert.deepEqual(plans.intentionList(), [])
    const { brokerReview } = createBroker(deps)
    assert.deepEqual(
      await brokerReview({ to: 'private:owner#sandbox/bot', text, moduleId: 'care' }),
      {
        ok: true,
        send: true,
        reviewed: true,
        text: '昨晚饭局怎么样？',
      },
    )
  })
}
