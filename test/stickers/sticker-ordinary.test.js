import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, unlinkSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { crc32, deflateSync } from 'node:zlib'
import { normalize } from '../../src/core/config/index.ts'
import { resolveTurnTool } from '../../src/core/llm/tool-turn.ts'
import { imageSize } from '../../src/core/message/media/inspect.ts'
import { findFfmpeg } from '../../src/core/message/media/resize.ts'
import { createStickerStore } from '../../packages/modules/stickers/store.ts'
import { stickerTools } from '../../packages/modules/stickers/tools.ts'
import { stickerBot, stickerTarget } from '../helpers/stickers.js'
import { cleanupDir } from '../helpers/cleanup.js'

// Red and blue edges, transparent center. Wide fixtures catch clipping and alpha loss.
function png(w, h) {
  const u32 = n => {
    const value = Buffer.alloc(4)
    value.writeUInt32BE(n)
    return value
  }
  const chunk = (key, value) => {
    const data = Buffer.concat([Buffer.from(key), value])
    return Buffer.concat([u32(value.length), data, u32(crc32(data))])
  }
  const pixels = Buffer.alloc(h * (w * 4 + 1))
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * (w * 4 + 1) + 1 + x * 4
      pixels[p] = x < w / 2 ? 255 : 0
      pixels[p + 2] = x > w / 2 ? 255 : 0
      pixels[p + 3] = Math.abs(x - w / 2) < w * 0.07 ? 0 : 255
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(w), u32(h), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const bytesOf = element => Buffer.from(element.attrs.url.split(',')[1], 'base64')
const owner = 'owner'
const auto = { auto_pick: true, square: false }
function row(bytes, sticker = false) {
  return {
    userId: owner, sticker,
    element: { type: 'image', attrs: { url: 'data:image/png;base64,' + bytes.toString('base64') } },
  }
}

function setup(t, settings = {}, platform = 'qq') {
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-sticker-ordinary-'))
  const bot = stickerBot('self', { platform })
  const chat = { kind: 'private', userId: owner, chatId: 'private:owner#' + platform + '/' + bot.id }
  const cfg = normalize({
    owners: [{ platform, botId: bot.id, userId: owner, role: 4 }],
    stickers: { caption: false, ...settings },
    model: { vision: 'on' },
  })
  const images = [row(png(32, 22))]
  const uploads = [], labels = []
  const account = {
    selfId: bot.selfId,
    active: () => true,
    read: async el => bytesOf(el),
    add: async path => {
      uploads.push(readFileSync(path))
      return 'remote-' + uploads.length
    },
  }
  const store = createStickerStore({
    directory, dsh: {}, log: { info() {}, warn() {}, debug() {} },
    getConfig: () => cfg, source: () => account,
    generate: async options => {
      labels.push(options)
      return JSON.stringify({ description: '左右两色', category: '图形' })
    },
  })
  t.after(() => {
    store.dispose()
    cleanupDir(directory)
  })
  const session = { userId: owner, platformTurn: true, toolRound: Symbol() }
  let build
  const ctx = {
    root: { config: cfg },
    chat: { recentImages: () => images }, bots: { get: () => bot },
    turnFromOwner: () => true,
    services: { get: () => ({ level: ({ id }) => id === owner ? 4 : 1 }) },
    tool: builder => { build = builder },
  }
  stickerTools(ctx, { pick: () => bot, of: () => store, live: () => true, source: () => account })
  // Tool factories can be invoked repeatedly even inside the same model turn.
  function mount() {
    const tools = build({ chat, target: stickerTarget(chat, bot), session, sessionId: 'session' })
    return resolveTurnTool(tools, 'save_sticker')
  }
  return { mount, run: args => mount().execute(args), images, ctx, chat, cfg, store, session, account, uploads, labels, directory }
}

test('#829 在选图前撤回也不让倒数编号指向其他图，工具重挂后仍按模型看到的顺序', async t => {
  const f = setup(t)
  const intended = png(71, 28), last = png(81, 25)
  f.session.messageId = 'input-a'
  f.images.push(row(intended), row(last))
  f.mount()
  f.images.splice(1, 1)
  f.images.push(row(png(104, 12)))
  assert.match((await f.run({ image_no: 2 })).message, /撤回|失效/)
  assert.equal(f.store.library().items.length, 0)
  assert.equal((await f.run({ image_no: 1 })).ok, true)
  const item = f.store.library().items[0]
  assert.deepEqual(f.store.picture(item.md5).bytes, last)
  f.session.messageId = 'input-b'
  assert.equal((await f.run({ image_no: 1 })).ok, true)
  assert.equal(f.store.library().items.length, 2)
})

test('#829 主动挑图和普通图同步默认关闭，开启 QQ 同步不会影响其他平台', async t => {
  for (const platform of ['qq', 'testing']) {
    const f = setup(t, {}, platform)
    assert.equal(f.cfg.stickers.autoPickImages, false)
    assert.equal(f.cfg.stickers.syncImages, false)
    assert.equal((await f.run(auto)).ok, false)
    assert.equal((await f.run({ image_no: 1 })).ok, true)
    assert.equal(f.uploads.length, 0)
    f.cfg.stickers.syncImages = true
    const original = png(36, 19)
    f.images.push(row(original))
    assert.equal((await f.run({})).ok, true)
    assert.deepEqual(f.uploads, platform === 'qq' ? [original] : [])
  }
  const legacy = normalize({ stickers: { autoPickImages: 'yes', syncImages: 1 } }).stickers
  assert.equal(legacy.autoPickImages, false)
  assert.equal(legacy.syncImages, false)
})

test('#829 主动收图仅限真实主人私聊，范围全开也不能从群聊、其他来源或后台获取', async t => {
  const f = setup(t, { autoPickImages: true, collectWho: 'all', collect: false })
  for (const [where, key, value] of [
    [f.ctx, 'turnFromOwner', () => false], [f.chat, 'kind', 'group'],
    [f.images[0], 'userId', 'guest'], [f.session, 'userId', 'guest'],
    [f.session, 'platformTurn', false], [f.session, 'toolRound', undefined],
    [f.cfg.stickers, 'fromPrivate', false], [f.cfg.stickers, 'enabled', false],
    [f.cfg, 'debug', true],
  ]) {
    const original = where[key]
    where[key] = value
    assert.equal((await f.run(auto)).ok, false, key)
    where[key] = original
  }
  assert.equal(f.store.library().items.length, 0)
  assert.equal((await f.run(auto)).ok, true)
  assert.equal(f.uploads.length, 0)
})

test('#829 同一轮重挂工具与并行调用只允许主动收一张，新轮次的重复图片不消费额度', async t => {
  const f = setup(t, { autoPickImages: true, maxPerHour: 2 })
  f.images.push(row(png(22, 34)))
  const saved = await Promise.all([f.run(auto), f.run({ ...auto, image_no: 2 })])
  assert.equal(saved[0].ok, true)
  assert.match(saved[1].message, /每轮/)
  assert.equal((await f.run({ ...auto, image_no: 2 })).ok, false)
  f.session.toolRound = Symbol()
  assert.match((await f.run(auto)).message, /已经有/)
  assert.equal((await f.run({ ...auto, image_no: 2 })).ok, true)
  assert.equal(f.store.library().items.length, 2)
  // Explicit manual requests stay independent of the automatic collection budget.
  f.images.push(row(png(17, 13)))
  assert.equal((await f.run({ image_no: 1 })).ok, true)
  assert.equal(f.store.library().items.length, 3)
})

test('#829 主动收图不能替换人工标注，手动素材占满图库时保留原件、释放配额且不上传', async t => {
  const f = setup(t, { autoPickImages: true, maxPerHour: 1, maxLibrary: 1 })
  const original = bytesOf(f.images[0].element)
  await f.store.addFromBuffer(original, { upload: false, name: '保留', tags: ['原标签'] })
  const [before] = f.store.library().items
  f.cfg.stickers.syncImages = true
  const args = { ...auto, name: '模型选择', tags: ['新标签'] }
  assert.match((await f.run(args)).message, /已经有/)
  assert.deepEqual(f.store.library().items[0], before)
  f.images.push(row(png(130, 45)))
  assert.match((await f.run(args)).message, /占满/)
  assert.deepEqual(f.store.library().items, [before])
  assert.equal(f.uploads.length, 0)
  f.cfg.stickers.maxLibrary = 2
  assert.equal((await f.run(args)).ok, true)
  const persisted = JSON.parse(readFileSync(join(f.directory, 'index.json'), 'utf8'))
  assert.deepEqual(persisted.items[0].manualFields, ['name', 'tags'])
  assert.deepEqual(persisted.items[1].manualFields, [])
  assert.equal(f.uploads.length, 1)
})

test('#829 图库索引写入失败不残留发送版和新原图', async t => {
  const f = setup(t)
  mkdirSync(join(f.directory, 'index.json'))
  await assert.rejects(f.store.addFromBuffer(png(31, 10), { sendSquare: png(31, 31) }))
  assert.deepEqual(readdirSync(f.directory), ['index.json'])
  assert.equal(f.uploads.length, 0)
})

test('#829 主动挑图与自动收藏按账号共用小时额度，在途占位、下载失败与一小时后释放', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const f = setup(t, { autoPickImages: true, maxPerHour: 1 })
  const other = row(png(50, 50), true)
  const collect = () => f.store.collect(other.element, f.chat.chatId)
  const waiting = Promise.withResolvers()
  f.account.read = () => waiting.promise
  const first = f.run(auto)
  assert.match((await collect()).reason, /这小时/)
  waiting.reject(Error('不可用'))
  assert.match((await first).message, /下载失败/)
  const reverse = Promise.withResolvers()
  f.account.read = () => reverse.promise
  const second = collect()
  assert.match((await f.run(auto)).message, /这小时/)
  reverse.resolve(bytesOf(other.element))
  assert.equal((await second).ok, true)
  now += 3600_000 - 1
  assert.equal((await f.run(auto)).ok, false)
  now++
  f.account.read = async el => bytesOf(el)
  assert.equal((await f.run(auto)).ok, true)
  assert.match((await collect()).reason, /这小时/)
  assert.equal(f.store.library().items.length, 2)
})

test('#829 回合变更、主动收图关闭和下载超限都取消写入并归还配额', async t => {
  const f = setup(t, { autoPickImages: true, maxPerHour: 1 })
  f.cfg.files.maxMB = 1
  const original = bytesOf(f.images[0].element)
  const pending = Promise.withResolvers()
  f.account.read = () => pending.promise
  const saving = f.run(auto)
  f.session.toolRound = Symbol()
  pending.resolve(original)
  assert.equal((await saving).ok, false)
  f.account.read = async () => Buffer.alloc(1048577)
  assert.match((await f.run(auto)).message, /文件太大/)
  f.account.read = async () => {
    f.cfg.stickers.autoPickImages = false
    return original
  }
  assert.equal((await f.run(auto)).ok, false)
  assert.equal(f.store.library().items.length, 0)
  f.cfg.stickers.autoPickImages = true
  f.account.read = async () => original
  assert.equal((await f.run(auto)).ok, true)
})

test('#829 GIF、APNG、动图 WebP 和无法解码的图片只保留原件', async t => {
  const f = setup(t)
  const gif = Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401003b', 'hex')
  const apng = png(20, 12)
  apng.write('acTL', 37)
  const webp = Buffer.alloc(34)
  webp.write('RIFF0000WEBPVP8X')
  webp[20] = 2
  const broken = png(30, 15).subarray(0, 29)
  for (const bytes of [gif, apng, webp, broken]) {
    f.images.push(row(bytes))
    const result = await f.run({ image_no: 1, square: true })
    assert.equal(result.ok, true, result.message)
    assert.match(result.message, /原件/)
    const item = f.store.library().items.at(-1)
    assert.equal(item.square, undefined)
    assert.deepEqual(bytesOf(f.store.elementFor(item)), bytes)
  }
})

const ffmpeg = findFfmpeg()
test('#829 宽图完整等比缩到 2048、透明区域填白，原图和发送版共用一次识别和使用记录',
  { skip: !ffmpeg && '测试需要 FFmpeg 读取像素' }, async t => {
    const f = setup(t, { autoPickImages: true, caption: true })
    const original = png(2374, 584)
    f.images.push(row(original))
    const saved = await f.run({ auto_pick: true })
    assert.equal(saved.ok, true, saved.message)
    const [item] = f.store.library().items
    assert.equal(item.square, true)
    assert.deepEqual(f.store.picture(item.md5).bytes, original)
    const sent = bytesOf(f.store.elementFor(item))
    assert.deepEqual(imageSize(sent), { width: 2048, height: 2048 })
    const image = spawnSync(ffmpeg, ['-loglevel', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
      { input: sent, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 10000 })
    assert.equal(image.status, 0, image.stderr?.toString())
    const pixel = (x, y) => image.stdout.toString('hex', (2048 * y + x) * 3, (2048 * y + x + 1) * 3)
    assert.equal(pixel(0, 1024), 'ff0000')
    assert.equal(pixel(2047, 1024), '0000ff')
    assert.equal(pixel(1024, 1024), 'ffffff')
    assert.equal(pixel(0, 768), 'ffffff')
    assert.equal(pixel(0, 780), 'ff0000')
    assert.equal(pixel(0, 1270), 'ff0000')
    assert.equal(pixel(0, 1280), 'ffffff')
    for (let i = 0; i < 30 && !f.labels.length; i++) await new Promise(setImmediate)
    assert.equal(f.labels.length, 1)
    assert.equal(f.labels[0].images[0].data, original.toString('base64'))
    f.store.markUsed(item.md5, f.chat.chatId)
    assert.equal(f.store.library().items.length, 1)
    assert.equal(f.store.library().items[0].uses, 1)
    assert.equal(f.store.lastSent(f.chat.chatId), item.md5)
    const derived = join(f.directory, 'send-' + item.md5 + '.png')
    assert.equal(existsSync(derived), true)
    await f.store.remove(item.md5, { remote: false })
    assert.equal(existsSync(derived), false)
    assert.equal(f.store.picture(item.md5), null)
  })

test('#829 主人要求补边时小图不放大，发送版丢失仍能发送原件',
  { skip: !ffmpeg && '测试需要本地图片转换器' }, async t => {
    const f = setup(t)
    const original = png(51, 31)
    f.images.push(row(original))
    assert.equal((await f.run({ image_no: 1, square: true })).ok, true)
    const [item] = f.store.library().items
    assert.deepEqual(imageSize(bytesOf(f.store.elementFor(item))), { width: 51, height: 51 })
    writeFileSync(join(f.directory, 'send-' + item.md5 + '.png'), png(51, 51).subarray(0, 40))
    assert.deepEqual(bytesOf(f.store.elementFor(item)), original)
    unlinkSync(join(f.directory, 'send-' + item.md5 + '.png'))
    assert.deepEqual(bytesOf(f.store.elementFor(item)), original)
    assert.equal((await f.run({ image_no: 1, square: true })).ok, true)
    assert.deepEqual(imageSize(bytesOf(f.store.elementFor(item))), { width: 51, height: 51 })
    assert.equal(f.store.library().items.length, 1)
  })
