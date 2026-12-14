import { resolveTurnTool } from '../../src/core/llm/tool-turn.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stickerTools } from '../../packages/modules/stickers/tools.ts'
import { normalize } from '../../src/core/config/index.ts'
import { stickerBot, stickerTarget } from '../helpers/stickers.js'

const owner = 'owner'
const bot = stickerBot('sender', { platform: 'testing', id: 'first' })
const chat = { kind: 'private', userId: owner, chatId: 'private:owner#testing/first' }

function image(width, height, options = {}) {
  const png = Buffer.alloc(96)
  png[0] = 0x89
  png.write('PNG', 1)
  png[7] = 10
  png.writeUInt32BE(width, 16)
  png.writeUInt32BE(height, 20)
  return {
    userId: owner,
    messageId: 'latest',
    sticker: true,
    element: { type: 'image', attrs: { src: 'data:image/png;base64,' + png.toString('base64') } },
    ...options,
  }
}

function fixture(images, { isOwner = true, platformSource, items = [] } = {}) {
  const saved = []
  const config = normalize({
    owners: [{ platform: bot.platform, botId: bot.id, userId: owner }],
    stickers: { enabled: true, collect: true, fromPrivate: true, collectWho: 'owner' },
  })
  const store = {
    available: () => items,
    library: () => ({ items }),
    addFromBuffer: async (buf, item) => {
      saved.push(buf)
      return { ok: true, item }
    },
  }
  let build
  stickerTools(
    {
      root: { config },
      chat: { recentImages: () => images },
      bots: { get: () => bot },
      turnFromOwner: () => isOwner,
      services: { get: () => undefined },
      tool: (factory) => {
        build = factory
      },
      get: () => null,
    },
    { pick: () => bot, of: () => store, live: () => true, source: () => platformSource },
  )
  const tools = build({ chat, target: stickerTarget(chat, bot), level: 'full', sessionId: 's' })
  return {
    tools,
    run: (args, name = 'save_sticker') => resolveTurnTool(tools, name).execute(args),
    saved,
  }
}

test('表情按最后一条消息的编号选择，不跨到旧消息或其他发送人的表情', async () => {
  const f = fixture([
    image(100, 100, { messageId: 'previous' }),
    image(310, 224),
    image(200, 200, { userId: 'guest' }),
  ])
  assert.equal((await f.run({ index: 1, name: '表情' })).ok, true)
  assert.equal((await f.run({ index: 2 })).ok, false)
  assert.equal((await f.run({ index: 3 })).ok, false)
  assert.equal(f.saved.length, 1)
  assert.equal(f.saved[0].readUInt32BE(16), 310)
})

test('普通图片须显式选择，过滤过宽和过大的图像', async () => {
  for (const [w, h, expected] of [
    [1024, 1024, true],
    [1024, 320, false],
    [1500, 1500, false],
  ]) {
    const f = fixture([image(w, h, { sticker: false })])
    assert.equal((await f.run({ index: 1 })).ok, false)
    assert.equal((await f.run({ latest_image: true })).ok, expected)
    assert.equal(f.saved.length, Number(expected))
  }
})

test('访客可按标签查询当前库，工具清单仅公开一个收藏入口', async () => {
  const items = [
    { name: '猫猫', tags: ['开心'] },
    { name: '兔子', tags: [] },
  ]
  const f = fixture([], { isOwner: false, items })
  assert.deepEqual(
    f.tools.map((t) => t.name),
    ['aura-tool-send_sticker', 'aura-tool-list_stickers', 'aura-tool-sticker_detail', 'aura-tool-save_sticker'],
  )
  const result = await f.run({ query: '开心' }, 'list_stickers')
  assert.deepEqual(result.items, [items[0]])
  assert.equal(result.count, 2)
  assert.deepEqual((await f.run({ query: '兔' }, 'list_stickers')).items, [items[1]])
})

test('旧收藏名保留默认选表情，新入口按同一编号可得到相同的图片', async () => {
  const f = fixture([image(300, 300), image(600, 400, { sticker: false })])
  assert.equal((await f.run({}, 'collect_sticker')).ok, true)
  assert.equal((await f.run({ index: 1 })).ok, true)
  assert.equal((await f.run({})).ok, true)
  assert.deepEqual(
    f.saved.map((b) => b.readUInt32BE(16)),
    [300, 300, 600],
  )
})

test('主人传入网址或文件路径时不会读取地址，也不会改存最近的图', async () => {
  const f = fixture([image(300, 300)])
  for (const tool of ['save_sticker', 'collect_sticker']) {
    for (const args of [
      { source: 'https://example.test/image.png' },
      { url: 'http://127.0.0.1/a' },
      { path: 'local.png' },
      { painting: '../local.png' },
    ])
      assert.equal((await f.run(args, tool)).ok, false)
  }
  assert.equal(f.saved.length, 0)
})

test('两个开心表情按画面主体查出具体 ID，详情默认只读取索引', async () => {
  const items = [
    { md5: 'one', subject: '哆啦A梦', category: '开心', description: '蓝猫举起双手' },
    { md5: 'two', subject: '柴犬', category: '开心', description: '柴犬摇尾巴' },
  ]
  const f = fixture([], { items })
  const found = await f.run({ query: '哆啦A梦' }, 'list_stickers')
  assert.deepEqual(found.items.map((it) => it.id), ['one'])
  assert.match((await f.run({ id: 'one' }, 'sticker_detail')).message, /蓝猫举起双手/)
  assert.equal((await f.run({ id: 'other' }, 'sticker_detail')).ok, false)
})
