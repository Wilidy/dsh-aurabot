import { resolveTurnTool } from '../../src/core/llm/tool-turn.ts'

import { test, before } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Agent } from 'undici'
import { stickerSource } from '../../packages/adapters/qq/onebot-v11/src/stickers.ts'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostCtx } from '../helpers/chat-facade.js'
import { stickerCtx, stickerTarget } from '../helpers/stickers.js'

process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'aurabot-sticker-size-'))

let stickersModule
let fileLimitBytes
let PANEL_UPLOAD_MAX_BYTES
let fetchImage
let formatBytes

before(async () => {
  stickersModule = await import('../../packages/modules/stickers/index.ts')
  ;({ fileLimitBytes } = await import('../../src/core/message/media/limits.ts'))
  ;({ PANEL_UPLOAD_MAX_BYTES } = await import('../../packages/modules/stickers/store.ts'))
  ;({ fetchImage, formatBytes } = await import('../../src/core/net/index.ts'))
})

const OWNER = '10000001'

function pngOf(bytes, salt = 0) {
  const b = Buffer.alloc(Math.max(64, bytes), salt)
  b[0] = 0x89
  b[1] = 0x50
  b[2] = 0x4e
  b[3] = 0x47
  b[7] = 0x0a
  b.writeUInt32BE(200, 16)
  b.writeUInt32BE(200, 20)
  return b
}

const segOf = (buf) => ({
  type: 'image',
  attrs: { src: 'data:image/png;base64,' + buf.toString('base64') },
})

function fixture({ authority = 5, recent = [], uploadBytes = 0, bots, source, providers } = {}) {
  const cfg = {
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    stickers: {
      enabled: true,
      collect: true,
      collectWho: 'owner',
      fromPrivate: true,
      fromGroups: true,
      caption: false,
      autoChance: 0,
      maxPerHour: 20,
      maxLibrary: 300,
    },
  }
  const routes = new Map()
  const builders = []
  const api = {
    ...stickerCtx(cfg),
    ...hostCtx({
      bots,
      hub: {
        turnSendersAllOwner: () => authority === 5,
        recentImages: () =>
          recent.map((entry) => ({ ...entry, element: entry.seg, sticker: entry.sticker ?? true })),
        stickerOf: () => recent[0]?.seg || null,
        sendSticker: async () => true,
      },
      onebot: { call: async () => ({}) },
      http: {
        body: async () =>
          uploadBytes ? { data: Buffer.alloc(uploadBytes, 1).toString('base64') } : {},
        query: () => ({}),
        send: () => {},
      },
    }),
    ...(source && { get: () => ({ capture: () => source }) }),
    ...(providers && { get: (key) => providers.get(key) }),
    root: { config: cfg, read: () => cfg },
    logger: { info() {}, warn() {}, debug() {} },
    harness: {},
    tool: (builder) => builders.push(builder),
    server: {
      query: (req) => req.query,
      get: (path, handler) => routes.set(path, handler),
      post: (path, handler) => routes.set(path, handler),
      body: async () => ({ data: Buffer.alloc(uploadBytes, 1).toString('base64') }),
    },
    rule: () => {},
  }
  const folder = mkdtempSync(join(tmpdir(), 'aurabot-sticker-instance-'))
  api.dataDir = (...parts) => join(folder, ...parts)
  const reminders = []
  let prompt
  api.on = (name, handler) => { if (name === 'prompt') prompt = handler }
  api.prompt = { append: (room, text) => reminders.push(text) }
  const store = stickersModule.apply(api)
  const available = (bot = api.bots.list()[0]) =>
    builders.flatMap((b) => {
      const chat = { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }
      return b({ chat, target: stickerTarget(chat, bot), level: 'full', sessionId: 'test', session: { authority, userId: OWNER }, actors: () => [OWNER] })
    })
  const tool = (name, bot) => resolveTurnTool(available(bot), name)
  const guidance = (content = [], extra = {}) => {
    reminders.length = 0
    prompt(content, { chat: { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }, ...extra })
    return reminders.join('\n')
  }
  return { cfg, store: store.of(api.bots.list()[0]), routes, tool, libraryOf: store.of, guidance }
}

test('#829 主动挑图的提示只在主人本轮发送普通图且功能开启时出现', () => {
  const image = { userId: OWNER, messageId: 'fresh', sticker: false, seg: segOf(pngOf(200)) }
  const f = fixture({ recent: [image] })
  const info = { senderId: OWNER, inputIds: ['fresh'] }
  const parts = [{ type: 'image' }]
  assert.doesNotMatch(f.guidance(parts, info), /auto_pick/)
  f.cfg.stickers.autoPickImages = true
  assert.match(f.guidance(parts, info), /auto_pick/)
  assert.doesNotMatch(f.guidance([], info), /auto_pick/)
  assert.doesNotMatch(f.guidance(parts, { ...info, inputIds: ['other'] }), /auto_pick/)
  assert.doesNotMatch(f.guidance(parts, { ...info, senderId: 'guest' }), /auto_pick/)
  image.sticker = true
  assert.doesNotMatch(f.guidance(parts, info), /auto_pick/)
})

test('空库仅保留收藏，首张入库后恢复提示和工具，删空后立即收起', async () => {
  const f = fixture()
  const check = (enabled) => {
    assert.ok(f.tool('save_sticker'))
    for (const name of ['list_stickers', 'send_sticker', 'sticker_detail'])
      assert.equal(Boolean(f.tool(name)), enabled, name)
    assert.equal(f.guidance().includes('<sticker id="素材ID"/>'), enabled)
    if (!enabled) assert.match(f.guidance(), /没有任何表情包可以发送/)
  }
  check(false)
  const { item } = await f.store.addFromBuffer(pngOf(99, 82), { name: '猫咪打招呼' })
  check(true)
  assert.ok(f.guidance().includes(item.md5))
  assert.ok(f.guidance().includes('猫咪打招呼'))
  f.cfg.stickers.enabled = false
  assert.equal(f.guidance(), '')
  assert.ok(!f.tool('send_sticker'))
  f.cfg.stickers.enabled = true
  await f.store.remove(item.md5)
  check(false)
})

test('不支持发图的会话仅保留收藏入口', async () => {
  const bot = {
    platform: 'qq',
    id: 'adapter-onebot',
    selfId: 'text-bot',
    status: 'online',
    supports: (cap) => cap === 'text',
  }
  const f = fixture({
    bots: { get: () => bot, list: () => [bot] },
    recent: [{ userId: OWNER, seg: segOf(pngOf(256, 8)) }],
  })
  assert.ok(!f.tool('send_sticker'))
  assert.ok(!f.tool('list_stickers'))
  assert.ok(!f.tool('sticker_detail'))
  assert.equal((await f.tool('save_sticker').execute({ name: '收藏图片' })).ok, true)
})

test('同一账号经过聊天层和插件视图后，已挂载的收藏工具仍可使用', async () => {
  const bot = {
    platform: 'qq',
    id: 'adapter-onebot',
    selfId: '123',
    status: 'online',
    supports: () => true,
  }
  let registered = new Proxy(bot, {})
  const bots = { get: () => registered, list: () => [registered] }
  const image = pngOf(256, 9)
  const f = fixture({ bots, recent: [{ userId: OWNER, seg: segOf(image) }] })
  const save = f.tool('save_sticker')
  f.libraryOf(bot)
  const saved = await save.execute({ name: '同一账号' })
  assert.equal(saved.ok, true, saved.message)
  assert.equal(f.libraryOf(bot), f.store)
  registered = new Proxy({ ...bot }, {})
  const again = await save.execute({ name: '同一账号' })
  assert.equal(again.ok, true, again.message)
  registered = new Proxy({ ...bot, selfId: '456' }, {})
  assert.equal((await save.execute({})).ok, false)
  assert.ok(f.libraryOf(registered).library().items.length > 0)
})

test('下载表情途中切换账号，收藏工具不能写入任何一个账号', async () => {
  const bot = {
    platform: 'qq',
    id: 'adapter-onebot',
    selfId: 'before',
    status: 'online',
    supports: () => true,
  }
  let registered = bot
  const download = Promise.withResolvers()
  const image = pngOf(256, 12)
  const f = fixture({
    bots: { get: () => registered, list: () => [registered] },
    recent: [{ userId: OWNER, seg: segOf(image) }],
    source: { selfId: bot.selfId, read: () => download.promise, active: () => true },
  })
  const pending = f.tool('collect_sticker').execute({ name: '换号测试' })
  registered = { ...bot, selfId: 'after' }
  download.resolve(image)
  assert.equal((await pending).ok, false)
  assert.equal(f.store.library().items.length, 0)
  assert.equal(f.libraryOf(registered).library().items.length, 0)
})

test('#332 超过 5MB 的表情也能存进库（以前卡在 5MB 硬上限）', async () => {
  const big = pngOf(7 * 1024 * 1024, 3)
  const f = fixture({ recent: [{ userId: OWNER, seg: segOf(big) }] })
  const r = await f.tool('save_sticker').execute({ name: '大动图' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(f.store.library().items.at(-1).bytes, big.length, '存下来的是原件，不是缩图')
})

test('#332 真的超限时，错误信息要说清多大、上限多少（不再只回「太大了」）', async () => {
  await assert.rejects(
    () => fetchImage('base64://' + Buffer.alloc(2000).toString('base64'), { maxBytes: 100 }),
    (error) => {
      assert.match(error.message, /文件太大/)
      assert.match(error.message, /2KB/, '要带实际大小')
      assert.match(error.message, /100B/, '要带上限')
      return true
    },
  )
})

test('#332 下载失败的原因会带回给模型（以前这里没 try，异常被压成三个字）', async () => {
  const f = fixture({
    recent: [
      { userId: OWNER, seg: { type: 'image', attrs: { src: 'not-a-real-path-' + Date.now() } } },
    ],
  })
  const r = await f.tool('save_sticker').execute({})
  assert.equal(r.ok, false)
  assert.match(String(r.message), /下载失败|取不到/, '要说明是哪一步失败：' + JSON.stringify(r))
})

test('#332 各入口共用同一个上限：表情工具和「偷表情」不再各写一个数', () => {
  assert.equal(fileLimitBytes({}), 50 * 1048576)
  assert.equal(fileLimitBytes({ files: { maxMB: 3 } }), 3 * 1048576)
  assert.ok(PANEL_UPLOAD_MAX_BYTES >= 20 * 1024 * 1024, '至少能传 QQ 里最常见的大动图')
})

test('#332 面板上传超过自己那一档时，明确告诉主人多大、上限多少', async () => {
  const size = PANEL_UPLOAD_MAX_BYTES + 4096
  const f = fixture({ uploadBytes: size })
  const r = await f.routes.get('/sticker/upload')({})
  assert.equal(r.ok, false, JSON.stringify(r))
  assert.match(r.message, /图片太大/)
  assert.match(r.message, /上限|最多/)
})

test('formatBytes 说人话', () => {
  assert.equal(formatBytes(10348072), '9.9MB')
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0MB')
  assert.equal(formatBytes(900), '900B')
})

test('按当前实例导入平台收藏，只读接口可用，其他 bot 保有独立本地库', async () => {
  const bot = (id) => ({
    platform: 'qq',
    id,
    selfId: id + '-login',
    status: 'online',
    supports: () => true,
  })
  const first = bot('one'),
    second = bot('two'),
    tg = { ...bot('three'), platform: 'telegram' }
  const accounts = [first, second, tg]
  const called = []
  const { stickerService } = await import('../../src/core/message/media/sticker.ts')
  const providers = new Map(
    [first, second].map((b, i) => [
      stickerService(b.platform, b.id),
      {
        capture: () => ({
          selfId: b.selfId,
          active: () => true,
          async list() {
            called.push(b.id)
            return ['base64://' + pngOf(256, i + 1).toString('base64')]
          },
        }),
      },
    ]),
  )
  const f = fixture({
    bots: {
      list: () => accounts,
      get: (id, platform) => accounts.find((b) => b.id === id && b.platform === platform),
    },
    providers,
  })
  assert.equal(f.tool('import_stickers', tg), undefined)
  assert.ok(f.tool('save_sticker', tg))
  assert.equal((await f.tool('import_stickers', second).execute({})).added, 1)
  assert.deepEqual(called, ['two'])
  assert.equal(f.libraryOf(second).library().items.length, 1)
  assert.equal(f.libraryOf(first).library().items.length, 0)
  assert.equal(f.libraryOf(tg).library().items.length, 0)
  providers.set(
    stickerService(first.platform, first.id),
    providers.get(stickerService(second.platform, second.id)),
  )
  assert.equal(f.tool('import_stickers', first), undefined)
})

test('宿主 fetch 与项目连接器不兼容时，手动、自动收藏与面板导入均可通过 OneBot 下载', async (t) => {
  const origin = 'http://1.1.1.1'
  const images = new Map([
    ['/manual', pngOf(256, 31)],
    ['/fresh', pngOf(256, 32)],
    ['/favorite', pngOf(256, 33)],
  ])
  const requests = []
  const server = createServer((req, res) => {
    requests.push(req.url)
    const bytes = images.get(req.url)
    res.writeHead(bytes ? 200 : 404, { 'content-type': bytes ? 'image/png' : 'text/plain' })
    res.end(bytes)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    return new Promise((done) => server.close(done))
  })
  const dispatch = Agent.prototype.dispatch
  t.mock.method(Agent.prototype, 'dispatch', function (opts, handler) {
    assert.equal(String(opts.origin), origin)
    return dispatch.call(
      this,
      { ...opts, origin: 'http://127.0.0.1:' + server.address().port },
      handler,
    )
  })
  const hostFetch = t.mock.method(globalThis, 'fetch', () => {
    throw Error('invalid onError method')
  })
  const bot = {
    platform: 'qq',
    id: 'adapter-onebot-notrainmeow',
    selfId: 'test-account',
    status: 'online',
    supports: () => true,
  }
  const queries = []
  let favoritePath = '/favorite'
  const source = stickerSource({
    verified: true,
    login: { uin: bot.selfId },
    bot,
    client: {
      async call(action, params) {
        if (action === 'fetch_custom_face') return [origin + favoritePath]
        if (action === 'get_image') {
          queries.push(params)
          if (params.file_id === 'expired-id') return { url: origin + '/fresh' }
          throw Error('image not found in cache')
        }
        return {}
      },
    },
  }).capture()
  const f = fixture({
    bots: {
      list: () => [bot],
      get: (id, platform) => (id === bot.id && platform === bot.platform ? bot : undefined),
    },
    recent: [
      { userId: OWNER, seg: { type: 'image', attrs: { src: origin + '/manual', sticker: true } } },
    ],
    source,
  })
  const saved = await f.tool('save_sticker', bot).execute({ index: 1, name: '手动收藏' })
  assert.equal(saved.ok, true, saved.message)
  const auto = await f.store.collect(
    { type: 'image', attrs: { url: origin + '/expired', fileId: 'expired-id', sticker: true } },
    'group:test',
  )
  assert.equal(auto.ok, true, auto.reason)
  const imported = await f.routes.get('/sticker/import-favorites')({
    query: { botId: bot.id, platform: bot.platform, selfId: bot.selfId },
  })
  assert.equal(imported.added, 1, imported.message)
  assert.equal(imported.failed, 0)
  assert.equal(f.store.library().items.length, 3)
  assert.deepEqual(queries, [{ file_id: 'expired-id' }])
  assert.deepEqual(requests, ['/manual', '/expired', '/fresh', '/favorite'])
  favoritePath = '/unavailable'
  const failed = await f.routes.get('/sticker/import-favorites')({
    query: { botId: bot.id, platform: bot.platform, selfId: bot.selfId },
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.failed, 1)
  assert.match(failed.sampleError, /404/)
  assert.equal(f.store.library().items.length, 3)
  assert.equal(hostFetch.mock.callCount(), 0)
})

test('按发言人权限在本聊天纠正、删除刚发出的单张表情', async () => {
  for (const authority of [2, 3, 4, 5]) {
    const f = fixture({ authority })
    const { item } = await f.store.addFromBuffer(pngOf(99, 50 + authority), { name: '兔子' })
    const edit = f.tool('edit_sticker')
    const remove = f.tool('delete_sticker')
    assert.equal(Boolean(edit), authority >= 3)
    assert.equal(Boolean(remove), authority >= 3)
    if (!remove) continue
    f.store.markUsed(item.md5, 'group:other')
    assert.equal((await remove.execute({ id: 'last' })).ok, false)
    f.store.markUsed(item.md5, 'private:' + OWNER + '#qq/adapter-onebot')
    if (edit) {
      assert.equal((await edit.execute({ id: 'last', name: '米雪儿', subject: '米雪儿' })).ok, true)
      assert.match(f.guidance(), /米雪儿/)
    }
    assert.equal((await remove.execute({ id: 'last' })).ok, true)
    assert.ok(!f.guidance().includes(item.md5))
  }
})
