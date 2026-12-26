import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { normalize } from '../../src/core/config/index.ts'
import {
  currentTimeLine,
  currentTimeStamp,
  TIME_CONTEXT_GUIDE,
} from '../../src/chat/reply/context/time-context.ts'

const timeInTurn = (turn, at = new Date()) => {
  assert.ok(turn.userText.startsWith('【本轮附注'), '时间在本轮附注里')
  if (at) assert.ok(turn.userText.includes(currentTimeStamp(at)), '附注带当前时间')
  else assert.match(turn.userText, /^【本轮附注[^\n]*\n\n【当前本机时间】\d{4}-\d\d-\d\d /)
  assert.ok(turn.ctxText.includes(TIME_CONTEXT_GUIDE), '上下文留固定的时间说明')
  assert.doesNotMatch(turn.ctxText, /【当前本机时间】20\d\d-/, '上下文里没有具体时刻')
  assert.doesNotMatch(turn.inputText, /当前本机时间/, '对方原话不被时间污染')
}

const root = mkdtempSync(join(tmpdir(), 'aurabot-time-poke-'))
process.env.AURABOT_WORKSPACE = join(root, 'workspace')
const { createHub, sessionOf } = await import('../helpers/hub.js')
const OWNER = '10000001',
  BOT = '20000002',
  GROUP = '30000003'
const CHAT = `private:${OWNER}#qq/adapter-onebot`
const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise(setImmediate)
}
const until = async (predicate) => {
  for (let i = 0; i < 100 && !predicate(); i++) await new Promise(setImmediate)
  assert.ok(predicate(), '等待预期的消息或轮次')
}
let seq = 123
const event = (kind, text, extra = []) => ({
  post_type: 'message',
  message_type: kind,
  sub_type: kind === 'group' ? 'normal' : 'friend',
  self_id: Number(BOT),
  user_id: Number(OWNER),
  message_id: ++seq,
  ...(kind === 'group' ? { group_id: Number(GROUP) } : {}),
  sender: { user_id: Number(OWNER), nickname: '主人' },
  message: [{ type: 'text', data: { text } }, ...extra],
})
const poke = (kind) => ({
  post_type: 'notice',
  notice_type: 'notify',
  sub_type: 'poke',
  self_id: Number(BOT),
  user_id: Number(OWNER),
  sender_id: Number(OWNER),
  target_id: Number(BOT),
  ...(kind === 'group' ? { group_id: Number(GROUP) } : {}),
})
const at = { type: 'at', data: { qq: BOT } }
function setup(
  t,
  { brain = async () => '<message>收到啦</message>', hooks, patch = {}, call, seedLog } = {},
) {
  const previous = process.env.AURABOT_DATA_DIR
  const dataDir = mkdtempSync(join(root, 'data-'))
  process.env.AURABOT_DATA_DIR = dataDir
  if (seedLog) {
    mkdirSync(join(dataDir, 'chatlog'), { recursive: true })
    writeFileSync(
      join(dataDir, 'chatlog', seedLog.day + '.jsonl'),
      seedLog.rows.map((r) => JSON.stringify(r)).join('\n') + '\n',
    )
  }
  const cfg = normalize({
    enabled: true,
    setupDone: true,
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    chat: { triggers: { poke: true } },
    inboundAccess: {
      groups: [{ platform: 'qq', id: GROUP }],
      privateUsers: [{ platform: 'qq', id: OWNER }],
    },
    group: { interjectChance: 0, quietHours: [0, 0] },
    voice: { enabled: false },
    stickers: { enabled: false, collect: false, reactChance: 0 },
    model: { vision: 'on' },
    ...patch,
  })
  const fake = createFakeDsh({ brain })
  const calls = []
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    services: (name) => name === 'session-authority'
      ? { read: (_, event) => String(event.userId) === OWNER ? 5 : 1 }
      : null,
    hooks,
    log: Object.fromEntries(
      ['info', 'warn', 'error', 'debug'].map((k) => [
        k,
        (...args) => fake.logs.push(args.join(' ')),
      ]),
    ),
    onebot: {
      connected: true,
      async call(action, params) {
        calls.push({ action, params })
        if (call) return call(action, params)
        return { message_id: calls.length, nickname: '主人', group_name: '测试群' }
      },
    },
  })
  const off = fake.ctx.on('session/event', hub.onSessionEvent)
  t.after(() => {
    hub.dispose()
    off()
    fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const sent = () =>
    calls.filter((c) => c.action === 'send_private_msg' || c.action === 'send_group_msg')
  return { hub, fake, cfg, calls, sent }
}

test('本机时间包含日期、星期、时分和时段，跨日重新生成', () => {
  assert.match(currentTimeLine(new Date(2026, 10, 4, 14, 5)), /2026-11-04 星期三 下午 14:05/)
  for (const [h, period] of [
    [0, '凌晨'],
    [8, '上午'],
    [12, '中午'],
    [15, '下午'],
    [21, '晚上'],
  ]) {
    assert.ok(
      currentTimeLine(new Date(2026, 10, 4, h, 7)).includes(
        `${period} ${String(h).padStart(2, '0')}:07`,
      ),
    )
  }
  assert.match(currentTimeLine(new Date(2026, 10, 5, 0, 1)), /2026-11-05 星期四 凌晨 00:01/)
})

for (const kind of ['private', 'group'])
  test(`${kind} 普通聊天和看图每轮时间由系统提醒提供，不污染用户消息`, async (t) => {
    const now = new Date(2026, 10, 4, 14, 5).getTime()
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
    const s = setup(t)
    await s.hub.onMessage(event(kind, '先聊一句', kind === 'group' ? [at] : []))
    t.mock.timers.tick(15001)
    await until(() => s.fake.turns.length === 1 && s.sent().length === 1)
    await settle()
    timeInTurn(s.fake.turns[0])
    const image = {
      type: 'image',
      data: {
        file:
          'base64://' +
          Buffer.from('89504e470d0a1a0a00000000000000000000000100000001', 'hex').toString('base64'),
      },
    }
    t.mock.timers.setTime(now + 5 * 3600_000)
    await s.hub.onMessage(event(kind, '这张睡觉图好可爱', kind === 'group' ? [at, image] : [image]))
    t.mock.timers.tick(15001)
    await until(() => s.fake.turns.length === 2)
    timeInTurn(s.fake.turns[1])
    assert.match(s.fake.turns[1].userText, /晚上 19:05/)
    assert.equal(s.fake.turns[1].images, 1)
    assert.equal(s.fake.turns[0].ctxText, s.fake.turns[1].ctxText, '五小时后上下文仍是同一份')
  })

test('主动搭话与目的引擎后台轮次都带当前时间（P5：speakup 侧已删，purpose 侧保留）', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 10, 4, 9, 8).getTime() })
  const s = setup(t, {
    patch: {
      ext: { purpose: { enabled: true, initialDelayMinutes: 1, minMaterials: 0 } },
    },
  })
  await s.hub.runSystemTurn('purpose', '主动搭话', '想主动说一句', { noTools: true })
  timeInTurn(s.fake.turns[0])
})

test('戳一戳轮次结束于插话准备期间，后续私聊改为 followup，不留在空闲 steer 队列', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const reply = deferred(),
    preparing = deferred(),
    prepared = deferred()
  t.after(() => {
    reply.resolve()
    preparing.resolve()
  })
  let inPoke = false
  const s = setup(t, {
    brain: async ({ text }) => {
      if (text.includes('戳了戳你')) {
        inPoke = true
        await reply.promise
        return '<message>干嘛戳我</message>'
      }
      return '<message>现在也能聊</message>'
    },
    hooks: {
      prompt: async (content, info) => {
        if (info.steer) {
          prepared.resolve()
          await preparing.promise
        }
        return content
      },
    },
  })
  await s.hub.onPoke(poke('private'))
  t.mock.timers.tick(15001)
  await until(() => inPoke)
  const agent = s.fake.agents.get(s.hub.sessions()[CHAT].sessionId)

  let steers = 0
  agent.steer = async () => {
    steers++
  }
  const followup = sessionOf(s.hub.bot(), event('private', '接着聊一句'))
  await s.hub.onMessage(Object.assign(followup, { replyTo: '123' }))
  t.mock.timers.tick(15001)
  await prepared.promise
  reply.resolve()
  await until(() => s.sent().length === 1)
  await settle()
  preparing.resolve()
  await until(() => s.fake.turns.length === 2 && s.sent().length === 2)
  assert.equal(steers, 0)
  assert.match(s.fake.turns[1].userText, /接着聊一句/)
  assert.equal(s.hub.sessions()[CHAT].sessionId, agent.session.id)
  await settle()
  await s.hub.onMessage(event('private', '再说一句'))
  t.mock.timers.tick(15001)
  await until(() => s.fake.turns.length === 3 && s.sent().length === 3)
})

test('私聊原轮次仍在运行时保留 steer，用户正文纯净且系统提醒带时间', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const reply = deferred()
  t.after(() => reply.resolve())
  let started = false
  const s = setup(t, {
    brain: async () => {
      started = true
      await reply.promise
      return '<message>嗯嗯</message>'
    },
  })
  await s.hub.onPoke(poke('private'))
  t.mock.timers.tick(15001)
  await until(() => started)
  const agent = [...s.fake.agents.values()][0]
  const followup = sessionOf(s.hub.bot(), event('private', '继续聊'))
  await s.hub.onMessage(Object.assign(followup, { replyTo: '123' }))
  t.mock.timers.tick(15001)
  await until(() => agent.steered.length === 1)
  assert.ok(agent.steered[0].content.some((c) => c.type === 'text' && c.text.includes('继续聊')))
  const said = agent.steered[0].content.filter((c) => c.type === 'text' && c.text.includes('继续聊'))
  assert.ok(said.every((c) => !c.text.includes('【当前本机时间】')), '插话原文不带时间')
  assert.match(agent.steered[0].content[0].text, /【当前本机时间】\d{4}-/, '插话自己的本轮附注带时间')
  reply.resolve()
  await settle()
  timeInTurn(s.fake.turns[0], null)
})

for (const kind of ['private', 'group'])
  test(`${kind} 戳后普通消息不受戳冷却影响；沉默、发送失败也释放队列`, async (t) => {
    for (const outcome of ['normal', 'silent', 'send-failed'])
      await t.test(outcome, async (t) => {
        t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
        let fail = outcome === 'send-failed'
        let modelTurns = 0
        const s = setup(t, {
          brain: async () =>
            ++modelTurns === 1 && outcome === 'silent' ? '[沉默]' : '<message>可以继续聊</message>',
          call: async (action) => {
            if (fail && action.startsWith('send_')) {
              fail = false
              throw new Error('模拟发送失败')
            }
            return { message_id: 1, nickname: '主人' }
          },
        })
        await s.hub.onPoke(poke(kind))
        t.mock.timers.tick(15001)
        await until(() => s.fake.turns.length === 1)
        await settle()
        assert.match(s.fake.turns[0].userText, /戳了戳你/)
        assert.equal(
          s.fake.turns[0].reply,
          outcome === 'silent' ? '[沉默]' : '<message>可以继续聊</message>',
        )
        if (outcome === 'silent') assert.equal(s.sent().length, 0, '戳一戳首轮沉默时不发送')
        await s.hub.onPoke(poke(kind))
        t.mock.timers.tick(15001)
        await settle()
        assert.equal(s.fake.turns.length, 1, '20 秒内重复戳不触发')
        const sentBeforeFollowup = s.sent().length
        await s.hub.onMessage(event(kind, '继续说吧', kind === 'group' ? [at] : []))
        t.mock.timers.tick(15001)
        await until(() => s.fake.turns.length === 2)
        await settle()
        assert.match(s.fake.turns[1].userText, /继续说吧/)
        assert.equal(s.fake.turns[1].reply, '<message>可以继续聊</message>')
        assert.equal(s.sent().length, sentBeforeFollowup + 1, '后续普通消息应新增一条回复')
        assert.ok(
          s
            .sent()
            .at(-1)
            .params.message.some(
              (seg) => seg.type === 'text' && seg.data.text.includes('可以继续聊'),
            ),
        )
        const typing = s.calls.filter((c) => c.action === 'set_input_status').length
        t.mock.timers.tick(15_001)
        await settle()
        assert.equal(
          s.calls.filter((c) => c.action === 'set_input_status').length,
          typing,
          '轮次结束后停止 typing',
        )
      })
  })

for (const kind of ['private', 'group'])
  test(`${kind} 戳回复发送期间到达的合批消息，在发送结束后继续处理`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const sending = deferred()
    t.after(() => sending.resolve())
    let entered = false,
      blocked = false
    const s = setup(t, {
      patch: { merge: { enabled: true, waitSec: 1, maxSec: 3, groupWaitSec: 1, groupMaxSec: 3 } },
      hooks: {
        send: async (segments) => {
          if (!blocked) {
            blocked = true
            entered = true
            await sending.promise
          }
          return segments
        },
      },
    })
    await s.hub.onPoke(poke(kind))
    t.mock.timers.tick(15001)
    await until(() => entered)
    await s.hub.onMessage(event(kind, '接着第一句', kind === 'group' ? [at] : []))
    await s.hub.onMessage(event(kind, '再补第二句', kind === 'group' ? [at] : []))
    t.mock.timers.tick(15001)
    await settle()
    assert.equal(s.fake.turns.length, 1, '发送期间先保留在 pending')
    sending.resolve()
    await settle()
    t.mock.timers.tick(15001)
    await until(() => s.fake.turns.length === 2 && s.sent().length === 1)
    assert.match(s.fake.turns[1].userText, /接着第一句/)
    assert.match(s.fake.turns[1].userText, /再补第二句/)
  })

test('群聊戳完后紧接着追问，无需 @ 也能越过刹车和关闭插话的设置', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout'],
    now: new Date(2026, 10, 4, 14, 5).getTime(),
  })
  const s = setup(t, {
    patch: { group: { interjectChance: 0, burstMax: 1, quietHours: [0, 0] } },
    brain: async () => {
      t.mock.timers.setTime(Date.now() + 1)
      return '<message>继续聊呀</message>'
    },
  })
  await s.hub.onPoke(poke('group'))
  t.mock.timers.tick(15001)
  await until(() => s.fake.turns.length === 1 && s.sent().length === 1)
  await settle()
  await s.hub.onMessage(event('group', '人呢'))
  t.mock.timers.tick(15001)
  await until(() => s.fake.turns.length === 2 && s.sent().length === 2)
  assert.match(s.fake.turns[1].userText, /人呢/)
  await settle()
  const other = '40000004'
  const toOther = { type: 'at', data: { qq: other } }
  await s.hub.onMessage(event('group', '普通无关群消息', [toOther]))
  const answer = event('group', '在吗', [{ type: 'at', data: { qq: OWNER } }])
  answer.user_id = Number(other)
  answer.sender = { user_id: Number(other), nickname: '群友' }
  await s.hub.onMessage(answer)
  t.mock.timers.tick(15001)
  await settle()
  assert.equal(s.fake.turns.length, 2, '群友互相追问不能误判成在叫她')
})

test('私聊第四条之后撤回第一条，保持输入顺序并拦下未送出的旧回答', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const hold = deferred()
  const inputs = []
  const s = setup(t, { brain: async ({ inputText }) => {
    inputs.push(inputText)
    if (inputs.length === 1) {
      await hold.promise
      return '<message>过期的回答</message>'
    }
    return '<message>已调整</message>'
  } })
  const first = event('private', '第一条')
  for (const ev of [first, event('private', '第二条'), event('private', '第三条')])
    await s.hub.onMessage(ev)
  t.mock.timers.tick(20001)
  await until(() => inputs.length === 1)
  await s.hub.onMessage(event('private', '第四条'))
  const deletion = { action: 'recall', type: 'private', userId: OWNER, channelId: OWNER,
    messageId: String(first.message_id), timestamp: Date.now() }
  await s.hub.onNotice(deletion)
  await s.hub.onNotice(deletion)
  hold.resolve()
  await settle()
  t.mock.timers.tick(20001)
  await until(() => inputs.length === 2 && s.sent().length > 0)
  assert.match(inputs[0], /第一条[\s\S]*第二条[\s\S]*第三条/)
  assert.match(inputs[1], /第四条[\s\S]*message-deleted/)
  assert.equal(inputs[1].match(/message-deleted/g).length, 1)
  assert.ok(inputs[1].includes('"messageId":"' + first.message_id + '"'))
  assert.doesNotMatch(JSON.stringify(s.sent()), /过期的回答/)
  assert.match(JSON.stringify(s.sent()), /已调整/)
})

test('群友互戳和撤回留到下轮，直接戳机器人打断尚未发送的回复', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const hold = deferred()
  const frames = []
  const s = setup(t, { brain: async (frame) => {
    frames.push(frame)
    if (frames.length === 1) {
      await hold.promise
      return '<message>原回答</message>'
    }
    return '<message>戳到啦</message>'
  } })
  await s.hub.onMessage(event('group', '你在吗', [at]))
  t.mock.timers.tick(20001)
  await until(() => frames.length === 1)
  const base = { type: 'group', userId: OWNER, channelId: GROUP }
  await s.hub.onNotice({ ...base, action: 'poke', targetId: '900009' })
  await s.hub.onNotice({ ...base, action: 'recall', messageId: 'earlier-1' })
  assert.equal(frames.length, 1)
  await s.hub.onPoke(poke('group'))
  hold.resolve()
  await settle()
  t.mock.timers.tick(20001)
  await until(() => frames.length === 2 && s.sent().length > 0)
  assert.doesNotMatch(JSON.stringify(s.sent()), /原回答/)
  assert.match(JSON.stringify(s.sent()), /戳到啦/)
  const input = frames[1].text + frames[1].ctxText
  assert.match(input, /戳/)
  assert.match(input, /earlier-1/)
  assert.match(input, /900009/)
})

test('仅群友撤回或互戳时，正在思考的回答仍能发出', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const hold = deferred(), started = deferred()
  const s = setup(t, { brain: async () => {
    started.resolve()
    await hold.promise
    return '<message>原回答仍然有效</message>'
  } })
  await s.hub.onMessage(event('group', '你怎么看', [at]))
  t.mock.timers.tick(20001)
  await started.promise
  const base = { type: 'group', userId: OWNER, channelId: GROUP }
  await s.hub.onNotice({ ...base, action: 'poke', targetId: '900009' })
  await s.hub.onNotice({ ...base, action: 'recall', messageId: 'unrelated' })
  hold.resolve()
  await until(() => s.sent().length === 1)
  assert.match(JSON.stringify(s.sent()), /原回答仍然有效/)
  t.mock.timers.tick(20001)
  await settle()
  assert.equal(s.fake.turns.length, 1)
})

function watchTurn(s) {
  const agent = [...s.fake.agents.values()][0]
  agent.inbox = { nextStep: [] }
  let cancellations = 0
  agent.cancel = () => {
    cancellations++
  }
  return { agent, cancelled: () => cancellations }
}

function recallEvent(ev) {
  return {
    action: 'recall',
    type: ev.message_type,
    userId: String(ev.user_id),
    channelId: String(ev.group_id || ev.user_id),
    messageId: String(ev.message_id),
    timestamp: Date.now(),
  }
}

for (const kind of ['private', 'group']) {
  const say = (text) => event(kind, text, kind === 'group' ? [at] : [])

  test(kind + ' 连发时只追加一次，模型收到补充后只发最终答案', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const first = deferred()
    t.after(first.resolve)
    const inputs = []
    const s = setup(t, {
      brain: async ({ inputText }) => {
        inputs.push(inputText)
        if (inputs.length === 1) {
          await first.promise
          return '<message>初稿</message>'
        }
        return '<message>最终答复</message>'
      },
    })
    for (const text of ['今天去哪里', '一起吃饭']) await s.hub.onMessage(say(text))
    t.mock.timers.tick(20001)
    await until(() => inputs.length === 1)
    const { agent, cancelled } = watchTurn(s)
    for (const text of ['带两个人', '有一位吃素', '预算两百']) await s.hub.onMessage(say(text))
    t.mock.timers.tick(2001)
    await settle()
    assert.equal(agent.steered.length, 1)
    first.resolve()
    await settle()
    t.mock.timers.tick(30001)
    await settle()
    assert.equal(cancelled(), 0)
    assert.equal(inputs.length, 2)
    assert.match(inputs[0], /今天去哪里[\s\S]*一起吃饭/)
    assert.match(inputs[1], /带两个人[\s\S]*有一位吃素[\s\S]*预算两百/)
    assert.equal(s.sent().length, 1)
    assert.match(JSON.stringify(s.sent()), /最终答复/)
  })

  test(kind + ' 撤回通知不取消，重发与再次纠正至多取消一次，不回旧稿', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const first = deferred()
    const second = deferred()
    t.after(first.resolve)
    t.after(second.resolve)
    const inputs = []
    const s = setup(t, {
      brain: async ({ inputText }) => {
        inputs.push(inputText)
        if (inputs.length === 1) await first.promise
        if (inputs.length === 2) await second.promise
        return inputs.length < 3 ? '<message>过期草稿</message>' : '<message>最新答复</message>'
      },
    })
    const original = say('你也差不多这么多')
    await s.hub.onMessage(original)
    t.mock.timers.tick(20001)
    await until(() => inputs.length === 1)
    const { agent, cancelled } = watchTurn(s)
    const notice = recallEvent(original)
    await s.hub.onNotice(notice)
    await s.hub.onNotice(notice)
    assert.equal(cancelled(), 0)
    t.mock.timers.tick(500)
    await s.hub.onMessage(event(kind, '你也吃不了这么多'))
    assert.equal(cancelled(), 1)
    first.resolve()
    await settle()
    t.mock.timers.tick(2001)
    await until(() => inputs.length === 2)
    assert.equal(inputs[1].match(/message-deleted/g)?.length, 1)
    assert.match(inputs[1], /你也吃不了这么多/)
    await s.hub.onMessage(say('更正 一起吃就行'))
    t.mock.timers.tick(2001)
    await settle()
    second.resolve()
    await settle()
    t.mock.timers.tick(30001)
    await settle()
    assert.equal(cancelled(), 1)
    assert.equal(agent.steered.length, 1)
    assert.equal(inputs.length, 3)
    assert.equal(s.sent().length, 1)
    assert.match(JSON.stringify(s.sent()), /最新答复/)
  })

  test(kind + ' 单独撤回进入同一轮，允许模型沉默', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const first = deferred()
    t.after(first.resolve)
    const inputs = []
    const s = setup(t, {
      brain: async ({ inputText }) => {
        inputs.push(inputText)
        if (inputs.length > 1) return '/'
        await first.promise
        return '<message>不应发送</message>'
      },
    })
    const original = say('之前说错了')
    await s.hub.onMessage(original)
    t.mock.timers.tick(20001)
    await until(() => inputs.length === 1)
    const { agent, cancelled } = watchTurn(s)
    await s.hub.onNotice(recallEvent(original))
    t.mock.timers.tick(2001)
    await settle()
    first.resolve()
    await settle()
    t.mock.timers.tick(30001)
    await settle()
    assert.equal(cancelled(), 0)
    assert.equal(agent.steered.length, 1)
    assert.equal(inputs.length, 2)
    assert.match(inputs[0], /之前说错了/)
    assert.match(inputs[1], /message-deleted/)
    assert.equal(s.sent().length, 0)
  })
}

test('多人同时 @，其他人的独立提问排队，不抢占或重复回答', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const first = deferred()
  t.after(first.resolve)
  const inputs = []
  const s = setup(t, {
    brain: async ({ inputText }) => {
      inputs.push(inputText)
      const n = inputs.length
      if (n === 1) await first.promise
      return '<message>回答第' + n + '批</message>'
    },
  })
  await s.hub.onMessage(event('group', '推荐小说', [at]))
  t.mock.timers.tick(20001)
  await until(() => inputs.length === 1)
  const { agent, cancelled } = watchTurn(s)
  const incoming = ['推荐电影', '明天天气', '附近美食'].map((text, i) => {
    const ev = event('group', text, [at])
    ev.user_id = ev.sender.user_id = 90001 + i
    ev.sender.nickname = '同学' + i
    return ev
  })
  await Promise.all(incoming.map((ev) => s.hub.onMessage(ev)))
  await s.hub.onMessage(incoming[0])
  t.mock.timers.tick(20001)
  await settle()
  assert.equal(inputs.length, 1)
  first.resolve()
  for (let n = 0; n < 6; n++) {
    await settle()
    t.mock.timers.tick(20001)
  }
  assert.equal(cancelled(), 0)
  assert.equal(agent.steered.length, 0)
  assert.ok(inputs.length >= 2 && inputs.length <= 4)
  for (const text of ['推荐电影', '明天天气', '附近美食'])
    assert.equal(inputs.slice(1).join('').split(text).length - 1, 1, text)
  assert.equal(s.sent().length, inputs.length)
  assert.match(JSON.stringify(s.sent()[0]), /回答第1批/)
})

for (const kind of ['private', 'group']) {
  test(kind + ' 追加后持续连发不阻塞当前回复，余下消息只合批一次', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const hold = deferred()
    t.after(hold.resolve)
    const inputs = []
    const s = setup(t, {
      brain: async ({ inputText }) => {
        const batch = inputs.push(inputText)
        if (batch === 1) await hold.promise
        return '<message>压力测试第' + batch + '批</message>'
      },
    })
    const say = (text) => event(kind, text, kind === 'group' ? [at] : [])
    await s.hub.onMessage(say('请整理几个需求'))
    t.mock.timers.tick(20001)
    await until(() => inputs.length === 1)
    const { agent, cancelled } = watchTurn(s)
    await s.hub.onMessage(say('先整理今天的需求'))
    t.mock.timers.tick(2001)
    await settle()
    for (let i = 0; i < 12; i++) {
      const ev = say('补充编号' + i + '结束')
      await s.hub.onMessage(ev)
      await s.hub.onMessage(ev)
      t.mock.timers.tick(300)
    }
    t.mock.timers.tick(20001)
    await settle()
    assert.equal(agent.steered.length, 1)
    hold.resolve()
    for (let i = 0; i < 4; i++) {
      await settle()
      t.mock.timers.tick(20001)
    }
    assert.equal(cancelled(), 0)
    assert.equal(inputs.length, 3)
    assert.equal(s.sent().length, 2)
    assert.match(JSON.stringify(s.sent()[0]), /压力测试第2批/)
    assert.match(JSON.stringify(s.sent()[1]), /压力测试第3批/)
    for (let i = 0; i < 12; i++) assert.equal(inputs[2].split('补充编号' + i + '结束').length, 2)
  })
}
