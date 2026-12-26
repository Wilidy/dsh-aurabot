import { dataDir } from '../../src/core/store/index.ts'
import { testDatabase } from '../helpers/database.js'

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { normalize, ownerAuthorizationRevision, saveConfig } from '../../src/core/config/index.ts'
import { OneBotError } from '../../packages/adapters/qq/onebot-v11/src/client.ts'
import { cleanupDir } from '../helpers/cleanup.js'

const root = mkdtempSync(join(tmpdir(), 'aurabot-lifecycle-'))
process.env.AURABOT_WORKSPACE = join(root, 'workspace')
const { createHub } = await import('../helpers/hub.js')
const { apply } = await import('../../packages/app/index.ts')
const OWNER = '10000001'
const OTHER = '10000002'
const BOT = '20000002'
const CHAT = `private:${OWNER}#qq/adapter-onebot`
const ownerChat = { kind: 'private', chatId: CHAT, userId: OWNER, groupId: '', nickname: '主人' }
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise(setImmediate)
}
const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}
const withDeadline = async (promise) => {
  let timer
  const timeout = Symbol('timeout')
  try {
    const result = await Promise.race([
      promise,
      new Promise((r) => {
        timer = setTimeout(() => r(timeout), 300)
      }),
    ])
    assert.notEqual(result, timeout, '卸载应立即结束等待，不必等待模型或超时')
    return result
  } finally {
    clearTimeout(timer)
  }
}
const png = (salt) => {
  const b = Buffer.alloc(96)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  b.writeUInt32BE(200, 16)
  b.writeUInt32BE(200, 20)
  b[40] = salt
  return b
}
const image = (salt) => ({
  type: 'image',
  data: { sub_type: 1, file: `base64://${png(salt).toString('base64')}` },
})
const event = (text = '你好', extra = []) => ({
  post_type: 'message',
  message_type: 'private',
  sub_type: 'friend',
  self_id: Number(BOT),
  user_id: Number(OWNER),
  message_id: 1,
  sender: { user_id: Number(OWNER), nickname: '主人' },
  message: [{ type: 'text', data: { text } }, ...extra],
})

for (const stop of ['dispose', 'turn/end'])
  test(`慢工具在 ${stop} 后不再发送迟到进度提示`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const work = deferred()
    t.after(() => work.resolve({ ok: true }))
    let started = false
    const sent = []
    const s = setup(t, {
      brain: async ({ callTool }) => {
        await callTool('aura-tool-slow-probe', {})
        return ''
      },
      hooks: {
        send: async (segments, info) => {
          sent.push(info.note)
          return segments
        },
      },
      buildTools: () => [
        {
          name: 'aura-tool-slow-probe',
          slow: '进度探针',
          execute: async () => {
            started = true
            return work.promise
          },
        },
      ],
    })
    await s.hub.onMessage(event())
    t.mock.timers.tick(15001)
    await settle()
    assert.equal(started, true)
    if (stop === 'dispose') s.hub.dispose()
    else {
      const agent = [...s.fake.agents.values()][0]
      s.hub.onSessionEvent(agent.session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'completed' } },
      })
    }
    t.mock.timers.tick(2000)
    await settle()
    assert.equal(
      sent.some((x) => x.includes('进度探针')),
      false,
    )
  })

for (const [
  limitTagged,
  autoChance,
  sendsSticker,
  keywordExemption = false,
  notice = '等我一下，我去画张图 <sticker name="开心"/>',
] of [
  [false, 0, true],
  [true, 0, false],
  [true, 1, true],
  [true, 0, true, true],
  [true, 0, true, true, '<sticker name="开心"/>'],
  [true, 0, false, false, '<sticker name="开心"/>'],
])
  test(`慢工具优先发她自己写的话，标签概率限制 ${limitTagged}/${autoChance}/关键词${keywordExemption}/纯表情${notice === '<sticker name="开心"/>'}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const work = deferred()
    t.after(() => work.resolve({ ok: true }))
    let fake
    const sent = []
    const s = setup(t, {
      cfg: config({ stickers: { enabled: true, limitTagged, autoChance, keywordExemption } }),
      brain: async ({ callTool }) => {
        const agent = [...fake.agents.values()][0]
        fake.emit('session/event', agent.session, {
          type: 'assistant/message',
          data: {
            turn: 1,
            message: {
              content: [
                { type: 'text', text: `<message>${notice}</message>` },
                { type: 'tool-call', id: 'slow-auto-1', name: 'aura-tool-slow-auto', arguments: '{}' },
              ],
            },
          },
        })
        await callTool('aura-tool-slow-auto', {})
        return ''
      },
      hooks: {
        send: async (segments, info) => {
          sent.push(info.note)
          return segments
        },
      },
      stickers: {
        match: () => ({ name: '开心', md5: 'stub' }),
        elementFor: () => ({ type: 'text', attrs: { content: '[表情] 开心' } }),
        markUsed() {},
      },
      buildTools: () => [{ name: 'aura-tool-slow-auto', slow: true, execute: () => work.promise }],
    })
    fake = s.fake
    await s.hub.onMessage(event())
    t.mock.timers.tick(15001)
    await settle()
    t.mock.timers.tick(1501)
    await settle()
    assert.equal(
      sent.some((x) => x.includes('等我一下，我去画')),
      notice.includes('我去画'),
    )
    assert.equal(
      sent.some((x) => x.includes('[表情] 开心')),
      sendsSticker,
    )
    assert.equal(
      sent.some((x) => x.includes('<sticker')),
      false,
    )
  })

test('慢工具提示等待发送挂钩时轮次结束，不再投递到 QQ', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const work = deferred(),
    sending = deferred()
  t.after(() => {
    work.resolve({ ok: true })
    sending.resolve()
  })
  let entered = false
  const s = setup(t, {
    cfg: config({}),
    brain: async ({ callTool }) => {
      await callTool('aura-tool-slow-probe', {})
      return ''
    },
    hooks: {
      send: async (segments, info) => {
        if (info.note.includes('进度探针')) {
          entered = true
          await sending.promise
        }
        return segments
      },
    },
    buildTools: () => [{ name: 'aura-tool-slow-probe', slow: '进度探针', execute: () => work.promise }],
  })
  await s.hub.onMessage(event())
  t.mock.timers.tick(15001)
  await settle()
  t.mock.timers.tick(1501)
  await settle()
  assert.equal(entered, true)
  const agent = [...s.fake.agents.values()][0]
  s.hub.onSessionEvent(agent.session, {
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'completed' } },
  })
  sending.resolve()
  await settle()
  assert.equal(
    s.calls.some((x) => x.action === 'send_private_msg'),
    false,
  )
})

test('工具调 markSlowNotice 后，慢工具兜底不再发她当轮正文', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const work = deferred()
  t.after(() => work.resolve({ ok: true }))
  let fake
  const s = setup(t, {
    cfg: config({}),
    brain: async ({ callTool }) => {
      const agent = [...fake.agents.values()][0]

      fake.emit('session/event', agent.session, {
        type: 'assistant/message',
        data: {
          turn: 1,
          message: {
            content: [
              { type: 'text', text: '哟 憋半天是想要这款 行 给你画 别太兴奋' },
              { type: 'tool-call', id: 'slow-mark-1', name: 'aura-tool-slow-mark', arguments: '{}' },
            ],
          },
        },
      })
      const [sid] = Object.values(s.hub.sessions()).map((x) => x.sessionId)
      s.hub.markSlowNotice(sid)
      await callTool('aura-tool-slow-mark', {})
      return ''
    },
    buildTools: () => [{ name: 'aura-tool-slow-mark', slow: true, execute: () => work.promise }],
  })
  fake = s.fake
  await s.hub.onMessage(event())
  t.mock.timers.tick(15001)
  await settle()
  t.mock.timers.tick(1501)
  await settle()
  assert.equal(
    s.calls.some(
      (x) => x.action === 'send_private_msg' && JSON.stringify(x.params.message).includes('憋半天'),
    ),
    false,
    'notice 已发过时兜底不能把当轮正文再发一遍',
  )
})

for (const mixed of [false, true])
  test(
    mixed
      ? '工具步混入候选旁白时只发送图片和正式结语'
      : 'Satori 正文先分两条发送，再执行图片工具，最后发送结语',
    async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] })
      const order = []
      const s = setup(t, {
        brain: async ({ callTool }) => {
          const agent = [...s.fake.agents.values()][0]
          const content = [
            { type: 'reasoning', text: '内部思考' },
            {
              type: 'text',
              text:
                (mixed ? '过程备注' : '') +
                '<message>就是问你还想不想看图喵</message><message>顺便给你看一张</message>',
            },
            { type: 'tool-call', id: 'photo-1', name: 'aura-tool-send_file' },
          ]
          const event = {
            type: 'assistant/message',
            data: { turn: 1, step: 1, message: { content } },
          }
          s.fake.emit('session/event', agent.session, event)
          s.fake.emit('session/event', agent.session, event)
          await callTool('aura-tool-send_file', {})
          return '<message>看 这张</message>'
        },
        buildTools: () => [
          {
            name: 'aura-tool-send_file',
            execute: () => s.hub.sendImage(CHAT, 'base64://' + png(1).toString('base64')),
          },
        ],
        onebot: {
          connected: true,
          async call(action, params) {
            if (action === 'send_private_msg') {
              const text = params.message
                .map((segment) => (segment.type === 'image' ? '图片' : segment.data.text || ''))
                .join('')
              order.push(text)
            }
            return { message_id: order.length }
          },
        },
      })
      await s.hub.onMessage(event())
      t.mock.timers.tick(15001)
      for (let i = 0; i < 10 && order.length < 4; i++) {
        await settle()
        t.mock.timers.tick(2000)
      }
      assert.deepEqual(
        order,
        mixed
          ? ['图片', '看 这张']
          : ['就是问你还想不想看图喵', '顺便给你看一张', '图片', '看 这张'],
      )
    },
  )

function config(patch = {}) {
  return normalize({
    enabled: true,
    setupDone: true,
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    allow: { private: [OTHER], groups: [] },
    voice: { enabled: false },
    merge: { enabled: false },
    stickers: { collect: true, collectMode: 'ask', caption: false, autoChance: 0 },
    onebot: {},
    ...patch,
  })
}

function setup(
  t,
  {
    cfg = config(),
    brain = async () => '',
    hooks,
    buildTools,
    stickers,
    onebot,
    outbox,
    onActivity,
  } = {},
) {
  process.env.AURABOT_DATA_DIR = mkdtempSync(join(root, 'data-'))
  const fake = createFakeDsh({ brain })
  const calls = []
  const hub = createHub({
    dsh: fake.ctx,
    services: name => name === 'session-authority'
      ? { read: (_, { userId }) => userId === OWNER ? 5 : 1 } : null,
    getConfig: () => cfg,
    outbox,
    log: Object.fromEntries(
      ['info', 'warn', 'error', 'debug'].map((k) => [k, (...v) => fake.logs.push(v.join(' '))]),
    ),
    onebot: onebot || {
      connected: true,
      async call(action, params) {
        calls.push({ action, params })
        return { message_id: calls.length }
      },
    },
    stickers,
    hooks,
    buildTools,
    onActivity,
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(() => {
    try {
      hub.dispose?.()
    } finally {
      fake.dispose()
    }
  })
  return { hub, fake, calls }
}

test(
  '同一会话连续重载两轮：5 级主人仍能在群里改名单和收藏表情，普通成员不能改名单',
  { timeout: 180000 },
  async (t) => {
    const data = mkdtempSync(join(root, 'host-'))
    const previous = process.env.AURABOT_DATA_DIR
    process.env.AURABOT_DATA_DIR = data
    const gateway = await startMockOneBot({ selfId: BOT })
    const groupId = '555'
    const botId = 'adapter-onebot'
    const groupChat = `group:${groupId}#qq/${botId}`
    saveConfig({
      enabled: true,
      setupDone: true,
      owners: [{ platform: 'qq', botId, userId: OWNER, role: 5 }],
      modules: { [botId]: { enabled: true }, sandbox: { enabled: false } },
      ext: {
        [botId]: {
          selfId: BOT,
          wsUrl: gateway.wsUrl,
          wsToken: gateway.token,
          httpEnabled: true,
          httpUrl: gateway.httpUrl,
          httpToken: gateway.token,
        },
      },
      inboundAccess: { groups: [{ platform: 'qq', botId, id: groupId }] },
      bridge: { dshTools: true },
      stickers: {
        enabled: true,
        collect: true,
        fromGroups: true,
        collectWho: 'owner',
        autoChance: 0,
        caption: false,
      },
    })
    const fake = createFakeDsh({
      brain: async ({ text, callTool }) => {
        const request = [...text.matchAll(/(放行|移除)联系人(\d+)/g)].at(-1)
        assert.ok(request, '当前群消息应包含名单请求')
        const result = await callTool('aura-tool-chat_whitelist', {
          action: request[1] === '移除' ? 'remove' : 'add',
          kind: 'private',
          id: request[2],
        })
        if (result?.ok) await callTool('aura-tool-collect_sticker', { index: 1, name: '新表情' })
        return result?.ok ? '<message>名单已更新</message>' : '<message>无权修改</message>'
      },
    })
    t.after(async () => {
      fake.dispose()
      await gateway.close()
      if (previous === undefined) delete process.env.AURABOT_DATA_DIR
      else process.env.AURABOT_DATA_DIR = previous
      cleanupDir(data)
    })
    let mid = 0
    async function ask(userId, request, extra = []) {
      const before = fake.turns.length
      const sent = gateway.sent('send_group_msg').length
      gateway.push({
        message_type: 'group',
        sub_type: 'normal',
        group_id: Number(groupId),
        message_id: ++mid,
        user_id: Number(userId),
        sender: { user_id: Number(userId), nickname: userId === OWNER ? '主人' : '群友' },
        message: [
          { type: 'at', data: { qq: BOT } },
          { type: 'text', data: { text: request } },
          ...extra,
        ],
      })
      const expectedReply = userId === OWNER ? '名单已更新' : '无权修改'
      await t.waitFor(
        () =>
          assert.ok(
            gateway
              .sent('send_group_msg')
              .slice(sent)
              .some(
                (call) =>
                  String(call.params.group_id) === groupId &&
                  call.params.message.some((part) => part.data.text?.trim() === expectedReply),
              ),
            '网关应收到本轮名单操作的回复',
          ),
        { timeout: 35000 },
      )
      assert.equal(fake.turns.length, before + 1)
      return fake.turns[before]
    }

    let originalAgent
    let previousTool
    for (let round = 0; round < 3; round++) {
      const api = apply(fake.ctx)
      await api.ready
      await t.waitFor(() => assert.equal(api.bots.get(botId, 'qq')?.status, 'online'), {
        timeout: 10000,
      })
      const listed = (id) =>
        api
          .getConfig()
          .inboundAccess.privateUsers.some(
            (row) => row.platform === 'qq' && row.botId === botId && row.id === id,
          )
      const contact = '30000003'
      const adding = round !== 1
      assert.equal(listed(contact), !adding, '重载应保留上一轮的名单状态')
      const turn = await ask(OWNER, `${adding ? '放行' : '移除'}联系人${contact}。`, [
        image(round + 1),
      ])
      for (const call of turn.toolCalls)
        assert.equal(call.result.ok, true, `${call.name}: ${call.result.message}`)
      assert.deepEqual(
        turn.toolCalls.map((call) => call.name),
        ['aura-tool-chat_whitelist', 'aura-tool-collect_sticker'],
      )
      assert.equal(listed(contact), adding, '主人工具必须写入当前实例的名单')
      const agent = fake.agents.get(turn.sessionId)
      if (round === 0) {
        originalAgent = agent
        agent.ctx.tools.register({ name: 'external-tool' })
        agent.ctx.systemPrompt.context({ name: 'external-context', text: () => '' })
        agent.ctx.tools.restrict({ deny: ['external-restriction'] })
      }
      assert.equal(agent, originalAgent, '两次重载都应复用同一群会话')
      assert.ok(agent.sections.has('aurabot:chat'))
      assert.ok(agent.denied.has('aura-tool-aurabot_qq_send'))
      const currentTool = agent.tools.get('aura-tool-chat_whitelist')
      assert.ok(currentTool)
      assert.notEqual(currentTool, previousTool, '必须绑定本次加载的工具')
      previousTool = currentTool
      assert.ok(api.hub.stickerOf(groupChat, 1), '当前群应能读取刚收到的表情')
      const library = (await fake.call(`/stickers?platform=qq&botId=${botId}&selfId=${BOT}`)).json()
      assert.equal(library.total, round + 1, '每次重载都应收藏本轮的新图片')
      const now = Date.now
      try {
        Date.now = () => now() + 31 * 60_000
        assert.equal(api.hub.stickerOf(groupChat, 1), null)
      } finally {
        Date.now = now
      }

      const deniedContact = '40000004'
      const guest = await ask(OTHER, `放行联系人${deniedContact}。`)
      assert.equal(guest.sessionId, turn.sessionId)
      assert.deepEqual(
        guest.toolCalls.map((call) => call.name),
        ['aura-tool-chat_whitelist'],
      )
      assert.equal(guest.toolCalls[0].args.id, deniedContact)
      assert.equal(guest.toolCalls[0].result.ok, false)
      assert.ok(!agent.tools.has('aura-tool-chat_whitelist'), '切回普通成员时应撤下主人的工具')
      assert.ok(!listed(deniedContact))
      fake.dispose()
      assert.deepEqual([...agent.tools.keys()], ['external-tool'])
      assert.deepEqual([...agent.contexts.keys()], ['external-context'])
      assert.deepEqual([...agent.denied], ['external-restriction'])
      assert.equal(fake.ctx.globalTools.size, 0)
      assert.doesNotThrow(() => api.hub.dispose(), '重复卸载应安全')
    }
    assert.ok(!fake.logs.some((line) => /already registered|dup aurabot_/.test(line)))
  },
)

test('会话恢复等待中卸载，恢复结果不能重新挂载工具或启动轮次', { timeout: 5000 }, async (t) => {
  const { hub, fake } = setup(t, { buildTools: () => [{ name: 'aura-tool-test-tool' }] })
  await hub.pushToSession(ownerChat, [{ type: 'text', text: '先建会话' }], OWNER)
  const agent = [...fake.agents.values()][0]
  const entered = deferred()
  const gate = deferred()
  t.after(() => gate.resolve())
  fake.ctx.agents.get = () => null
  fake.ctx.services.sessionController.resolveAgent = async () => {
    entered.resolve()
    await gate.promise
    return { agent }
  }
  const work = hub
    .pushToSession(ownerChat, [{ type: 'text', text: '等待恢复' }], OWNER)
    .catch((error) => error)
  await entered.promise
  hub.dispose()
  gate.resolve()
  assert.equal((await work).code, 'AURABOT_DISPOSED')
  assert.equal(agent.tools.size, 0)
  assert.equal(agent.contexts.size, 0)
  assert.equal(fake.turns.length, 1)
})

test('旧实例建会话或改名期间卸载，不能覆盖新实例的会话映射', { timeout: 5000 }, async (t) => {
  for (const phase of ['create', 'rename'])
    await t.test(phase, async (t) => {
      const { hub: oldHub, fake } = setup(t)
      const controller = fake.ctx.services.sessionController
      const original = controller[phase]
      const entered = deferred(),
        gate = deferred()
      t.after(() => gate.resolve())
      let first = true
      controller[phase] = async (...args) => {
        const result = await original(...args)
        if (first) {
          first = false
          entered.resolve()
          await gate.promise
        }
        return result
      }
      const oldWork = oldHub
        .pushToSession(ownerChat, [{ type: 'text', text: '旧会话' }], OWNER)
        .catch((error) => error)
      await entered.promise
      oldHub.dispose()
      const newHub = createHub({
        dsh: fake.ctx,
        getConfig: () => config(),
        log: { info() {}, warn() {}, debug() {}, error() {} },
        onebot: {
          async call() {
            return {}
          },
        },
      })
      t.after(() => newHub.dispose())
      await newHub.pushToSession(ownerChat, [{ type: 'text', text: '新会话' }], OWNER)
      const file = dataDir('sessions.json')
      const before = JSON.parse(readFileSync(file, 'utf8'))
      assert.ok(before.chats[CHAT]?.sessionId)
      gate.resolve()
      assert.equal((await oldWork).code, 'AURABOT_DISPOSED')
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), before)
      assert.equal(fake.turns.length, 1)
      assert.match(fake.turns[0].userText, /新会话/)
    })
})

test('后台轮次取得 agent 后卸载，不登记超时或启动 followup', { timeout: 5000 }, async (t) => {
  const timers = t.mock.method(globalThis, 'setTimeout')
  let hub
  const s = setup(t, {
    buildTools: () => {
      queueMicrotask(() => hub.dispose())
      return []
    },
  })
  hub = s.hub
  const result = await hub
    .runSystemTurn('between', '后台', '不应执行', { timeoutMs: 123456 })
    .catch((error) => error)
  assert.equal(result.code, 'AURABOT_DISPOSED')
  await settle()
  assert.equal(
    timers.mock.calls.some((call) => call.arguments[1] === 123456),
    false,
  )
  assert.equal(s.fake.turns.length, 0)
})

test('图片准入等待中卸载，随后完成的准入不能提交旧消息', { timeout: 5000 }, async (t) => {
  const { hub, fake } = setup(t)
  const entered = deferred()
  const gate = deferred()
  t.after(() => gate.resolve())
  fake.ctx.attachments.admitPromptContent = async (content) => {
    entered.resolve()
    await gate.promise
    return content
  }
  const work = hub
    .pushToSession(
      ownerChat,
      [
        { type: 'text', text: '图片' },
        { type: 'image', data: png(1) },
      ],
      OWNER,
    )
    .catch((error) => error)
  await entered.promise
  hub.dispose()
  gate.resolve()
  assert.equal((await work).code, 'AURABOT_DISPOSED')
  assert.equal(fake.turns.length, 0)
})

test('消息合并等待中卸载，计时结束和新消息均不能再启动旧轮次', { timeout: 5000 }, async (t) => {
  const { hub, fake } = setup(t, {
    cfg: config({ merge: { enabled: true, waitSec: 0.05, maxSec: 0.05 } }),
  })
  await hub.onMessage(event('先攒着'))
  hub.dispose()
  await new Promise((r) => setTimeout(r, 90))
  await hub.onMessage(event('卸载后才到达'))
  await settle()
  assert.equal(fake.agents.size, 0)
  assert.equal(fake.turns.length, 0)
})

test('卸载后消息不再记录流水或登记合并计时器', async (t) => {
  const timers = t.mock.method(globalThis, 'setTimeout')
  let activity = 0
  const s = setup(t, {
    cfg: config({ merge: { enabled: true, waitSec: 5, maxSec: 5 } }),
    onActivity: () => {
      activity++
    },
  })
  s.hub.dispose()
  await s.hub.onMessage(event('卸载后才到达'))
  assert.equal(activity, 0)
  assert.equal(s.hub.stats().received, 0)
  assert.deepEqual(s.hub.chatLogDays(), [])
  assert.equal(timers.mock.calls.length, 0)
})

test('消息挂钩等待中卸载，挂钩结束后不记录或安排轮次', async (t) => {
  const entered = deferred(),
    gate = deferred()
  t.after(() => gate.resolve())
  let activity = 0
  const s = setup(t, {
    hooks: {
      message: async () => {
        entered.resolve()
        await gate.promise
        return false
      },
    },
    onActivity: () => {
      activity++
    },
  })
  const work = s.hub.onMessage(event())
  await entered.promise
  s.hub.dispose()
  gate.resolve()
  await work
  assert.equal(activity, 0)
  assert.deepEqual(s.hub.chatLogDays(), [])
  assert.equal(s.fake.turns.length, 0)
})

test('卸载后不发文件，在途请求失败后也不进行 base64 回退', async (t) => {
  const entered = deferred(),
    gate = deferred()
  t.after(() => gate.resolve())
  const calls = []
  const file = join(root, 'lifecycle-file.txt')
  writeFileSync(file, '测试')
  const s = setup(t, {
    cfg: config({ files: { enabled: true, dirs: [root] } }),
    onebot: {
      async call(action, params) {
        calls.push({ action, params })
        entered.resolve()
        await gate.promise
        throw new OneBotError(action, { message: '网关拒绝', status: 'failed' })
      },
    },
  })
  const work = s.hub.sendFile(CHAT, file)
  await entered.promise
  s.hub.dispose()
  gate.resolve()
  assert.equal(await work, null)
  assert.equal(await s.hub.sendFile(CHAT, file), null)
  assert.equal(calls.length, 1)
  assert.equal(s.hub.stats().sent, 0)
  assert.equal(s.hub.stats().errors, 0)
})

test('发送挂钩等待中卸载，挂钩完成后不再向网关发送', { timeout: 5000 }, async (t) => {
  const entered = deferred()
  const gate = deferred()
  t.after(() => gate.resolve())
  const { hub, calls } = setup(t, {
    cfg: config({}),
    hooks: {
      send: async (message) => {
        entered.resolve()
        await gate.promise
        return message
      },
    },
  })
  const work = hub.sendText(CHAT, '不应发出去')
  await entered.promise
  hub.dispose()
  gate.resolve()
  await work
  assert.equal(calls.length, 0)
})

test('回复拆条发送中卸载，已开始的请求结束后不再发送下一条', { timeout: 5000 }, async (t) => {
  const entered = deferred()
  const gate = deferred()
  t.after(() => gate.resolve())
  const sends = []
  process.env.AURABOT_DATA_DIR = mkdtempSync(join(root, 'deliver-'))
  const fake = createFakeDsh({ brain: async () => '' })
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => config({}),
    log: { info() {}, debug() {}, warn() {}, error() {} },
    onebot: {
      async call(action, params) {
        sends.push({ action, params })
        entered.resolve()
        await gate.promise
        return { message_id: 1 }
      },
    },
  })
  t.after(() => {
    try {
      hub.dispose?.()
    } finally {
      fake.dispose()
    }
  })
  const work = hub.deliver(CHAT, '第一条|||第二条')
  await entered.promise
  hub.dispose()
  gate.resolve()
  await work
  assert.equal(sends.length, 1)
})

test('卸载会停止私聊输入状态的定时更新', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const entered = deferred()
  const gate = deferred()
  t.after(() => gate.resolve(''))
  const { hub, calls } = setup(t, {
    cfg: config({}),
    brain: async () => {
      entered.resolve()
      return gate.promise
    },
  })
  const work = hub
    .pushToSession(ownerChat, [{ type: 'text', text: '输入状态' }], OWNER)
    .catch((error) => error)
  await entered.promise
  const typingCount = () => calls.filter((c) => c.action === 'set_input_status').length
  assert.equal(typingCount(), 1)
  hub.dispose()
  t.mock.timers.tick(45_000)
  assert.equal(typingCount(), 1, '卸载后不应继续发送正在输入状态')
  gate.resolve('')
  await work
})

test('卸载会结束后台回复等待，而不用等模型或超时', { timeout: 5000 }, async (t) => {
  const { hub, fake } = setup(t)
  const followup = deferred()
  const entered = deferred()
  t.after(() => followup.resolve())
  const create = fake.ctx.services.sessionController.create
  fake.ctx.services.sessionController.create = async (args) => {
    const result = await create(args)
    fake.agents.get(result.sessionId).followup = () => {
      entered.resolve()
      return followup.promise
    }
    return result
  }
  const work = hub
    .runSystemTurn('waiting', '后台等待', '等待回复', { timeoutMs: 5000 })
    .catch((error) => error)
  await entered.promise
  hub.dispose()
  const result = await withDeadline(work)
  assert.equal(result.code, 'AURABOT_DISPOSED')
})

test('卸载会结束调试面板的回复等待', { timeout: 5000 }, async (t) => {
  const { hub, fake } = setup(t, { cfg: config({ debug: true }) })
  const followup = deferred()
  const entered = deferred()
  t.after(() => followup.resolve())
  const create = fake.ctx.services.sessionController.create
  fake.ctx.services.sessionController.create = async (args) => {
    const result = await create(args)
    fake.agents.get(result.sessionId).followup = () => {
      entered.resolve()
      return followup.promise
    }
    return result
  }
  const work = hub.debugSay('调试等待', { timeoutMs: 5000 })
  await entered.promise
  hub.dispose()
  const result = await withDeadline(work)
  assert.equal(result.ok, false)
  assert.match(result.message, /已卸载/)
})

test('注销函数重复调用不会删掉后来注册的同名工具和上下文', async () => {
  const fake = createFakeDsh({ brain: async () => '' })
  const { sessionId } = await fake.ctx.services.sessionController.create({ agentPreset: 'test' })
  const agent = fake.agents.get(sessionId)
  const oldTool = agent.ctx.tools.register({ name: 'one' })
  assert.throws(() => agent.ctx.tools.register({ name: 'one' }), /already registered/)
  oldTool()
  const newTool = { name: 'one' }
  agent.ctx.tools.register(newTool)
  oldTool()
  assert.equal(agent.tools.get('one'), newTool)
  const oldContext = agent.ctx.systemPrompt.context({ name: 'ctx' })
  assert.throws(() => agent.ctx.systemPrompt.context({ name: 'ctx' }), /already registered/)
  oldContext()
  const newContext = { name: 'ctx' }
  agent.ctx.systemPrompt.context(newContext)
  oldContext()
  assert.equal(agent.contexts.get('ctx'), newContext)
  const first = agent.ctx.tools.restrict({ deny: ['shared'] })
  const second = agent.ctx.tools.restrict({ deny: ['shared'] })
  first()
  first()
  assert.equal(agent.denied.has('shared'), true)
  second()
  assert.equal(agent.denied.has('shared'), false)
})
test('网关明确没连上时，发送失败的消息进补发队列', { timeout: 5000 }, async (t) => {
  const { createOutbox } = await import('../../packages/modules/chat/delivery/outbox.ts')
  const dir = mkdtempSync(join(root, 'outbox-'))
  const outbox = createOutbox({
    log: { info() {}, warn() {}, debug() {} },
    file: join(dir, 'queue.json'),
  })
  let calls = 0
  const onebot = {
    connected: false,
    async call() {
      calls++
      throw new OneBotError('send_private_msg', { message: '没连上 QQ 网关' }, { transport: true })
    },
  }
  const { hub } = setup(t, { cfg: config({}), onebot, outbox })
  const r = await hub.sendText(`private:${OTHER}#qq/adapter-onebot`, '测试补发')
  assert.equal(r && r.queued, true, '确定没发出去的发送应返回 queued')
  assert.equal(calls, 0, '离线时不该再打网关')
  assert.equal(outbox.status().count, 1, '消息应进补发队列')
})

test('用量接入：真实会话事件记一次，失败重试分别记，非 Aurabot 会话不记', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const s = setup(t)
  const usage = await import('../../src/core/llm/usage/usage.ts')
  const storage = await testDatabase(t)
  usage.initUsage(() => storage)
  t.after(() => usage.closeUsage())
  await s.hub.onMessage(event('建立用量测试会话'))
  t.mock.timers.tick(15001)
  await settle()
  const sid = s.hub.sessions()[CHAT]?.sessionId
  assert.ok(sid)
  const at = Date.now()
  const e = {
    seq: 10000,
    time: at,
    type: 'assistant/attempt',
    data: {
      turn: 70,
      step: 0,
      usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 800, cacheWriteTokens: 100 },
    },
  }
  s.hub.onSessionEvent({ id: sid }, e)
  s.hub.onSessionEvent({ id: sid }, e)
  s.hub.onSessionEvent({ id: 'session-unrelated' }, e)
  const read = async () => (await usage.usageReport({ range: 'all' })).current
  assert.equal((await read()).totalTokens, 1010)
  assert.equal((await read()).byChat[0].key, CHAT)
  s.hub.onSessionEvent(
    { id: sid },
    { seq: 10001, time: at, type: 'llm/retry-started', data: { turn: 70, step: 0 } },
  )
  s.hub.onSessionEvent({ id: sid }, { ...e, seq: 10002 })
  assert.equal((await read()).runs, 2)
  assert.equal((await read()).totalTokens, 2020)
})

test('QQ 私聊模型收到本轮消息 ID，按 Satori 引用且可关闭时间注入', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const inputs = [],
    contexts = []
  const { hub, calls } = setup(t, {
    cfg: config({ ext: { chat: { timeContext: false } } }),
    brain: async ({ text, ctxText }) => {
      inputs.push(text)
      contexts.push(ctxText)
      return '<message><quote id="1"/>收到</message>'
    },
  })
  await hub.onMessage(event())
  t.mock.timers.tick(60_000)
  await settle()
  assert.match(inputs[0], /<message id="1"/)
  assert.doesNotMatch(inputs[0], /【当前本机时间】/)
  assert.doesNotMatch(contexts[0], /【当前本机时间】/)
  const message = calls.find((c) => c.action === 'send_private_msg')?.params.message
  assert.deepEqual(message?.[0], { type: 'reply', data: { id: '1' } })
  assert.equal(message?.[1]?.data.text, '收到')
})
