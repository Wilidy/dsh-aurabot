import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { png, animation, localAttachments } from '../helpers/preview-images.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createImageReader } from '../../packages/modules/chat/media/images.ts'
import { createImageNotes } from '../../packages/modules/chat/media/image-notes.ts'
import { apply } from '../../packages/modules/gif-to-grid/index.ts'
import { gifBufferToGrid } from '../../packages/modules/gif-to-grid/engine.ts'
import { askModel } from '../../src/core/llm/index.ts'
import { admitModelImages } from '../../src/core/message/media/admission.ts'
import { imageSize, mimeOf } from '../../src/core/message/media/inspect.ts'
import { convertsGif, modelPreviews, previewLimits, regions } from '../../src/core/message/media/preview.ts'
import {
  findFfmpeg,
  findSharp,
  shrinkImage,
  imageToolBlock,
} from '../../src/core/message/media/img.ts'

const digest = (b) => createHash('sha256').update(b).digest('hex')
const block = (b) => ({ type: 'image', data: b.toString('base64'), mediaType: mimeOf(b) })
const decode = (part) => Buffer.from(part.data, 'base64')
const images = (result) => result.blocks.filter((b) => b.type === 'image')
const echo = { admitPromptContent: async (content) => content }
const converter = Boolean(findFfmpeg() || (await findSharp()))
function enable(attachments = echo, config = {}, service) {
  const harness = { attachments }
  let dispose
  apply({
    harness,
    config,
    root: { config: {} },
    get: () => service,
    provide() {},
    tool() {},
    on(event, fn) {
      if (event === 'dispose') dispose = fn
    },
  })
  return { harness, dispose }
}
async function read(raw) {
  const account = {}
  const reader = createImageReader({
    getConfig: () => ({}),
    currentMedia: () => account,
    bot: () => undefined,
    recentMediaOf: () => [],
    log: console,
  })
  const [part] = await reader.imagesOf({
    media: [{ type: 'image', attrs: { url: 'base64://' + raw.toString('base64') } }],
  })
  assert.ok(part)
  assert.equal(digest(decode(part)), digest(raw))
  return { type: 'image', ...part }
}

test('后台模型调用也会切分长图，并隔离被宿主拒绝的附件', { skip: !converter }, async () => {
  const bad = block(png(64, 64))
  const { harness } = enable({
    async admitPromptContent(parts) {
      if (parts.some((p) => p.data === bad.data)) throw Error('附件被拒绝')
      return parts
    },
  })
  let content
  harness.llm = {
    async *stream(params) {
      content = params.messages.at(-1).content
      yield { type: 'text-delta', text: 'ok' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  assert.equal(
    await askModel(harness, {
      model: { provider: 'p', model: 'm' },
      text: '读图',
      images: [block(png(240, 5000)), bad],
    }),
    'ok',
  )
  assert.equal(content.filter((p) => p.type === 'image').length, 3)
  assert.ok(content.every((p) => p.data !== bad.data))
})

test('三个媒体选项互相独立，关闭长图分段仍能处理 GIF，反之亦然', { skip: !findFfmpeg() }, async () => {
  const config = { splitLongImages: false, processVideo: false }
  const { harness } = enable(echo, config)
  const preview = (data) => modelPreviews(harness, data, { ...previewLimits(null), slots: 6 })
  const long = png(200, 5000)
  const gif = animation()
  assert.equal((await preview(long)).length, 1)
  assert.match((await preview(gif))[0].note, /关键帧/)
  Object.assign(config, { splitLongImages: true, autoConvertInbound: false })
  assert.equal((await preview(long)).length, 3)
  assert.doesNotMatch((await preview(gif))[0].note || '', /关键帧/)
})

test('长图分段覆盖首尾，横竖方向都重叠，有限张数下不裁掉尾部', () => {
  for (const vertical of [true, false]) {
    const axis = vertical ? 'top' : 'left'
    const length = vertical ? 'height' : 'width'
    const cuts = regions(vertical ? 1080 : 20000, vertical ? 20000 : 1080, 2048, 6)
    assert.equal(cuts.length, 6)
    assert.equal(cuts[0][axis], 0)
    assert.equal(cuts.at(-1)[axis] + cuts.at(-1)[length], 20000)
    for (let i = 1; i < cuts.length; i++) {
      const previous = cuts[i - 1]
      assert.ok(previous[axis] < cuts[i][axis])
      assert.ok(previous[axis] + previous[length] > cuts[i][axis])
    }
  }
  assert.deepEqual(regions(2048, 2048, 2048, 6), [])
})

test(
  '聊天静态图同时受像素、总面积和字节约束，兼容旧版 Harness 的 8192 上限',
  { skip: !converter },
  async (t) => {
    const host = await localAttachments(tempV2Dir(join(tmpdir(), 'aura-limits-')), {
      maxImageDimension: 8192,
    })
    const { harness } = enable()
    for (const [w, h, level] of [
      [2222, 1600, 6],
      [8100, 8000, 6],
      [80, 66000, 6],
      [1080, 12000, 6],
      [1080, 12000, 0],
      [5000, 1000, 0],
    ]) {
      const raw = png(w, h, level)
      if (w === 1080 && level === 0) assert.ok(raw.length > 8 * 1024 ** 2)
      if (w === 8100 || h === 66000) assert.ok(raw.length < 500 * 1024)
      const before = digest(raw)
      const part = await read(raw)
      const out = await admitModelImages(harness, [part])
      const parts = images(out)
      assert.ok(parts.length > 0, w + 'x' + h)
      if (h >= 12000) assert.equal(parts.length, 6)
      let pixels = 0
      const sizes = []
      for (const piece of parts) {
        const bytes = decode(piece)
        const size = imageSize(bytes)
        assert.ok(size.width > 0 && size.height > 0)
        assert.ok(Math.max(size.width, size.height) <= 2048)
        assert.ok(bytes.length <= 8 * 1024 ** 2)
        pixels += size.width * size.height
        sizes.push([size.width, size.height])
      }
      assert.ok(pixels <= 16 * 1024 ** 2)
      if (host) {
        if (w === 8100 || h > 8192)
          await assert.rejects(
            host.admitPromptContent([block(raw)]),
            (e) => e.code === (w === 8100 ? 'IMAGE_TOO_MANY_PIXELS' : 'IMAGE_DIMENSION_TOO_LARGE'),
          )
        const accepted = await host.admitPromptContent(out.blocks)
        assert.equal(accepted.filter((b) => b.attachment).length, parts.length)
      }
      assert.equal(digest(raw), before)
      assert.equal(digest(decode(part)), before)
      t.diagnostic(JSON.stringify({ w, h, bytes: raw.length, sizes }))
    }
  },
)

test('解码横竖长图的切片，灰阶从黑到白，交界处存在重叠', { skip: !findFfmpeg() }, async () => {
  const { harness } = enable()
  for (const horizontal of [true, false]) {
    const raw = horizontal ? png(3000, 96, 6, true) : png(96, 3000)
    const out = await admitModelImages(harness, [block(raw)])
    const samples = images(out).map((image) => {
      const pixels = execFileSync(
        findFfmpeg(),
        ['-loglevel', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'],
        { input: decode(image), windowsHide: true },
      )
      return [pixels[0], pixels.at(-1)]
    })
    assert.equal(samples.length, 2)
    const [[first, end], [start, last]] = samples
    assert.ok(first < 5 && last > 249, JSON.stringify(samples))
    assert.ok(first < start && start < end && end < last, JSON.stringify(samples))
    assert.ok(end - start < 15, JSON.stringify(samples))
  }
})

test('FFmpeg 单独处理纵向和横向图片，两边均受限', { skip: !findFfmpeg() }, async () => {
  for (const [w, h] of [
    [360, 12000],
    [12000, 360],
  ]) {
    const data = await shrinkImage(png(w, h), 2048, findFfmpeg())
    assert.ok(data)
    const size = imageSize(data)
    assert.equal(Math.max(size.width, size.height), 2048)
  }
})

test(
  '超过 8 MiB 的 GIF 在收图后仍可抽帧，静态网格优先于单帧压缩',
  { skip: !findFfmpeg() },
  async (t) => {
    const raw = animation(true)
    const before = digest(raw)
    assert.ok(raw.length > 8 * 1024 ** 2)
    const part = await read(raw)
    assert.equal(part.mediaType, 'image/gif')
    const { harness } = enable()
    const out = await admitModelImages(harness, [part])
    assert.match(out.blocks[0].text, /关键帧/)
    const [grid] = images(out)
    assert.equal(grid.mediaType, 'image/jpeg')
    assert.ok(decode(grid).length <= 960 * 1024)
    const store = await localAttachments(tempV2Dir(join(tmpdir(), 'aura-gif-')))
    if (store)
      assert.equal(
        (await store.admitPromptContent(out.blocks)).filter((b) => b.attachment).length,
        1,
      )
    assert.equal(digest(decode(part)), before)
    t.diagnostic([raw.length, out.blocks[0].text, decode(grid).length].join(' '))
  },
)

test('网格最终产物仍然超限时拒绝交付，即便 FFmpeg 命令成功', async () => {
  await assert.rejects(
    gifBufferToGrid(Buffer.from('GIF89a'), {
      maxSizeKb: 64,
      runFfmpeg: async (args) => {
        if (args.at(-1) === 'pipe:1') return { stdout: Buffer.alloc(4096) }
        writeFileSync(args.at(-1), Buffer.alloc(65537))
        return { stdout: Buffer.alloc(0) }
      },
    }),
    /体积上限/,
  )
})

test('未启用、关闭抽帧或卸载图片预处理时，原始 GIF 交给宿主，不附带首帧提示', { skip: !findFfmpeg() }, async () => {
  const raw = animation()
  const disabled = enable(echo, { autoConvertInbound: false })
  const unloaded = enable()
  assert.equal(convertsGif(unloaded.harness), true)
  unloaded.dispose()
  const notes = createImageNotes()
  notes.remember(raw, raw, true, '动图')
  for (const host of [{ attachments: echo }, disabled.harness, unloaded.harness]) {
    const review = await notes.prepare([block(raw)], undefined, {
      preserveGif: !convertsGif(host),
      recognize: async () => ({ name: '小猫打招呼' }),
    })
    assert.equal(review.needsReview, false)
    const out = await admitModelImages(host, review.blocks)
    assert.deepEqual(out.blocks, [block(raw)])
  }
})

test('抽帧失败只降级当前图，卸载插件后不再切片', { skip: !findFfmpeg() }, async () => {
  const raw = animation()
  {
    let calls = 0
    const { harness, dispose } = enable(echo, {}, {
      async run() {
        calls++
        throw Error('转换失败')
      },
    })
    const out = await admitModelImages(harness, [block(raw), block(png(24, 32))])
    assert.equal(calls, 1)
    assert.match(out.blocks[0].text, /首帧/)
    assert.deepEqual(
      images(out).map((b) => b.mediaType),
      ['image/jpeg', 'image/png'],
    )
    dispose()
    assert.equal(images(await admitModelImages(harness, [block(png(360, 9000))])).length, 1)
  }
})

test(
  '预留后续图片位置，原图相同名称可用于编辑，超长截图不污染下一张图的表情标记',
  { skip: !converter },
  async () => {
    const attachments = {
      ...echo,
      imageLimits: { maxImagesPerMessage: 3, maxImagePixels: 800000, maxMessageImageBytes: 800000 },
    }
    const { harness } = enable(attachments)
    const shot = png(512, 7000),
      sticker = png(36, 36)
    const input = [{ ...block(shot), name: 'qqref-100-1' }, block(sticker)]
    const notes = createImageNotes()
    const review = await notes.prepare(input, { items: [] })
    const out = await admitModelImages(harness, review.blocks)
    assert.deepEqual(out.origins, [-1, -1, 1])
    assert.deepEqual(
      images(out).map((b) => b.name),
      ['qqref-100-1', 'qqref-100-1', undefined],
    )
    assert.ok(
      images(out).every((b) => {
        const size = imageSize(decode(b))
        return size.width * size.height <= 800000
      }),
    )
    review.complete(
      '<sticker-note image="1" description="误标"/><sticker-note image="3" description="点赞"/>',
      out.origins,
    )
    const retry = await admitModelImages(harness, [
      block(Buffer.from('invalid')),
      ...input,
      block(png(60, 60)),
    ])
    assert.deepEqual(retry.origins, [1, 2, 3])
    assert.equal(notes.inspect(shot).description, '')
    assert.equal(notes.inspect(sticker).description, '点赞')
  },
)

test('批量拒绝按原位置重试，预处理超限与单图异常互不影响，全部失败仍保留文字', async () => {
  const ok = block(png(2, 2)),
    bad = block(png(3, 3)),
    other = block(png(4, 4))
  const huge = png(4, 4)
  huge.writeUInt32BE(200000, 16)
  const { harness } = enable({
    async admitPromptContent(parts) {
      if (parts.some((b) => b.data === bad.data)) throw Error('附件损坏')
      return parts
    },
  })
  const text = { type: 'text', text: '原始消息' }
  const out = await admitModelImages(harness, [text, ok, bad, block(huge), other])
  assert.deepEqual(
    images(out).map((b) => b.data),
    [ok.data, other.data],
  )
  assert.deepEqual(out.origins, [0, 3])
  assert.match(out.blocks.at(-1).text, /实际附图 2 张/)
  const failed = await admitModelImages(harness, [bad, text])
  assert.equal(failed.blocks[0].text, text.text)
  assert.match(failed.blocks[1].text, /未送达/)
})

test('工具预览遵守单图限制，无法压至阈值时不提交原始大图', { skip: !converter }, async () => {
  const calls = []
  const { harness } = enable({
    async admitPromptContent(parts) {
      calls.push(decode(parts[0]))
      return [{ type: 'image', attachment: { attachmentId: 'ok' } }]
    },
  })
  const raw = png(720, 12000)
  const out = await imageToolBlock(harness, raw)
  assert.ok(out.attachment)
  assert.equal(imageSize(calls[0]).height, 1024)
  assert.ok(calls[0].length <= 500 * 1024)
  assert.equal(await imageToolBlock(harness, raw, { maxBytes: 8 }), null)
  assert.equal(calls.length, 1)
  const previews = await modelPreviews(harness, png(32, 32), { ...previewLimits(null), slots: 1 })
  assert.equal(previews[0].bytes.length, png(32, 32).length)
})
