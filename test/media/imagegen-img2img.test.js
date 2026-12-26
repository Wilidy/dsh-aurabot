import { registerReferencesTests } from './imagegen-img2img-references.cases.js'
import { registerSelectionTests } from './imagegen-img2img-selection.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createImageGen, resolveDrawImage } from '../../packages/modules/imagegen/engine.ts'
import { createHub } from '../helpers/hub.js'
import { normalize } from '../../src/core/config/index.ts'
import { apply as installImageGen } from '../../packages/modules/imagegen/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'
import { hostCtx } from '../helpers/chat-facade.js'

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64),
])
const OTHER = Buffer.from(PNG)
OTHER[40] = 1
const b64 = PNG.toString('base64')
const log = { info() {}, warn() {}, debug() {}, error() {} }
const OWNER = '10000001',
  BOT = '20000002'
const privateChat = { kind: 'private', chatId: `private:${OWNER}#qq/adapter-onebot`, userId: OWNER }
const groupChat = { kind: 'group', chatId: 'group:123#qq/adapter-onebot', groupId: '123' }
const unsupported = { message: '这个生图服务不支持参考图' }
const config = (extra = {}) =>
  normalize({
    imageGen: {
      enabled: true,
      baseUrl: 'https://image.example/v1',
      apiKey: 'key',
      model: 'image-test',
      stylePrompt: '水彩',
      ...extra,
    },
  })
const result = () => new Response(JSON.stringify({ data: [{ b64_json: b64 }] }))
function sandbox(t) {
  const previous = process.env.AURABOT_DATA_DIR
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-img2img-'))
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return dir
}

registerReferencesTests({ config, log, result, PNG, unsupported, b64, sandbox, privateChat })

function mediaHub(t) {
  sandbox(t)
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    enabled: false,
    titleFilter: { enabled: false },
    stickers: { collect: false },
    inboundAccess: {
      privateUsers: ['10000002'].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
      groups: ['123'].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
    },
  })
  const hub = createHub({ dsh: {}, getConfig: () => cfg, log, onebot: {}, stickers: {} })
  t.after(() => hub.dispose())
  return hub
}
const send = (hub, buf, user = OWNER, group = '') =>
  hub.onMessage({
    message_type: group ? 'group' : 'private',
    self_id: BOT,
    user_id: user,
    sender: { nickname: '测试' },
    ...(group ? { group_id: group } : {}),
    message_id: 1,
    message: [{ type: 'image', data: { file: 'base64://' + buf.toString('base64') } }],
  })

test('last 复用 hub 最近图片：群 / 私聊隔离，取当前聊天最新一张，不限定主人', async (t) => {
  const hub = mediaHub(t)
  await send(hub, PNG)
  await send(hub, PNG, OWNER, '123')
  await send(hub, OTHER, '10000002', '123')
  assert.deepEqual(await resolveDrawImage('last', { hub, chat: privateChat }), PNG)
  assert.deepEqual(await resolveDrawImage('对方最近发的图', { hub, chat: groupChat }), OTHER)
  await assert.rejects(
    resolveDrawImage('last', { hub, chat: { chatId: 'group:999#qq/adapter-onebot' } }),
    /没有收到图片/,
  )
})

test('last 保留同一条消息中照片 / 表情的先后顺序，不把更早的照片当最后一张', async (t) => {
  const hub = mediaHub(t)
  await hub.onMessage({
    message_type: 'private',
    self_id: BOT,
    user_id: OWNER,
    sender: { nickname: '测试' },
    message_id: 2,
    message: [
      { type: 'image', data: { file: 'base64://' + b64 } },
      { type: 'image', data: { file: 'base64://' + OTHER.toString('base64'), sub_type: 1 } },
    ],
  })
  assert.deepEqual(await hub.referenceImage(privateChat), OTHER)
})

test('last 沿用 30 分钟有效期，取不到图就报错', async (t) => {
  const hub = mediaHub(t)
  let now = 1_800_000_000_000
  t.mock.method(Date, 'now', () => now)
  await send(hub, PNG)
  now += 30 * 60_000
  await assert.rejects(
    resolveDrawImage('last', { hub, chat: privateChat }),
    /最近半小时没有收到图片/,
  )
})

test('quote 复用 hub 引用解析缓存，按聊天隔离，支持私聊并保留短期有效期', async (t) => {
  sandbox(t)
  let now = 1_800_000_000_000,
    gets = 0
  t.mock.method(Date, 'now', () => now)
  const cfg = normalize({
    enabled: true,
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    merge: { enabled: true, waitSec: 3600, maxSec: 3600 },
    titleFilter: { enabled: false },
    stickers: { collect: false },
    inboundAccess: {
      groups: ['123', '456'].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
    },
  })
  const hub = createHub({
    dsh: {},
    getConfig: () => cfg,
    log,
    stickers: {},
    hooks: { groupDecide: () => ({ reply: false }) },
    onebot: {
      call: async (action) => {
        assert.equal(action, 'get_msg')
        gets++
        return {
          message_id: '42',
          message_type: gets < 3 ? 'group' : 'private',
          group_id: gets === 1 ? '123' : gets === 2 ? '456' : undefined,
          user_id: OWNER,
          sender: { user_id: OWNER },
          message: [
            {
              type: 'image',
              data: { file: 'base64://' + (gets === 2 ? OTHER : PNG).toString('base64') },
            },
          ],
        }
      },
    },
  })
  t.after(() => hub.dispose())
  const quote = (group = '', id = '42') =>
    hub.onMessage({
      message_type: group ? 'group' : 'private',
      self_id: BOT,
      user_id: OWNER,
      sender: { nickname: '测试' },
      ...(group ? { group_id: group } : {}),
      message_id: '99',
      message: [
        { type: 'reply', data: { id } },
        { type: 'text', data: { text: '参考引用的图' } },
      ],
    })
  await quote('123')
  await quote('456')
  assert.equal(gets, 2)
  assert.deepEqual(await hub.referenceImage(groupChat, 'quote'), PNG)
  assert.deepEqual(
    await hub.referenceImage({ chatId: 'group:456#qq/adapter-onebot' }, 'quote'),
    OTHER,
  )
  await assert.rejects(hub.referenceImage(privateChat, 'quote'), /没有可用的引用图片/)
  await quote()
  assert.deepEqual(await hub.referenceImage(privateChat, 'quote'), PNG)
  assert.equal(gets, 3)
  assert.deepEqual(
    hub.recentMedia(privateChat.chatId),
    [],
    '引用图仍放原有引用缓存，不另存一份最近媒体',
  )
  now += 30 * 60_000
  await assert.rejects(hub.referenceImage(privateChat, 'quote'), /没有可用的引用图片/)
})

function drawTool(cfg, overrides = {}) {
  let build
  const generated = [],
    sent = [],
    events = [],
    references = [],
    prompts = []
  const hub = {
    turnSendersAllOwner: () => true,
    sendText: async () => ({ message_id: 1 }),
    referenceImage: async (chat, source) => {
      references.push({ chat, source })
      return PNG
    },
    sendSegments: async (...args) => {
      sent.push(args)
      return { message_id: 1 }
    },
    canSeeImages: async () => false,
    ...overrides,
  }
  installImageGen({
    root: { config: cfg, read: () => cfg },
    logger: log,
    harness: {},
    effect() {},
    provide() {},
    prompt() {},
    lazy: () => ({ addEvent: (event) => events.push(event) }),
    server: { get() {}, post() {} },
    on: (event, fn) => {
      if (event === 'prompt') prompts.push(fn)
    },
    tool: (fn) => {
      build = fn
    },
    ...hostCtx({
      hub,
      local: {
        active: () => true,
        call: async (slot, args) => {
          generated.push({ slot, args })
          return OTHER
        },
      },
    }),
  })
  return {
    tool: build({
      target: { platform: 'qq', botId: 'adapter-onebot', type: 'private', id: privateChat.userId },
      chat: privateChat,
      sessionId: 'img-test',
    }),
    generated,
    sent,
    events,
    references,
    prompt: (content, chat) =>
      prompts.reduce(
        (out, fn) =>
          fn(out, {
            chat,
            target: {
              platform: 'qq',
              botId: 'adapter-onebot',
              type: chat.kind,
              id: chat.groupId ?? chat.userId,
            },
            sessionId: 'img-test',
          }),
        content,
      ),
  }
}

registerSelectionTests({ sandbox, config, drawTool, privateChat, b64, OTHER, OWNER, log, PNG, groupChat })

const sendReference = (hub, mid, buffers, user = OWNER, group = '123') =>
  hub.onMessage({
    message_type: group ? 'group' : 'private',
    self_id: BOT,
    user_id: user,
    sender: { nickname: '测试' },
    ...(group ? { group_id: group } : {}),
    message_id: mid,
    message: buffers.map((buf, i) => ({
      type: 'image',
      data: { file: 'base64://' + buf.toString('base64'), sub_type: i ? 1 : 0 },
    })),
  })

test('msg 绑定具体消息图片；群友插图后仍取原图，last 保持旧语义', async (t) => {
  const hub = mediaHub(t)
  await sendReference(hub, '-101', [PNG])
  await sendReference(hub, '102', [OTHER], '10000002')
  assert.deepEqual(await resolveDrawImage('msg:-101:1', { hub, chat: groupChat }), PNG)
  assert.deepEqual(await resolveDrawImage('last', { hub, chat: groupChat }), OTHER)
  assert.deepEqual(await resolveDrawImage('msg:102:1', { hub, chat: groupChat }), OTHER)
  await assert.rejects(resolveDrawImage('msg:-101:1', { hub, chat: privateChat }), /不在当前聊天/)
  await assert.rejects(resolveDrawImage('msg:-101:2', { hub, chat: groupChat }), /指定图片/)
  await assert.rejects(resolveDrawImage('msg:999999:1', { hub, chat: groupChat }), /指定图片/)
})

test('msg 按原消息顺序区分照片与表情，失效后不回退到其他图片', async (t) => {
  const hub = mediaHub(t)
  let now = 1_800_000_000_000
  t.mock.method(Date, 'now', () => now)
  await sendReference(hub, '201', [PNG, OTHER])
  assert.deepEqual(await resolveDrawImage('msg:201:1', { hub, chat: groupChat }), PNG)
  assert.deepEqual(await resolveDrawImage('msg:201:2', { hub, chat: groupChat }), OTHER)
  now += 29 * 60_000
  await sendReference(hub, '202', [OTHER])
  now += 60_000
  await assert.rejects(resolveDrawImage('msg:201:1', { hub, chat: groupChat }), /已过期/)
  assert.deepEqual(await resolveDrawImage('last', { hub, chat: groupChat }), OTHER)
  await sendReference(hub, '203', [PNG])
  for (let i = 0; i < 6; i++) await sendReference(hub, String(300 + i), [OTHER])
  await assert.rejects(resolveDrawImage('msg:203:1', { hub, chat: groupChat }), /缓存淘汰/)
})

test('msg 随原缓存恢复；旧格式缓存仍支持 last，不凭空补编号', async (t) => {
  const hub = mediaHub(t)
  await sendReference(hub, '401', [PNG, OTHER])
  hub.dispose()
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    enabled: false,
    inboundAccess: {
      groups: ['123'].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
    },
  })
  const restored = createHub({ dsh: {}, getConfig: () => cfg, log, onebot: {}, stickers: {} })
  t.after(() => restored.dispose())
  assert.deepEqual(await resolveDrawImage('msg:401:1', { hub: restored, chat: groupChat }), PNG)
  assert.deepEqual(await resolveDrawImage('msg:401:2', { hub: restored, chat: groupChat }), OTHER)
  restored.dispose()
  const file = join(
    process.env.AURABOT_DATA_DIR,
    'bots',
    'qq-adapter-onebot',
    'media',
    BOT,
    'recent-media.json',
  )
  const legacy = JSON.parse(readFileSync(file, 'utf8'))
  for (const item of legacy[groupChat.chatId]) {
    delete item.messageId
    delete item.imageIndex
  }
  writeFileSync(file, JSON.stringify(legacy))
  const old = createHub({ dsh: {}, getConfig: () => cfg, log, onebot: {}, stickers: {} })
  t.after(() => old.dispose())
  assert.deepEqual(await resolveDrawImage('last', { hub: old, chat: groupChat }), OTHER)
  await assert.rejects(resolveDrawImage('msg:401:1', { hub: old, chat: groupChat }), /指定图片/)
})

test('精确图片编号沿用权限、发送和存图流程，不获权不读图', async (t) => {
  sandbox(t)
  const allowed = drawTool(config())
  const result = await allowed.tool.execute({ prompt: '改这张图', image: 'msg:-501:2' })
  assert.equal(result.ok, true, result.message)
  assert.deepEqual(allowed.references, [{ chat: privateChat, source: 'msg:-501:2' }])
  let owner = true
  const denied = drawTool(config(), { turnSendersAllOwner: () => owner })
  owner = false
  assert.equal((await denied.tool.execute({ prompt: '改图', image: 'msg:-501:2' })).ok, false)
  assert.equal(denied.references.length + denied.generated.length, 0)
})

test('标签紧贴对应图片，发送者/编号只进入新消息，未知来源不误标', (t) => {
  sandbox(t)
  const recent = [
    { messageId: '-601', imageIndex: 1, userId: OWNER },
    { messageId: '602', imageIndex: 1, userId: '10000002' },
  ]
  const s = drawTool(config(), { recentMedia: () => recent })
  const original = [
    { type: 'text', text: '主人要求二次元化，群友随后发了无关图' },
    { type: 'image', name: 'qqref-602-1', data: 'other' },
    { type: 'image', name: 'qqref--601-1', data: 'target' },
    { type: 'image', name: 'qq-602-1', data: 'forwarded-without-binding' },
  ]
  const out = s.prompt(original, groupChat)
  assert.equal(out[0], original[0])
  assert.equal(out[1].text, '【聊天图片 msg:602:1，发送者 QQ 10000002】')
  assert.equal(out[2], original[1])
  assert.equal(out[3].text, `【聊天图片 msg:-601:1，发送者 QQ ${OWNER}】`)
  assert.equal(out[4], original[2])
  assert.equal(out[5], original[3], '未绑定的合并转发图不借用同名附件编号')
  assert.equal(original.length, 4)
  const description = s.tool.description,
    parameters = JSON.stringify(s.tool.parameters)
  recent.push({ messageId: '603', imageIndex: 1, userId: '10000003' })
  s.prompt([{ type: 'image', name: 'qqref-603-1' }], groupChat)
  assert.equal(s.tool.description, description)
  assert.equal(JSON.stringify(s.tool.parameters), parameters)
})

test('构图：OpenAI 兼容接口用真实尺寸（1024x1536 / 1536x1024）', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) })
    return new Response(JSON.stringify({ data: [{ b64_json: b64 }] }), { status: 200 })
  }
  const cfg = normalize({
    imageGen: {
      enabled: true,
      provider: 'openai',
      baseUrl: 'https://api.example.com/v1',
      model: 'img-1',
      size: '1024x1024',
    },
  })
  const gen = createImageGen({ getConfig: () => cfg, log, fetchImpl })
  await gen.generate('猫', { shape: 'portrait' })
  assert.equal(seen[0].body.size, '1024x1536')
  await gen.generate('猫', { shape: 'landscape' })
  assert.equal(seen[1].body.size, '1536x1024')
  await gen.generate('猫')
  assert.equal(seen[2].body.size, '1024x1024', '没指定就用面板的兜底尺寸')
})
