import { fromOneBot, toOneBot } from '../../packages/adapters/qq/onebot-v11/src/element.ts'
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let createStickerStore
let rulesText
let normalize

before(async () => {
  process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'aurabot-stickers-'))
  ;({ createStickerStore } = await import('../../packages/modules/stickers/store.ts'))
  ;({ rulesText } = await import('../../src/persona/personas.ts'))
  ;({ normalize } = await import('../../src/core/config/index.ts'))
})

function gif(seed) {
  const head = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 120, 0, 120, 0, 0, 0, 0])
  const frame = Buffer.from([0x21, 0xf9, 4, 0, 10, 0, 0, 0])
  return Buffer.concat([head, frame, frame, Buffer.from([seed, 0x3b]), Buffer.alloc(40, seed)])
}

const log = { info() {}, warn() {}, debug() {} }

test('失败、重复导入和重启保留上次新增的表情，编辑、删除或换账号后不再补全', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'stickers-restore-'))
  let seed = 0
  const account = {
    selfId: 'a', active: () => true,
    list: async () => ['a', 'b', 'c'],
    read: async () => gif(++seed),
  }
  const make = () => createStickerStore({
    directory, dsh: {}, log, source: () => account,
    getConfig: () => normalize({ model: { vision: 'on' } }),
  })
  let store = make()
  t.after(() => store.dispose())
  const run = () => store.importFavorites({ deferLabel: true })
  await store.addFromBuffer(gif(8), { upload: false, deferLabel: true })
  assert.equal((await run()).added, 3)
  const { id } = store.importStatus()
  seed = 0
  const repeat = run()
  const attempt = store.importStatus().id
  assert.equal((await repeat).existed, 3)
  assert.notEqual(attempt, id)
  assert.equal(store.importStatus().id, attempt)
  assert.equal(store.importStatus().pendingId, id)
  account.read = async () => { throw Error('下载失败') }
  assert.equal((await run()).ok, false)
  account.list = async () => { throw Error('平台不可用') }
  assert.equal((await run()).ok, false)
  assert.equal(store.importStatus().pendingId, id)
  assert.equal(store.importStatus().pending, 3)
  const [, edited, removed, pending] = store.library().items
  store.edit(edited.md5, { name: '保留' })
  await store.remove(removed.md5, { remote: false })
  store.dispose()
  store = make()
  account.selfId = 'b'
  assert.equal(store.importStatus().pending, 0)
  assert.equal((await store.captionLibrary({ batch: id })).ok, false)
  account.selfId = 'a'
  assert.equal(store.importStatus().id, id)
  assert.equal(store.importStatus().pending, 1)
  assert.equal((await store.captionLibrary({ batch: id })).total, 1)
  assert.deepEqual(store.captionStatus().pendingMd5s, [pending.md5])
  store.captionCancel()
})

test('OneBot 收藏只使用明确的收藏 ID，同步删除区分成功、无法同步和失败', async t => {
  const { stickerSource } = await import('../../packages/adapters/qq/onebot-v11/src/stickers.ts')
  const removed = []
  const account = stickerSource({
    verified: true, login: {}, bot: { selfId: 'a', status: 'online' },
    client: { async call(action, params) {
      if (action === 'fetch_custom_face') return [
        { url: 'a', emoji_id: 123 }, 'b', { file: 'c', emoji_id: 'bad' },
        { url: 'd', emoji_id: 'other' }, { url: 'e', emoji_id: 'local' },
      ]
      assert.equal(action, 'delete_custom_face')
      removed.push(params.emoji_id)
      if (params.emoji_id === 'bad') return { success: false }
    } },
  }).capture()
  let seed = 0
  account.read = async () => gif(++seed)
  const store = createStickerStore({
    dsh: {}, log, getConfig: () => normalize({}), source: () => account,
    directory: mkdtempSync(join(tmpdir(), 'stickers-sync-')),
  })
  t.after(() => store.dispose())
  await store.addFromBuffer(gif(1), { upload: false, deferLabel: true })
  assert.equal((await store.importFavorites({ deferLabel: true })).added, 4)
  const ids = store.library().items.map(item => item.md5)
  const result = await store.removeMany(ids.slice(0, 3))
  assert.deepEqual(removed, ['123', 'bad'])
  assert.equal(result.removed, 3)
  assert.equal(result.remoteRemoved, 1)
  assert.equal(result.remoteSkipped, 1)
  assert.equal(result.remoteFailed, 1)
  assert.equal(result.partial, true)
  assert.match(result.message, /缺少收藏 ID.*平台删除失败/)
  account.selfId = 'b'
  const single = await store.remove(ids[3])
  assert.equal(single.partial, true)
  assert.match(single.message, /账号不匹配/)
  account.selfId = 'a'
  assert.equal((await store.remove(ids[4], { remote: false })).partial, false)
  assert.deepEqual(removed, ['123', 'bad'])
  assert.equal(store.library().items.length, 0)
})

test('#31 关掉表情包：提示词里不再教她写 <sticker:…>', () => {
  const on = rulesText('private', normalize({ owners: [{ platform: 'qq', userId: '10001' }] }))
  assert.doesNotMatch(on, /<sticker\b/, '静态规则无法判断当前账号的可用素材')
  const off = rulesText(
    'private',
    normalize({ owners: [{ platform: 'qq', userId: '10001' }], stickers: { enabled: false } }),
  )
  assert.doesNotMatch(off, /<sticker\b/)
  const moduleOff = rulesText(
    'private',
    normalize({ owners: [{ platform: 'qq', userId: '10001' }] }),
    { off: new Set(['stickers']) },
  )
  assert.doesNotMatch(moduleOff, /<sticker\b/)
})

test('#31 商城表情：收进来记住 emoji_id / 包 id / key，发出去按商城表情原样发；普通表情照旧按图片发', async () => {
  const cfg = normalize({ stickers: { caption: false } })
  const store = createStickerStore({
    dsh: {},
    getConfig: () => cfg,
    onebot: { call: async () => ({}) },
    log,
  })
  const png = Buffer.alloc(64)
  png.write('89504e470d0a1a0a', 'hex')
  png.writeUInt32BE(120, 16)
  png.writeUInt32BE(120, 20)
  const market = {
    type: 'image',
    data: {
      url: 'base64://' + png.toString('base64'),
      summary: '[开心]',
      sub_type: 0,
      emoji_id: 'abcdef0123456789abcdef0123456789',
      emoji_package_id: 23456,
      key: 'k3y',
    },
  }
  const r = await store.collect(fromOneBot([market])[0], 'group:1#qq/adapter-onebot')
  assert.equal(r.ok, true, r.reason)
  const item = store.library().items.find((i) => i.metadata['qq:emoji'])
  const el = store.elementFor({ ...item, name: '开心' })
  assert.equal(el.attrs.sticker, true)
  assert.match(el.attrs.url, /^data:image\/png;base64,/)
  const [seg] = toOneBot(el)
  assert.deepEqual(seg, {
    type: 'image',
    data: {
      emoji_id: 'abcdef0123456789abcdef0123456789',
      emoji_package_id: 23456,
      key: 'k3y',
      summary: '[开心]',
    },
  })

  const plain = {
    type: 'image',
    data: { url: 'base64://' + gif(2).toString('base64'), sub_type: 1 },
  }
  assert.equal((await store.collect(fromOneBot([plain])[0], 'group:1#qq/adapter-onebot')).ok, true)
  const p = store.library().items.find((i) => !i.metadata['qq:emoji'])
  const [ps] = toOneBot(store.elementFor(p))
  assert.equal(ps.data.sub_type, 1)
  assert.match(ps.data.file, /^base64:\/\/R0lGOD/, '动图原样发（GIF 字节不改）')
})

test('#31 面板改名字 / 标签：去掉 #、去重、最多 5 个，名字最多 12 字', async () => {
  const cfg = normalize({ stickers: { caption: false } })
  const store = createStickerStore({
    dsh: {},
    getConfig: () => cfg,
    onebot: { call: async () => ({}) },
    log,
  })
  await store.collect(
    { type: 'image', attrs: { url: 'base64://' + gif(3).toString('base64'), sticker: true } },
    'private:1#qq/adapter-onebot',
  )
  const md5 = store.library().items[0].md5
  const r = store.rename(md5, '  一个特别特别长的表情名字超过十二个字  ', [
    '#开心',
    '开心',
    '卖萌',
    '',
    '一二三四五六七八九',
    'a',
    'b',
    'c',
  ])
  assert.equal(r.ok, true)
  assert.equal(r.item.name, '一个特别特别长的表情名字')
  assert.deepEqual(r.item.tags, ['开心', '卖萌', '一二三四五六七八', 'a', 'b'])
  assert.equal(store.rename('nope', 'x').ok, false)
})

test('入库用 GIF 分镜建立画面索引，按素材 ID 发送原始 GIF', async (t) => {
  const original = gif(9)
  const preview = Buffer.from('test-jpeg')
  const cfg = normalize({ model: { vision: 'on' }, stickers: { caption: true } })
  const calls = []
  const store = createStickerStore({
    dsh: {},
    getConfig: () => cfg,
    log,
    directory: mkdtempSync(join(tmpdir(), 'sticker-index-')),
    grid: async (bytes) => {
      assert.deepEqual(bytes, original)
      return { buffer: preview, mediaType: 'image/jpeg', cols: 3, rows: 3 }
    },
    generate: async (opts) => {
      calls.push(opts)
      return JSON.stringify({
        description: '哆啦A梦开心地举起双手跳舞',
        subject: '哆啦A梦',
        category: '开心',
        tags: ['跳舞', '开心', '开心', '挥手', '多余'],
      })
    },
  })
  t.after(() => store.dispose())
  const { item } = await store.addFromBuffer(original, {
    name: '主人备注',
    upload: false,
    element: { type: 'image', attrs: { 'qq:emoji': 'native-pack-id', 'qq:pack': '42' } },
  })
  for (let i = 0; i < 30 && !store.library().items[0].description; i++)
    await new Promise(setImmediate)
  assert.equal(calls.length, 1)
  assert.match(calls[0].text, /同一张 GIF.*从左到右、自上而下/)
  assert.deepEqual(calls[0].images, [{ data: preview.toString('base64'), mediaType: 'image/jpeg' }])
  const indexed = store.match('id:' + item.md5)
  assert.equal(indexed.name, '主人备注')
  assert.equal(Array.from(indexed.description).length, 10)
  assert.equal(indexed.subject, '哆啦A梦')
  assert.equal(indexed.category, '开心')
  assert.deepEqual(indexed.tags, ['跳舞', '开心', '挥手'])
  assert.equal(store.match('id:开心'), null)
  assert.equal(
    toOneBot(store.elementFor(indexed))[0].data.file,
    'base64://' + original.toString('base64'),
  )
})

test('同账号的聊天、并发上传及重启复用一次识别，其他账号独立', async (t) => {
  const { createImageNotes } = await import('../../packages/modules/chat/media/image-notes.ts')
  const { rmSync } = await import('node:fs')
  const root = mkdtempSync(join(tmpdir(), 'sticker-share-'))
  const cfg = normalize({ stickers: { collect: false, caption: true } })
  assert.equal(cfg.stickers.receiveMode, 'description')
  assert.equal(normalize({ stickers: { receiveMode: 'typo' } }).stickers.receiveMode, 'description')
  const raw = gif(90)
  const stores = []
  let calls = 0
  const open = (id) => {
    const store = createStickerStore({
      dsh: {},
      getConfig: () => cfg,
      log,
      directory: join(root, id),
      grid: async () => ({ buffer: raw, mediaType: 'image/jpeg', cols: 1, rows: 1 }),
      generate: async () => {
        calls++
        await new Promise(setImmediate)
        return JSON.stringify({ description: id + '挥手', category: '问候', tags: ['招呼'] })
      },
    })
    stores.push(store)
    return store
  }
  t.after(() => {
    stores.forEach((store) => store.dispose())
    rmSync(root, { recursive: true, force: true })
  })
  const review = async (store) => {
    const notes = createImageNotes()
    notes.remember(raw, raw, true, '[表情包]')
    const result = await notes.prepare([{ type: 'image', data: raw }], store.library(), store)
    assert.equal(result.count, 0)
    return result.blocks[0].text
  }
  const first = open('甲')
  const [text, second, upload] = await Promise.all([
    review(first),
    review(first),
    first.addFromBuffer(raw, { upload: false }),
  ])
  assert.equal(text, second)
  assert.match(text, /甲挥手/)
  for (let i = 0; i < 30 && !first.library().items[0].description; i++)
    await new Promise(setImmediate)
  assert.deepEqual(first.library().items[0].tags, ['招呼'])
  await first.remove(upload.item.md5)
  first.dispose()
  assert.match(await review(open('甲')), /甲挥手/)
  assert.equal(calls, 1)
  assert.match(await review(open('乙')), /乙挥手/)
  assert.equal(calls, 2)
})

test('单张纠正结合原标注和原图，保留原文件，过期 AI 结果不覆盖手动修改', async t => {
  const input = gif(2)
  let calls = 0
  let unblock
  const store = createStickerStore({
    dsh: {}, log, getConfig: () => normalize({ model: { vision: 'on' }, stickers: { caption: false } }),
    directory: mkdtempSync(join(tmpdir(), 'sticker-correct-')),
    grid: async () => ({ buffer: Buffer.from('preview'), mediaType: 'image/jpeg', cols: 3, rows: 3 }),
    generate: async ({ text, images }) => {
      calls++
      assert.match(text, /米雪儿/)
      assert.equal(images.length, 1)
      if (calls === 1) assert.match(text, /兔子/)
      else await new Promise(resolve => { unblock = resolve })
      return JSON.stringify({ name: '米雪儿跑路', description: '米雪儿抱着礼盒飞快地跑开了', subject: '米雪儿', tags: ['礼盒'], category: '开心' })
    }
  })
  t.after(() => store.dispose())
  const { item } = await store.addFromBuffer(input, { name: '兔子', upload: false })
  const r = await store.correct(item.md5, '图中是米雪儿', item.revision)
  assert.equal(r.ok, true, r.message)
  assert.equal(r.item.name, '米雪儿跑路')
  assert.equal(r.item.description, '米雪儿抱着礼盒飞快地跑开了')
  assert.equal((await store.recognize(input)).subject, '米雪儿')
  assert.equal(calls, 1)
  const pending = store.correct(item.md5, '米雪儿抱着的是礼物')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.edit(item.md5, { name: '手动纠正' }, r.item.edited).ok, true)
  unblock()
  assert.equal((await pending).ok, false)
  assert.equal(store.library().items[0].name, '手动纠正')
  assert.equal(store.library().items.length, 1)
})

test('动图批量起名连续抽帧失败时说明 FFmpeg 问题，保留原标注', async t => {
  let calls = 0
  const store = createStickerStore({
    dsh: {}, log, getConfig: () => normalize({ model: { vision: 'on' } }),
    directory: mkdtempSync(join(tmpdir(), 'sticker-grid-error-')),
    grid: async () => { throw Error('FFmpeg failed') },
    generate: async () => { calls++; return '' },
  })
  t.after(() => store.dispose())
  for (let i = 1; i <= 6; i++) {
    const added = await store.addFromBuffer(gif(i), { name: '原图', upload: false, deferLabel: true })
    assert.ok(added.ok)
  }
  const first = store.library().items[0]
  assert.match((await store.correct(first.md5, '修正角色')).message, /GIF 抽帧失败/)
  assert.equal((await store.captionLibrary({ all: true })).total, 6)
  await t.waitFor(() => assert.equal(store.captionStatus().running, false), { timeout: 10000 })
  const status = store.captionStatus()
  assert.equal(status.failed, 5)
  assert.deepEqual(status.pendingMd5s, [])
  assert.match(status.message, /连续失败 5 张.*GIF 抽帧失败.*FFmpeg/)
  assert.doesNotMatch(status.message, /模型或网络/)
  assert.equal(calls, 0)
  assert.equal(store.library().items[0].name, first.name)
})

test('平台收藏可查看进度，只重做新图，手动修改和未勾选的图不会被覆盖', async t => {
  let release
  const pause = new Promise(resolve => { release = resolve })
  const images = [gif(2), gif(3), gif(4)]
  let next = 0, calls = 0
  const source = {
    selfId: 'bot', active: () => true, list: () => ['a', 'b', 'c'],
    read: async () => {
      if (next === 1) await pause
      return images[next++]
    },
  }
  const store = createStickerStore({
    dsh: {}, log, getConfig: () => normalize({ model: { vision: 'on' }, stickers: { caption: true } }),
    directory: mkdtempSync(join(tmpdir(), 'sticker-batch-')),
    source: () => source,
    grid: async () => ({ buffer: Buffer.from('preview'), mediaType: 'image/jpeg', cols: 3, rows: 3 }),
    generate: async () => {
      calls++
      return JSON.stringify({ name: '礼物', description: '米雪儿抱着礼盒飞快地跑开了', subject: '米雪儿', tags: ['礼盒'], category: '开心' })
    },
  })
  t.after(() => store.dispose())
  const first = await store.addFromBuffer(images[0], { name: '原图', upload: false, deferLabel: true })
  const importing = store.importFavorites({ deferLabel: true })
  await new Promise(resolve => setImmediate(resolve))
  const progress = store.importStatus()
  assert.equal(progress.total, 3)
  assert.equal(progress.done, 1)
  assert.equal(progress.running, true)
  release()
  assert.equal((await importing).added, 2)
  assert.equal(store.importStatus().pending, 2)
  const [,second, third] = store.library().items
  store.edit(second.md5, { name: '保留' })
  assert.equal(calls, 0)
  assert.equal(store.importStatus().pending, 1)
  assert.equal((await store.captionLibrary({ batch: 'wrong' })).ok, false)
  assert.equal((await store.captionLibrary({ batch: progress.id })).total, 1)
  assert.deepEqual(store.captionStatus().pendingMd5s, [third.md5])
  const wait = async () => {
    for (let i = 0; i < 100 && store.captionStatus().running; i++) await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(store.captionStatus().running, false)
  }
  await wait()
  assert.deepEqual(store.captionStatus().pendingMd5s, [])
  assert.deepEqual(store.captionStatus(0).changed.map(i => [i.md5, i.tags]), [[third.md5, ['礼盒']]])
  assert.deepEqual(store.captionStatus(1).changed, [])
  assert.equal(store.importStatus().pending, 0)
  assert.deepEqual(store.library().items[2].tags, ['礼盒'])
  assert.deepEqual(store.library().items.map(i => i.name).slice(0, 2), ['原图', '保留'])
  assert.equal((await store.captionLibrary({ md5s: [] })).ok, false)
  assert.equal((await store.captionLibrary({ md5s: [first.item.md5, third.md5, third.md5] })).total, 2)
  assert.deepEqual(store.captionStatus().pendingMd5s, [first.item.md5, third.md5])
  await wait()
  assert.equal(calls, 3)
  await store.captionLibrary({ md5s: [third.md5] })
  store.captionCancel()
  await wait()
  assert.deepEqual(store.captionStatus().pendingMd5s, [])
  assert.equal(calls, 3)
  assert.equal(store.library().items[1].name, '保留')
})
