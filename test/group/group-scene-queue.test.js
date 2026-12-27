import { replySnapshot } from '../../packages/modules/chat/turn/reply-snapshot.ts'
import { chatPolicy } from '../../src/core/module/context/chat-policy.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../../src/core/config/index.ts'
import { SESSION_BACKOFF } from '../../src/chat/session-backoff.ts'
import { createTurnQueue } from '../../packages/modules/chat/turn/queue.ts'
import { createGroupPromptBuilder } from '../../packages/modules/chat/context/group-prompt.ts'

const chat = { kind: 'group', chatId: 'room', groupId: '1' }
const scope = 'scope'
const photo = { type: 'image', mediaType: 'image/png', data: 'cGhvdG8=' }

function harness(t, { read, submit, history = [], mustMaxPerHour = 1 } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 })
  const rows = [],
    calls = [],
    messages = [],
    errors = []
  const pending = new Map(),
    busy = new Map(),
    busySessions = new Map(),
    busyTurns = new Map()
  const groups = {
    groupEngagedRun: new Map(),
    groupRefs: new Map(),
    groupMusts: new Map(),
    groupInterjects: new Map(),
  }
  const config = normalize({ group: { mustMaxPerHour } })
  const prompt = createGroupPromptBuilder({
    ...groups,
    groupBuf: new Map([[chat.chatId, rows]]),
    scenes: { context: () => history },
    groupName: async () => '测试群',
    platform: () => 'qq',
    getSelfId: () => 'bot',
    freshGroupImages: async (fresh) => {
      if (read) await read(fresh)
      return fresh.some((entry) => entry.media.length) ? [photo] : []
    },
  })
  const tick = async (ms) => {
    t.mock.timers.tick(ms)
    await new Promise(setImmediate)
  }
  const queue = createTurnQueue({
    getConfig: () => config,
    isDisposed: () => false,
    turnGuard: {
      groupChatAllowed: () => true,
      pending,
      RANK: { interject: 1, engaged: 2, must: 3 },
      isBusy: (room) => busy.has(room),
      busyTurns,
      turnSignature: () => '',
      busySessions,
      running: new Map(),
      clearRunning() {},
      busy,
    },
    groups,
    groupPrompt: prompt.groupPrompt,
    lastSpeaker: new Map(),
    stats: { bump() {} },
    log: { info: (...args) => messages.push(args.join(' ')), error: (...args) => errors.push(args.join(' ')) },
    pushToSession: async (_chat, content, _first, options) => {
      const turn = options.turnToken
      calls.push({ content, turn, query: options.queryText })
      if (submit) await submit(turn, calls.length, busySessions)
      queue.release(chat.chatId, turn)
    },
  })
  function say(mid, uid, text, { image = false, waitMs = 5, sceneId = 'one', mode = 'must', wake = true } = {}) {
    const row = {
      mid,
      uid,
      nick: uid,
      text,
      t: Date.now(),
      sceneScope: scope,
      wake,
      scene: { sceneId, kind: 'direct', reason: '被叫到', waitMs },
      media: image ? [photo] : [],
    }
    rows.push(row)
    queue.enqueue(chat, [], uid, false, mode, {
      groupEntry: row,
      messageId: mid,
      userText: text,
      source: { userId: uid, text, authority: 1 },
    })
    return row
  }
  return { say, tick, messages, pending, calls, groups, rows, prompt: prompt.groupPrompt, errors, recall: queue.recall }
}

test('同批多人各自等到说完，同人补充可缩短自己的等待，整批有上限', async (t) => {
  const { say, tick, pending, calls } = harness(t)
  say('1', '甲', '开头', { waitMs: 14000 })
  await tick(1000)
  say('2', '乙', '这句讲完了', { waitMs: 5000 })
  assert.equal(pending.get('room').readyAt, 114000)
  await tick(6000)
  assert.equal(calls.length, 0)
  say('3', '甲', '现在讲完了', { waitMs: 3000 })
  assert.equal(pending.get('room').readyAt, 110000)
  await tick(3000)
  assert.equal(calls.length, 1)
  say('4', '乙', '再等等', { waitMs: 1000000, sceneId: 'two' })
  assert.ok(pending.get('room').readyAt <= Date.now() + 90_000)
})

test('群聊纯图片保留实际发送者，合并其他人的文字时不串用消息来源', async (t) => {
  const { say, tick, calls } = harness(t)
  say('1', '甲', '', { image: true })
  say('2', '乙', '看看这张图片')
  await tick(5)
  assert.equal(calls.length, 1)
  const sources = calls[0].turn.sourceMessages
  assert.equal(sources.get('1')?.userId, '甲')
  assert.equal(sources.get('2')?.userId, '乙')
})

test('首次识图未提交即被补充打断，图片、原请求及来源与补充同轮提交，预算仅扣一次', async (t) => {
  const releaseRead = Promise.withResolvers()
  let reads = 0
  const { say, tick, calls, groups, errors } = harness(t, {
    read: async () => {
      if (++reads === 1) await releaseRead.promise
    },
  })
  say('1', '甲', '帮我看图', { image: true })
  await tick(5)
  assert.equal(reads, 1)
  say('2', '甲', '看左下角', { mode: 'engaged' })
  releaseRead.resolve()
  await tick(5)
  await tick(0)
  assert.deepEqual(errors, [])
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].turn.sourceIds, ['1', '2'])
  assert.deepEqual([...calls[0].turn.sourceMessages.keys()], ['1', '2'])
  assert.equal(calls[0].content.filter((block) => block.type === 'image').length, 1)
  assert.match(calls[0].query, /帮我看图\n看左下角/)
  assert.equal(groups.groupMusts.get('room').length, 1)
})

test('原请求已进入 harness 后只提交新增请求，上一轮图片仅作背景', async (t) => {
  const releaseFirst = Promise.withResolvers()
  const { say, tick, calls, groups } = harness(t, {
    submit: async (_turn, n, sessions) => {
      sessions.set('room', 'agent')
      if (n === 1) await releaseFirst.promise
    },
  })
  say('1', '甲', '记下这张图', { image: true })
  await tick(5)
  assert.equal(calls.length, 1)
  say('2', '甲', '左边的字呢？', { mode: 'engaged' })
  assert.equal(calls[0].turn.superseded, false)
  assert.equal(calls[0].turn.blocked, true)
  releaseFirst.resolve()
  await tick(5)
  await tick(0)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].turn.sourceIds, ['2'])
  assert.deepEqual([...calls[1].turn.sourceMessages.keys()], ['2'])
  assert.equal(calls[1].query, '左边的字呢？')
  assert.equal(calls[1].content.filter((block) => block.type === 'image').length, 1)
  assert.equal(groups.groupMusts.get('room').length, 1)
})

test('退避在下次同段入站时复用已准备的图片和原消息，成功后不再投递', async (t) => {
  const { say, tick, calls, groups, errors } = harness(t, {
    submit: async (_turn, n) => {
      if (n === 1) throw Object.assign(new Error('稍后再试'), { code: SESSION_BACKOFF })
    },
  })
  say('1', '甲', '这张图', { image: true })
  await tick(5)
  assert.equal(calls.length, 1)
  await tick(3000)
  assert.equal(calls.length, 1)
  say('2', '甲', '补充配文', { mode: 'engaged' })
  await tick(5)
  assert.deepEqual(errors, [])
  assert.equal(calls.length, 2)
  assert.equal(calls[1].content.filter((block) => block.type === 'image').length, 1)
  assert.deepEqual(calls[1].turn.sourceIds, ['1', '2'])
  assert.equal(groups.groupMusts.get('room').length, 1)
  await tick(30000)
  assert.equal(calls.length, 2)
})

test('退避时撤回，重试保留图文并且只追加一条撤回通知', async (t) => {
  const { say, tick, calls, recall } = harness(t, {
    submit: async (_turn, n) => {
      if (n <= 2) throw Object.assign(new Error('稍后再试'), { code: SESSION_BACKOFF })
    },
  })
  say('1', '甲', '原图说明', { image: true })
  await tick(5)
  assert.equal(recall(chat, '1', '甲撤回消息 1'), true)
  await tick(2001)
  say('2', '甲', '以新说明为准')
  await tick(5)
  assert.equal(calls.length, 3)
  for (const call of calls.slice(1)) {
    const text = call.content.map(block => block.text).join('')
    assert.match(text, /原图说明[\s\S]*甲撤回消息 1/)
    assert.equal(text.match(/甲撤回消息 1/g)?.length, 1)
    assert.equal(call.content.filter(block => block.type === 'image').length, 1)
    assert.equal(call.turn.sourceMessages.has('1'), false)
  }
})

test('退避时同段补充排在另一段之后，两段仍各自保留，下一次入站只重试一次', async (t) => {
  const unavailable = Promise.withResolvers()
  const { say, tick, calls, pending, errors } = harness(t, {
    submit: async (_turn, n, sessions) => {
      if (n !== 1) return
      sessions.set('room', 'agent')
      await unavailable.promise
      throw Object.assign(new Error('稍后再试'), { code: SESSION_BACKOFF })
    },
  })
  say('1', '甲', '原问题', { image: true })
  await tick(5)
  say('2', '乙', '旁边的另一段', { sceneId: 'other', mode: 'engaged', waitMs: 1000 })
  say('3', '甲', '同段补充', { mode: 'engaged', waitMs: 2000 })
  unavailable.resolve()
  await tick(0)
  const head = pending.get('room')
  assert.deepEqual([...head.messageIds], ['1', '3'])
  assert.deepEqual(
    head.following.map((batch) => batch.sceneId),
    ['other'],
  )
  await tick(5000)
  assert.equal(calls.length, 1)
  say('4', '甲', '可以了', { mode: 'engaged' })
  for (let i = 0; i < 3; i++) await tick(5)
  assert.deepEqual(errors, [])
  assert.deepEqual(
    calls.slice(1).map(({ turn }) => turn.sourceIds),
    [['2'], ['1', '3', '4']],
  )
  assert.equal(calls.at(-1).content.filter((block) => block.type === 'image').length, 1)
})

for (const mid of ['', '0']) {
  test('无可用消息 ID 时隔壁话题不能因 ID 相同进入提示词：' + JSON.stringify(mid), async (t) => {
    const history = [
      { mid, uid: '甲', text: '本段快照', at: 1, bot: false, relation: '本段', targets: [] },
    ]
    const { rows, prompt } = harness(t, { history })
    const base = { mid, t: 1, sceneScope: scope, media: [] }
    rows.push({
      ...base,
      uid: '乙',
      nick: '乙',
      text: '隔壁私下问丙',
      atTargets: ['丙'],
      scene: { sceneId: 'other', kind: 'background' },
    })
    const target = {
      ...base,
      uid: '甲',
      nick: '甲',
      text: '叫小绘',
      scene: { sceneId: 'one', kind: 'direct', reason: '被叫到' },
    }
    rows.push(target)
    const result = await prompt(chat, 'must', 0, 0, [target])
    assert.equal(result.freshCount, 1)
    assert.deepEqual(result.speakers, ['甲'])
    assert.doesNotMatch(result.text, /隔壁私下问丙/)
    assert.match(result.text, /本段快照/)
  })
}

test('无引用的单独呼叫可以看紧邻的本群裸图；已寻址、超时或被别的话打断的图留在原段', async (t) => {
  const { rows, prompt } = harness(t)
  const image = (mid, extra = {}) => ({
    mid,
    t: 400000,
    uid: mid,
    nick: mid,
    text: '[图片]',
    mediaOnly: true,
    media: [photo],
    sceneScope: scope,
    scene: { sceneId: mid, kind: 'background' },
    ...extra,
  })
  const call = {
    mid: 'ask',
    t: 400001,
    uid: '甲',
    nick: '甲',
    direct: true,
    text: '看看',
    media: [],
    sceneScope: scope,
    scene: { sceneId: 'call', kind: 'direct' },
  }
  for (const boundary of [
    { t: 99999 },
    { sceneScope: 'different' },
    { atTargets: ['乙'] },
    { replyId: 'other' },
    { mediaOnly: false },
    { scene: { sceneId: 'else', kind: 'continue' } },
  ]) {
    rows.splice(0, rows.length, image('old'), image('boundary', boundary), image('new'), call)
    const result = await prompt(chat, 'must', 2, 0, [call], new Set(), { replay: new Set([call]) })
    assert.deepEqual(result.speakers, ['new', '甲'])
    assert.deepEqual(result.directRequester, { mid: 'ask', uid: '甲' })
    assert.equal(result.images.length, 1)
    assert.doesNotMatch(result.text, /id="(?:old|boundary)"/)
  }
  for (const addressed of [{ atTargets: ['乙'] }, { replyId: 'other', quote: null }]) {
    const specific = { ...call, ...addressed, submitted: false }
    rows.splice(0, rows.length, image('new'), specific)
    const result = await prompt(chat, 'must', 2, 0, [specific])
    assert.deepEqual(result.speakers, ['甲'])
    assert.equal(result.images.length, 0)
  }
})

test('群聊同话题的普通补充不取消思考，另一位群友直接唤醒时放弃尚未发出的主动插话', async (t) => {
  const hold = Promise.withResolvers()
  const { say, tick, calls, messages } = harness(t, {
    submit: async (_turn, n) => { if (n === 1) await hold.promise },
  })
  say('1', '甲', '群里聊个话题', { mode: 'interject', wake: false })
  await tick(5)
  assert.equal(calls.length, 1)
  say('2', '乙', '我也来聊聊', { mode: 'engaged', wake: false })
  assert.equal(calls[0].turn.delivery.signal.aborted, false)
  say('3', '丙', '@机器人 单独问你', { sceneId: 'second' })
  assert.equal(calls[0].turn.delivery.signal.aborted, true)
  assert.ok(messages.some((line) => line.includes('被直接呼叫抢占')))
  hold.resolve()
  await tick(1000)
})

test('同群同话题在排序切换后拆成两轮，提交沿用各自入队时的策略', async t => {
  const commits = []
  const { say, tick, calls, errors } = harness(t, {
    mustMaxPerHour: 5,
    submit: turn => commits.push([turn.policy, chatPolicy.getStore()?.signature]),
  })
  chatPolicy.run({ signature: 'game' }, () => say('1', '甲', '第一轮', { waitMs: 10 }))
  chatPolicy.run({ signature: 'friend' }, () => say('2', '甲', '第二轮', { waitMs: 20 }))
  await tick(11)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].turn.sourceIds, ['1'])
  await tick(12)
  assert.deepEqual(errors, [])
  assert.deepEqual(commits, [['game', 'game'], ['friend', 'friend']])
  assert.deepEqual(calls[1].turn.sourceIds, ['2'])
})

test('主动插话等候 5 秒、生成 22 秒仍可发送，首条送达后其余消息不会跨期中断', async (t) => {
  const { say, tick, calls } = harness(t)
  say('1', '甲', '群里聊个话题', { mode: 'interject', wake: false, waitMs: 5000 })
  await tick(5000)
  const reply = replySnapshot(calls[0].turn, {})
  await tick(22000)
  assert.equal(reply.superseded, false)
  reply.sent = true
  await tick(70000)
  assert.equal(reply.superseded, false)
  calls[0].turn.superseded = true
  assert.equal(reply.superseded, true)
})

test('主动插话在准入 90 秒后取消未发回复，多次检查仅记录一次超时', async (t) => {
  const { say, tick, calls, messages } = harness(t)
  say('1', '甲', '群里聊个话题', { mode: 'interject', wake: false, waitMs: 5000 })
  await tick(5000)
  const reply = replySnapshot(calls[0].turn, {})
  await tick(89999)
  assert.equal(reply.superseded, false)
  await tick(1)
  assert.equal(reply.superseded, true)
  assert.equal(reply.superseded, true)
  assert.equal(messages.filter((line) => line.includes('处理超时')).length, 1)
})

test('排队超过 15 秒不再发起主动插话', async (t) => {
  const { say, tick, calls, messages } = harness(t)
  say('1', '甲', '群里聊个话题', { mode: 'interject', wake: false })
  await tick(16000)
  assert.equal(calls.length, 0)
  assert.ok(messages.some((line) => line.includes('排队超时')))
})
