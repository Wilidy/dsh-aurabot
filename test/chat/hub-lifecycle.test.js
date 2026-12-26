import { registerToolsTests } from './hub-lifecycle-tools.cases.js'
import { registerCancellationTests } from './hub-lifecycle-cancellation.cases.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { normalize } from '../../src/core/config/index.ts'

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

registerToolsTests({ root, BOT, OWNER, apply, image, OTHER, setup, ownerChat, deferred, createHub, config, CHAT, settle, png, event })

registerCancellationTests({ deferred, root, createHub, config, CHAT, setup, ownerChat, OWNER, withDeadline, OTHER, event, settle })
