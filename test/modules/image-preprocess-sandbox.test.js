import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { png, animation, localAttachments } from '../helpers/preview-images.js'
import { findFfmpeg, findSharp } from '../../src/core/message/media/resize.ts'
import { imageSize, mimeOf } from '../../src/core/message/media/inspect.ts'

test('聊天沙盒：原图保留，长图切片、动图抽帧，坏图不会吞掉其它附件', async (t) => {
  if (!findFfmpeg() && !(await findSharp())) return t.skip('需要 FFmpeg 或 Sharp')
  const root = tempV2Dir(join(tmpdir(), 'aurabot-preview-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const traces = []
  const fake = createFakeDsh({
    brain: async ({ text, images, callTool, toolNames }) => {
      const videoId = text.match(/videoId=([a-f0-9-]+)/)?.[1]
      const zoom = videoId && (await callTool('aura-tool-video_frame', { videoId, frame: 1 }))
      traces.push({ text, images, zoom, toolNames })
      return '<message>已收到预览</message>'
    },
  })
  t.after(() => {
    fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const store = await localAttachments(root)
  const admit = store
    ? store.admitPromptContent.bind(store)
    : fake.ctx.attachments.admitPromptContent
  const batches = []
  const broken = png(50, 50).subarray(0, 28)
  fake.ctx.attachments.admitPromptContent = async (content) => {
    const images = content
      .filter((b) => b.type === 'image')
      .map((b) => Buffer.from(b.data, 'base64'))
    batches.push(images)
    if (!store && images.some((b) => b.equals(broken))) throw Error('损坏的图片')
    return admit(content)
  }
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      enabled: true,
      modules: { 'gif-to-grid': { enabled: true } },
      owners: [{ platform: 'sandbox', userId: '10001' }],
      voice: { enabled: false },
      chat: { maxInputWaitSec: 1 },
      media: { maxImages: 8 },
      stickers: { collect: false },
    }),
  )
  const host = process.env.AURABOT_TEST_COMPILED
    ? await import('../../lib/packages/app/index.js')
    : await import('../../packages/app/index.ts')
  const app = host.apply(fake.ctx)
  await app.ready
  const status = app.modules.status().find((m) => m.id === 'gif-to-grid')
  assert.ok(status?.running, JSON.stringify(status))
  assert.equal(status.name, '图片预处理功能')
  const wait = async (fn) => {
    for (let i = 0; i < 300; i++) {
      const result = await fn()
      if (result) return result
      await delay(100)
    }
    assert.fail('沙盒超时 ' + JSON.stringify(fake.logs.slice(-3)).slice(0, 500))
  }
  const url = await wait(async () => {
    const state = (await fake.call('/sandbox/status')).json()
    return state.connected && state.url
  })
  const inputs = [png(360, 5200), png(8100, 8000), broken, png(80, 96)]
  if (findFfmpeg()) inputs.push(animation())
  const res = await fetch(url + '/_sandbox/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'private',
      userId: '10001',
      userName: '测试',
      text: '看看这几张图片',
      files: inputs.map((bytes, i) => ({
        name: 'photo' + i + '.' + mimeOf(bytes).slice(6),
        data: 'data:' + mimeOf(bytes) + ';base64,' + bytes.toString('base64'),
      })),
    }),
  })
  assert.ok(res.ok, await res.text())
  const turn = await wait(() => traces[0])
  const images = batches[0]
  t.diagnostic(
    JSON.stringify({
      store: !!store,
      images: images?.map(imageSize),
      received: turn.images.length,
    }),
  )
  assert.match(turn.text, /从上到下第 1\/3 段/)
  assert.equal(turn.images.length, inputs.length + 1)
  assert.match(turn.text, /本轮实际附图/)
  assert.ok(images.some((b) => b.equals(inputs[3])))
  assert.ok(images.every((b) => Math.max(...Object.values(imageSize(b))) <= 2048))
  if (findFfmpeg()) assert.match(turn.text, /关键帧/)
  const state = await wait(async () => {
    const state = await (await fetch(url + '/_sandbox/state')).json()
    return (
      state.messages.some((m) => m.direction === 'out' && m.content.includes('已收到预览')) && state
    )
  })
  const inbound = state.messages.find((m) => m.direction === 'in')
  const links = [...inbound.content.matchAll(/<img src="([^"]+)"/g)]
  assert.equal(links.length, inputs.length)
  for (const [i, link] of links.entries()) {
    const data = await (await fetch(new URL(link[1], url))).arrayBuffer()
    assert.ok(Buffer.from(data).equals(inputs[i]))
  }
  const room = Object.keys(app.hub.sessions()).find((key) => key.includes('#sandbox/'))
  assert.ok(room)
  const reference = await app.hub.referenceImage({ chatId: room }, 'last')
  assert.ok(reference.equals(inputs.at(-1)))
  const link = 'https://www.bilibili.com/video/BV1YmPjzFETR/?p=2'
  const beforeShare = traces.length
  const share = await fetch(url + '/_sandbox/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'private', userId: '10001', userName: '测试', text: link }),
  })
  assert.ok(share.ok, await share.text())
  const shared = await wait(() => traces[beforeShare])
  assert.ok(shared.text.includes(link))
  assert.equal(shared.images.length, 0)
  assert.ok(shared.toolNames.includes('aura-tool-read_bilibili_video'))
  const ffmpeg = findFfmpeg()
  let video
  if (ffmpeg) {
    const bytes = execFileSync(ffmpeg, [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=10',
      '-t',
      '4',
      '-c:v',
      'mpeg4',
      '-movflags',
      'frag_keyframe+empty_moov',
      '-f',
      'mp4',
      'pipe:1',
    ])
    video = bytes
    const seen = traces.length
    const response = await fetch(url + '/_sandbox/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'private',
        userId: '10001',
        userName: '测试',
        text: '看看这段视频',
        files: [{ name: 'sample.mp4', data: 'data:video/mp4;base64,' + bytes.toString('base64') }],
      }),
    })
    assert.ok(response.ok, await response.text())
    const result = await wait(() => traces[seen])
    assert.match(result.text, /视频分镜.*videoId=/)
    assert.equal(result.images.length, 1)
    assert.ok(result.zoom?.image?.attachment, JSON.stringify(result.zoom))
  }
  const big = [png(1080, 12000, 0)]
  if (findFfmpeg()) big.push(animation(true))
  for (const [index, raw] of big.entries()) {
    assert.ok(raw.length > 8 * 1024 ** 2)
    const expected = Buffer.from(raw)
    const seen = traces.length
    await app.hub.receiveOwnerMessage(room, {
      text: '检查大图',
      image: raw,
      originId: 'large-' + index,
    })
    const result = await wait(() => traces[seen])
    assert.match(result.text, index ? /关键帧/ : /同一张长图/)
    assert.equal(result.images.length, index ? 1 : 6)
    assert.ok(expected.equals(raw))
    t.diagnostic(
      JSON.stringify({ sandbox: room, bytes: raw.length, received: result.images.length }),
    )
  }
  if (!video) return
  const stopped = (await fake.call('/save', { modules: { 'gif-to-grid': { enabled: false } } })).json()
  assert.ok(stopped.ok, stopped.message)
  const rawGif = animation()
  const before = traces.length
  const original = await fetch(url + '/_sandbox/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'private', userId: '10001', userName: '测试', text: '检查原始附件',
      files: [
        { name: 'raw.gif', data: 'data:image/gif;base64,' + rawGif.toString('base64') },
        { name: 'raw.mp4', data: 'data:video/mp4;base64,' + video.toString('base64') },
      ],
    }),
  })
  assert.ok(original.ok, await original.text())
  const rawTurn = await wait(() => traces[before])
  assert.doesNotMatch(rawTurn.text, /视频分镜|动图已按画面变化|动图仅提供首帧/)
  assert.ok(!rawTurn.toolNames.some(name => /gif_to_grid|video_frame|read_bilibili_video/.test(name)))
  assert.equal(batches.at(-1).length, 1)
  assert.ok(batches.at(-1)[0].equals(rawGif))
  const clips = await wait(() => {
    const rows = app.hub.listAssets(room).filter(row => row.kind === 'video')
    return rows.length >= 2 && rows
  })
  assert.ok((await app.hub.readAsset(room, clips[0].id)).equals(video))
})
