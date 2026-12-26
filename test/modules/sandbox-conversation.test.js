import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

const privateTurnTimeout = 15_000 + 10_000

const untilTimeout = process.env.GITHUB_ACTIONS ? 40_000 : 15_000

async function until(stage, read, timeout = untilTimeout) {
  const deadline = performance.now() + timeout
  do {
    const value = await read()
    if (value) return value
    await delay(75)
  } while (performance.now() < deadline)
  assert.fail(`沙盒等待超时（${timeout} ms）：${stage}`)
}

test('从沙盒私聊发到平台，再追问时主模型看到上轮实际气泡', async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-sandbox-conversation-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const first = '我就赌气三秒，三秒后还理你。'
  const second = '是我说自己只赌气三秒。'
  const fake = createFakeDsh({
    brain: async ({ text }) =>
      '<message>' + (text.includes('三秒什么') ? second : '沙盒风格测试草稿') + '</message>',
  })
  t.after(async () => {
    await fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const fixture = join(root, 'modules', 'bubble-probe')
  mkdirSync(fixture, { recursive: true })
  writeFileSync(
    join(fixture, 'package.json'),
    JSON.stringify({
      name: 'bubble-probe',
      type: 'module',
      main: 'index.mjs',
      aurabot: { api: 3 },
    }),
  )
  writeFileSync(
    join(fixture, 'index.mjs'),
    [
      'export function apply(ctx) {',
      "ctx.on('before-send', (event) => { for (const el of event.elements) {",
      "if (el.type === 'text' && el.attrs.content === '沙盒风格测试草稿') el.attrs.content = " +
        JSON.stringify(first),
      '} })',
      '}',
    ].join('\n'),
  )
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      enabled: true,
      modules: { 'bubble-probe': { enabled: true } },
      voice: { enabled: false },
      owners: [{ platform: 'sandbox', userId: 'admin' }],
    }),
  )
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const endpoint = await until('私聊沙盒连接', async () => {
    const state = await (await fake.call('/sandbox/status')).json()
    return state.connected && state.url
  })
  const send = async (text) => {
    const r = await fetch(endpoint + '/_sandbox/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'private', userId: 'admin', userName: '小学', text }),
    })
    assert.ok(r.ok)
  }
  const received = async (text) =>
    (await (await fetch(endpoint + '/_sandbox/state')).json()).messages.some(
      (m) => m.direction === 'out' && m.content.includes(text),
    )
  await send('大肥鱼，笨笨。')
  await until('首轮气泡送达', () => received(first), privateTurnTimeout)
  await send('三秒什么？')
  await until('追问气泡送达', () => received(second), privateTurnTimeout)
  const next = fake.turns.findLast((turn) => turn.userText.includes('三秒什么'))
  assert.ok(next.userText.includes('实际送达内容与模型原稿不同'))
  assert.ok(next.userText.includes(first))
  assert.ok(!next.userText.includes('沙盒风格测试草稿'))
  await send('听懂啦')
  await until(
    '第三轮私聊提交',
    () => fake.turns.some((turn) => turn.userText.includes('听懂啦')),
    privateTurnTimeout,
  )
  const after = fake.turns.findLast((turn) => turn.userText.includes('听懂啦'))
  assert.doesNotMatch(after.userText, /实际送达内容与模型原稿不同/)
  const delivered = (await (await fetch(endpoint + '/_sandbox/state')).json()).messages.find(
    (m) => m.direction === 'out' && m.content.includes(second),
  )
  assert.ok(after.userText.includes('<message id="' + delivered.id + '"'))
  assert.equal(after.userText.split(second).length, 2)
  assert.ok(!after.userText.includes(first))
})

test('沙盒同名群友交错发言，提交给模型的 XML 每人只携带一次资料', async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-sender-window-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const fake = createFakeDsh({ brain: async () => '<message>三点见。</message>' })
  t.after(async () => {
    await fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const channelId = 'sandbox-1'
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      enabled: true,
      owners: [{ platform: 'sandbox', userId: '10001' }],
      inboundAccess: { groups: [{ platform: 'sandbox', id: channelId }] },
      group: { proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
      voice: { enabled: false },
    }),
  )
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const endpoint = await until('同名群友沙盒连接', async () => {
    const state = await (await fake.call('/sandbox/status')).json()
    return state.connected && state.url
  })
  const { self } = await (await fetch(endpoint + '/_sandbox/state')).json()
  const { bots } = await (await fake.call('/memory/bots')).json()
  const bot = bots.find((b) => b.platform === 'sandbox')
  assert.ok(bot)
  for (const [qq, alias] of [
    ['10001', '阿青'],
    ['10002', '小舟'],
  ]) {
    const score = qq === '10001' ? 64 : 58
    const profile = await (
      await fake.call('/persona/person/affinity', { ...bot, qq, score })
    ).json()
    assert.ok(profile.ok, profile.message)
    const saved = await (await fake.call('/persona/person/save', { ...bot, qq, alias })).json()
    assert.ok(saved.ok, saved.message)
  }
  for (const [userId, text] of [
    ['10001', '周末去看展吧。'],
    ['10001', '我想看摄影展。'],
    ['10002', '我下午有空。'],
    ['10001', '@' + self.name + ' 三点见怎么样？'],
  ]) {
    const response = await fetch(endpoint + '/_sandbox/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'group', channelId, userId, userName: '小林', text }),
    })
    assert.ok(response.ok)
  }
  const turn = await until('同名群友消息提交', () =>
    fake.turns.find((v) => v.userText.includes('三点见怎么样')),
  )
  const lines = turn.userText.split('\n').filter((line) => line.startsWith('<message '))
  t.diagnostic(lines.join('\n'))
  assert.equal(lines.length, 4)
  assert.match(
    lines[0],
    /userId="10001" userName="小林" alias="阿青" role="owner" authority="5" affinity="/,
  )
  assert.match(
    lines[2],
    /userId="10002" userName="小林" alias="小舟" role="member" authority="1" affinity="/,
  )
  for (const i of [1, 3])
    assert.match(lines[i], /^<message id="[^"]+" userId="10001" time="[^"]+">/)
})

test('沙盒真实收发链路合并连发，撤回重发只答新版，多人同时呼叫不抢占', async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-sandbox-recall-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const channelId = 'sandbox-1'
  const inputs = []
  const gates = new Map()
  const fake = createFakeDsh({
    brain: async ({ inputText }) => {
      const n = inputs.push(inputText)
      const gate = gates.get(n)
      if (gate) await gate.promise
      return '<message>沙盒答复第' + n + '批</message>'
    },
  })
  t.after(async () => {
    for (const gate of gates.values()) gate.resolve()
    await fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      enabled: true,
      owners: [{ platform: 'sandbox', userId: 'admin' }],
      inboundAccess: { groups: [{ platform: 'sandbox', id: channelId }] },
      group: { proactiveEnabled: false, interjectChance: 0 },
      voice: { enabled: false },
    }),
  )
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const endpoint = await until('撤回测试沙盒连接', async () => {
    const state = await (await fake.call('/sandbox/status')).json()
    return state.connected && state.url
  })
  const state = async () => (await fetch(endpoint + '/_sandbox/state')).json()
  const at = '@' + (await state()).self.name + ' '
  async function post(path, body) {
    const response = await fetch(endpoint + '/_sandbox/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.ok(response.ok, path + ' ' + response.status)
    return (await response.json()).id
  }
  const send = (kind, text, userId = 'admin') =>
    post('send', {
      kind,
      text: (kind === 'group' ? at : '') + text,
      channelId,
      userId,
      userName: userId,
    })
  const replies = async () =>
    (await state()).messages.filter((m) => m.direction === 'out').map((m) => m.content)
  const awaitReply = (n) =>
    until(`第 ${n} 批答复送达`, async () =>
      (await replies()).some((text) => text.includes('沙盒答复第' + n + '批')),
    )
  let cancels = 0
  for (const kind of ['private', 'group']) {
    const n = inputs.length + 1
    const gate = Promise.withResolvers()
    gates.set(n, gate)
    await send(kind, '帮我看看')
    const id = await send(kind, '错的那句')
    await until(
      `${kind} 第 ${n} 批连发提交给模型`,
      () => inputs.length >= n,
      kind === 'private' ? privateTurnTimeout : undefined,
    )
    assert.match(inputs[n - 1], /帮我看看[\s\S]*错的那句/)
    const agent = [...fake.agents.values()].at(-1)
    agent.inbox = { nextStep: [] }
    agent.cancel = () => {
      cancels++
    }
    await post('delete?kind=' + kind + '&userId=admin', { id })
    await delay(150)
    assert.equal(cancels, n === 1 ? 0 : 1)
    await send(kind, '正确的那句')
    await until(`${kind} 更正后取消旧回复`, () => cancels === (n === 1 ? 1 : 2))
    gate.resolve()
    await awaitReply(n + 1)
    assert.equal(inputs[n].match(/message-deleted/g)?.length, 1)
    assert.match(inputs[n], /正确的那句/)
  }
  const last = Promise.withResolvers()
  gates.set(5, last)
  await send('group', '先回答我')
  await until('多人呼叫前的首轮提交', () => inputs.length === 5)
  await Promise.all(
    ['同学甲', '同学乙', '同学丙'].map((name, i) =>
      send('group', name + '的问题', String(20001 + i)),
    ),
  )
  await delay(1300)
  assert.equal(inputs.length, 5)
  last.resolve()
  await awaitReply(5)
  await until('三位群友的问题全部提交', () =>
    ['同学甲', '同学乙', '同学丙'].every((name) =>
      inputs
        .slice(5)
        .join('')
        .includes(name + '的问题'),
    ),
  )
  await awaitReply(inputs.length)
  await delay(1300)
  assert.equal(cancels, 2)
  const repliesSent = await replies()
  assert.equal(repliesSent.length, inputs.length - 2)
  assert.equal(new Set(repliesSent).size, repliesSent.length)
  assert.doesNotMatch(repliesSent.join(''), /沙盒答复第[13]批/)
  for (const name of ['同学甲', '同学乙', '同学丙'])
    assert.equal(
      inputs
        .slice(5)
        .join('')
        .split(name + '的问题').length - 1,
      1,
    )
})
