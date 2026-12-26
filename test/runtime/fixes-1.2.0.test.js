import { registerHistoryTests } from './fixes-1.2.0-history.cases.js'
import { groupScene } from '../helpers/group-scene.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatToolsFor } from '../helpers/chat-tools.js'
import { createImageGen } from '../../packages/modules/imagegen/engine.ts'
import { askModel } from '../../src/core/llm/index.ts'

const log = { info() {}, warn() {}, debug() {} }

function searchBuilder() {
  const logs = new Map([
    [
      '2032-03-01',
      [
        {
          chatId: 'group:fictional-a#qq/adapter-onebot',
          who: '虚构群友',
          text: '共同暗号：本群的旧记录',
          t: Date.parse('2032-03-01T10:00:00Z'),
        },
        {
          chatId: 'private:fictional-b#qq/adapter-onebot',
          who: '虚构朋友',
          text: '共同暗号：仅私聊的记录',
          t: Date.parse('2032-03-01T11:00:00Z'),
        },
      ],
    ],
    [
      '2032-03-02',
      [
        {
          chatId: 'group:fictional-a#qq/adapter-onebot',
          who: '虚构群友',
          text: '共同暗号：本群的新记录',
          t: Date.parse('2032-03-02T10:00:00Z'),
        },
        {
          chatId: 'group:fictional-b#qq/adapter-onebot',
          who: '虚构群友',
          text: '共同暗号：其他群的记录',
          t: Date.parse('2032-03-02T11:00:00Z'),
        },
      ],
    ],
  ])
  for (const rows of logs.values())
    for (const row of rows) Object.assign(row, { selfId: '20000002', personaId: 'persona' })
  const hub = {
    personaOf: () => 'persona',
    chatLogDays: () => [...logs.keys()],
    chatLogOf: (day) => logs.get(day) || [],
  }
  const account = { platform: 'qq', botId: 'adapter-onebot' }
  const config = {
    owners: [{ ...account, userId: 'fictional-owner' }],
    memory: { sharing: 'owner' },
    inboundAccess: {
      blockedUsers: [],
      privateUsers: [],
      groups: ['fictional-a', 'fictional-b'].map((id) => ({ ...account, id })),
    },
    files: { enabled: false },
  }
  return (chat, level) => chatToolsFor({ config, hub, where: { chat, level } })
}

function searchTool(builder, chat, level) {
  const tool = builder(chat, level).find((t) => t.name === 'aura-tool-search_chatlog')
  assert.ok(tool, '应该注册聊天流水搜索工具')
  return tool
}

registerHistoryTests({ searchBuilder, searchTool, log })

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7XWZ8AAAAASUVORK5CYII=',
  'base64',
)
const imageConfig = {
  enabled: true,
  provider: 'openai',
  baseUrl: 'https://images.example.invalid/v1',
  apiKey: 'fictional-api-key',
  model: 'fictional-image-model',
  size: '1024x1024',
  stylePrompt: '',
}
const imageGen = () =>
  createImageGen({ getConfig: () => ({ imageGen: imageConfig }), log, local: null })

test('OpenAI 生图：response_format 被拒后去掉该参数重试并收到图片', async () => {
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    calls.push({ url, method: options.method, body: JSON.parse(options.body) })
    if (calls.length === 1)
      return {
        ok: false,
        status: 400,
        json: async () => ({ error: { message: "Unknown parameter: 'response_format'" } }),
      }
    if (calls.length === 2)
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ b64_json: PNG.toString('base64') }] }),
      }
    throw new Error('不应再重试')
  }
  const gen = imageGen()
  try {
    assert.deepEqual(await gen.generate('一颗虚构的星星'), PNG)
    assert.equal(calls.length, 2)
    assert.equal(calls[0].url, 'https://images.example.invalid/v1/images/generations')
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[1].method, 'POST')
    assert.equal(calls[0].body.response_format, 'b64_json')
    assert.equal(Object.hasOwn(calls[1].body, 'response_format'), false)
    const { response_format, ...remaining } = calls[0].body
    assert.deepEqual(calls[1].body, remaining, '重试保留其他生图参数')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('OpenAI 生图：普通 400 原样报错，不重试', async () => {
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) })
    if (calls.length > 1) throw new Error('不应重试')
    return {
      ok: false,
      status: 400,
      json: async () => ({ error: { message: '虚构的 API key 无效' } }),
    }
  }
  const gen = imageGen()
  try {
    await assert.rejects(() => gen.generate('一颗虚构的星星'), /虚构的 API key 无效/)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].body.response_format, 'b64_json')
  } finally {
    globalThis.fetch = originalFetch
  }
})

const modelConfig = { model: { provider: 'fictional-provider', model: 'fictional-model' } }

function fakeModel({ alwaysEmpty = false } = {}) {
  const calls = []
  const dsh = {
    llm: {
      async *stream(params) {
        calls.push({ ...params })
        if (calls.length > 2) throw new Error('空回复最多重试一次')
        if (calls.length === 1 || alwaysEmpty) {
          yield { type: 'text-delta', text: ' \n ' }
        } else {
          yield { type: 'text-delta', text: '虚构的' }
          yield { type: 'text-delta', text: '回答' }
        }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
    },
  }
  return { dsh, calls }
}

for (const [first, second] of [
  [700, 2100],
  [1500, 4000],
]) {
  test(`模型空回复：${first} token 重试时扩大到 ${second}`, async () => {
    const { dsh, calls } = fakeModel()
    const text = await askModel(dsh, {
      cfg: modelConfig,
      text: '虚构的问题',
      maxTokens: first,
      reasoningEffort: '',
    })
    assert.equal(text, '虚构的回答')
    assert.equal(calls.length, 2)
    assert.deepEqual(
      calls.map((c) => c.maxTokens),
      [first, second],
    )
  })
}

test('模型一直没有正文：只调用两次并返回空字符串', async () => {
  const { dsh, calls } = fakeModel({ alwaysEmpty: true })
  const text = await askModel(dsh, {
    cfg: modelConfig,
    text: '虚构的问题',
    maxTokens: 600,
    reasoningEffort: '',
  })
  assert.equal(text, '')
  assert.equal(calls.length, 2)
  assert.deepEqual(
    calls.map((c) => c.maxTokens),
    [600, 1800],
  )
})

test('桌宠行为回执只留 3 天，别的记忆不受影响（#138）', async () => {
  const { shouldForget } = await import('../helpers/memory-engine.js')
  const now = Date.now()
  const day = 86400_000
  assert.equal(shouldForget({ source: 'pet', at: now - 2 * day }, now), false)
  assert.equal(shouldForget({ source: 'pet', at: now - 4 * day }, now), true)
  assert.equal(shouldForget({ source: 'self', at: now - 400 * day }, now), false)
})

test('心情基线可配，衰减往基线靠（#139）', async () => {
  const { decayed } = await import('../../packages/modules/mood/state.ts')
  assert.equal(Math.round(decayed(100, 0, 1, 100 * 3600_000, 40)), 40)
  assert.equal(Math.round(decayed(100, 0, 1, 100 * 3600_000)), 60)
})

test('聊天流水保留和新开关的配置规范化（#140 #141 #142 #143）', async () => {
  const { normalize } = await import('../../src/core/config/index.ts')
  const d = normalize({})
  assert.equal(d.memory.keepChatlogDays, 7)
  assert.equal(
    normalize({ memory: { keepChatlogDays: 0 } }).memory.keepChatlogDays,
    7,
    '老配置的默认值',
  )
  assert.equal(
    normalize({ memory: { keepChatlogDays: 0, keepChatlogSet: true } }).memory.keepChatlogDays,
    0,
    '面板里选的 0 要算数',
  )
  assert.equal(d.memory.mergeGroups, false)
  assert.equal(d.chat.seedHistory, true)
  assert.equal(d.group.ignoreAtOthers, false)
  assert.equal(normalize({ memory: { keepChatlogDays: -9 } }).memory.keepChatlogDays, -1)
  assert.equal(normalize({ chat: { seedHistoryCount: 999 } }).chat.seedHistoryCount, 999)
})

test('@ 了别人时不算叫她，但只在开关打开时生效（#143）', async () => {
  const { decideGroupReply } = await import('../../src/chat/policy/rules/group.ts')
  const { parseMessageEvent } = await import(
    '../../packages/adapters/qq/onebot-v11/src/message/parse.ts'
  )
  const m = parseMessageEvent(
    {
      message_type: 'group',
      group_id: 1,
      user_id: 2,
      message: [
        { type: 'at', data: { qq: '3' } },
        { type: 'text', data: { text: ' 问问大肥鱼' } },
      ],
    },
    '9',
  )
  assert.equal(m.atOthers, true)
  const atIds = m.atTargets.map((target) => target.qq)
  const called = groupScene({ text: m.text, atIds, called: true })
  const addressedElsewhere = groupScene({ text: m.text, atIds })
  assert.equal(decideGroupReply({ scene: called }).mode, 'must')
  assert.equal(decideGroupReply({ scene: addressedElsewhere }).reply, false)
})

const privateChat = { kind: 'private', userId: '7', chatId: 'private:7#qq/adapter-onebot' }
const currentGroup = { kind: 'group', groupId: '100', chatId: 'group:100#qq/adapter-onebot' }

function historyTool({ mode = 'owner', chat = currentGroup, rows = [] } = {}) {
  const scope = { platform: 'qq', botId: 'adapter-onebot' }
  const config = {
    files: { enabled: false },
    memory: { sharing: mode },
    owners: [{ ...scope, userId: '7' }],
    inboundAccess: {
      blockedUsers: [],
      privateUsers: [],
      groups: ['100', '200', '300'].map((id) => ({ ...scope, id })),
    },
  }
  const record = (id, mid) => ({
    chatId: `group:${id}#qq/adapter-onebot`,
    mid,
    text: `群 ${id} 的记录`,
    who: '群友',
    t: Date.now(),
    selfId: '1',
    personaId: 'demo',
  })
  const records = [
    record('200', '12'),
    record('300', '13'),
    ...rows.map((row) => ({ ...record('200', '14'), ...row })),
  ]
  const hub = {
    personaOf: () => 'demo',
    chatLogDays: () => ['today'],
    chatLogOf: () => records,
    filterHistory: (_room, messages) => messages,
  }
  const calls = []
  const bot = {
    selfId: '1',
    getGuildList: () => [
      { id: '200', name: '游戏群' },
      { id: '300', name: '游戏二群' },
    ],
    getMessageList: async (id, options) => {
      calls.push([id, options])
      return [{ id: '11', userName: '群友', content: '当前会话' }]
    },
  }
  const tool = chatToolsFor({ config, hub, bot, where: { chat } }).find(
    (t) => t.name === 'aura-tool-chat_history',
  )
  return { tool, calls }
}

test('关闭记忆共享时隐藏跨群参数并拒绝显式跨群读取', async () => {
  const { tool, calls } = historyTool({ mode: 'off', chat: privateChat })
  assert.doesNotMatch(JSON.stringify(tool), /想看白名单/)
  assert.equal((await tool.execute({ group: '200' })).ok, false)
  assert.equal(calls.length, 0)
})

test('主人共享模式拒绝从群会话跨群读取', async () => {
  assert.equal((await historyTool({ mode: 'owner' }).tool.execute({ group: '200' })).ok, false)
})

test('主人私聊可读同人格同账号最近一天内的群流水', async () => {
  const rows = [
    { selfId: '2' },
    { personaId: 'other' },
    { kind: 'seen' },
    { t: Date.now() - 90000000 },
    { forgottenAt: 1 },
  ].map((row) => ({ ...row, text: '不可共享' }))
  const { tool, calls } = historyTool({ mode: 'owner', chat: privateChat, rows })
  const out = await tool.execute({ group: '200' })
  assert.equal(out.ok, true)
  assert.match(out.message, /群 200 的记录/)
  assert.doesNotMatch(out.message, /不可共享/)
  assert.equal(calls.length, 0)
})

test('非主人私聊无法读取其他群的流水', async () => {
  const chat = { kind: 'private', userId: '8', chatId: 'private:8#qq/adapter-onebot' }
  assert.equal((await historyTool({ chat }).tool.execute({ group: '200' })).ok, false)
})

test('群共享按授权群和消息锚点分页', async () => {
  const { tool } = historyTool({ chat: privateChat, rows: [{ mid: '15', text: '较新消息' }] })
  const page = await tool.execute({ group: '200', before: '15' })
  assert.equal(page.ok, true)
  assert.match(page.message, /群 200 的记录/)
  assert.doesNotMatch(page.message, /较新消息/)
  assert.equal((await tool.execute({ group: '200', before: '12345' })).ok, false)
  assert.equal((await tool.execute({ group: '999' })).ok, false)
})

test('群名有歧义时仅主人私聊展示匹配名单', async () => {
  const { tool } = historyTool({ chat: privateChat })
  assert.match((await tool.execute({ group: '二群' })).message, /群 300 的记录/)
  assert.match((await tool.execute({ group: '游戏' })).message, /好几个群/)
  const guest = await historyTool().tool.execute({ group: '游戏' })
  assert.equal(guest.ok, false)
  assert.doesNotMatch(guest.message, /游戏群/)
})

test('读取当前会话直接调用机器人的消息历史接口', async () => {
  const { tool, calls } = historyTool({ mode: 'off' })
  const out = await tool.execute({})
  assert.equal(out.ok, true)
  assert.match(out.message, /当前会话/)
  assert.equal(calls[0][0], '100')
  assert.equal(calls[0][1].channelType, 'group')
})
