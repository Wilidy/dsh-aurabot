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

function fixture(images, { isOwner = true, platformSource, items = [], settings = {}, group = false } = {}) {
  const saved = []
  const options = []
  const config = normalize({
    owners: [{ platform: bot.platform, botId: bot.id, userId: owner }],
    stickers: { enabled: true, collect: true, fromPrivate: true, collectWho: 'owner', ...settings },
  })
  const store = {
    available: () => items,
    library: () => ({ items }),
    addFromBuffer: async (buf, item) => {
      saved.push(buf)
      options.push(item)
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
      services: { get: () => ({ level: ({ id }) => id === owner ? 5 : 1 }) },
      tool: (factory) => {
        build = factory
      },
      get: () => null,
    },
    { pick: () => bot, of: () => store, live: () => true, source: () => platformSource },
  )
  const room = group ? { kind: 'group', groupId: 'g', chatId: 'group:g#testing/first' } : chat
  const tools = build({ chat: room, target: stickerTarget(room, bot), level: 'full', sessionId: 's' })
  return {
    tools,
    run: (args, name = 'save_sticker') => resolveTurnTool(tools, name).execute(args),
    saved,
    options,
    config,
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

test('#829 主人指定普通图保留原始字节，旧选择器和省略选择器均不再限制比例或像素', async () => {
  for (const [w, h] of [
    [1024, 1024],
    [2374, 584],
    [1080, 1080],
  ]) {
    const row = image(w, h, { sticker: false })
    const f = fixture([row], { settings: { collect: false } })
    assert.equal((await f.run({ index: 1 })).ok, false)
    for (const args of [{}, { latest_image: true }, { image_no: 1 }]) {
      const result = await f.run(args)
      assert.equal(result.ok, true, result.message)
      assert.deepEqual(f.saved.at(-1), Buffer.from(row.element.attrs.src.split(',')[1], 'base64'))
      assert.equal(f.options.at(-1).upload, false)
    }
  }
})

test('#829 普通图从后向前单独编号，穿插的表情不算，来源受限或超界时不换图', async () => {
  const f = fixture([
    image(200, 120, { sticker: false, messageId: 'A' }),
    image(100, 100, { messageId: 'emoji' }),
    image(310, 90, { sticker: false, messageId: 'B' }),
  ])
  assert.equal((await f.run({ image_no: 2 })).ok, true)
  assert.equal((await f.run({ image_no: 1 })).ok, true)
  assert.deepEqual(f.saved.map(b => b.readUInt32BE(16)), [200, 310])
  assert.match((await f.run({ image_no: 3 })).message, /普通图.*2|2.*普通图/)
  for (const args of [{ image_no: 0 }, { image_no: -2 }, { image_no: 1.2 }, { image_no: '1' },
    { image_no: 1, index: 1 }, { image_no: 2, latest_image: true }, { image_no: 1, painting: '#1' },
    { square: 'false' }, { auto_pick: 1 }, { square: true, index: 1 }])
    assert.equal((await f.run(args)).ok, false)
  assert.equal(f.saved.length, 2)
  const denied = fixture([
    image(200, 120, { sticker: false }),
    image(110, 120, { sticker: false, userId: 'other' }),
  ])
  assert.match((await denied.run({ image_no: 1 })).message, /来源/)
  assert.equal(denied.saved.length, 0)
  const guest = fixture([image(140, 190, { sticker: false })], {
    isOwner: false, settings: { collectWho: 'all' },
  })
  for (const args of [{}, { image_no: 1 }, { latest_image: true }]) {
    assert.equal((await guest.run(args)).ok, false)
  }
  assert.equal(guest.saved.length, 0)
})

test('#829 普通图下载后复查来源、权限和有效期，不从变动后的队列重新选图', async () => {
  for (const action of ['撤回', '改变权限', '新图到达']) {
    const images = [image(113, 190, { sticker: false, messageId: 'a' })]
    const pending = Promise.withResolvers()
    const f = fixture(images, { platformSource: { active: () => true, read: () => pending.promise } })
    const saving = f.run({ image_no: 1 })
    const first = Buffer.from(images[0].element.attrs.src.split(',')[1], 'base64')
    if (action === '撤回') images.splice(0)
    if (action === '改变权限') f.config.stickers.fromPrivate = false
    images.push(image(200, 120, { sticker: false, messageId: 'b' }))
    pending.resolve(first)
    const result = await saving
    assert.equal(result.ok, action === '新图到达', result.message)
    assert.deepEqual(f.saved, result.ok ? [first] : [])
    if (action === '撤回') assert.match(result.message, /失效|撤回/)
  }
})

test('#829 群聊含普通图时省略选择器就锁定最近一张，来源不允许时不能改存更早的主人图', async () => {
  for (const sticker of [false, true]) {
    const images = [
      image(203, 70, { messageId: 'A', sticker: false }),
      image(82, 82, { messageId: 'emoji' }),
      image(171, 98, { messageId: 'B', sticker, userId: 'guest' }),
    ]
    const onlyOwner = fixture(images, { group: true })
    const denied = await onlyOwner.run({})
    assert.equal(denied.ok, false)
    assert.match(denied.message, /来源/)
    assert.equal(onlyOwner.saved.length, 0)
    const all = fixture(images, { group: true, settings: { collectWho: 'all' } })
    assert.equal((await all.run({})).ok, true)
    assert.equal(all.saved[0].readUInt32BE(16), 171)
    assert.equal((await all.run({ image_no: 1 })).ok, true)
    assert.equal(all.saved[1].readUInt32BE(16), sticker ? 203 : 171)
  }
})

test('#829 纯表情群聊仍优先主人，旧收藏入口和 index 继续只找最近一条表情消息', async () => {
  const f = fixture([
    image(130, 130, { messageId: 'owner' }),
    image(250, 250, { messageId: 'other', userId: 'guest' }),
  ], { group: true, settings: { collectWho: 'all' } })
  assert.equal((await f.run({})).ok, true)
  assert.equal((await f.run({}, 'collect_sticker')).ok, true)
  assert.equal((await f.run({ index: 1 })).ok, true)
  assert.deepEqual(f.saved.map(bytes => bytes.readUInt32BE(16)), [130, 250, 250])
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
