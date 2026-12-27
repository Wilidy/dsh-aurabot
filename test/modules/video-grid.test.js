import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { parseInbound } from '../../packages/modules/chat/events/parse.ts'
import { videoReader } from '../../packages/modules/gif-to-grid/video-input.ts'
import { Semaphore } from '../../packages/modules/gif-to-grid/engine.ts'
import { findFfmpeg } from '../../src/core/runtime/executable.ts'
import { imageSize } from '../../src/core/message/media/inspect.ts'

test('视频入站按场景分镜，同会话只下载一次，放大不跨群、不越界、不读过期缓存', async (t) => {
  const ffmpeg = findFfmpeg()
  if (!ffmpeg) return t.skip('需要 FFmpeg')
  const dir = mkdtempSync(join(tmpdir(), 'ab-frame-'))
  const file = join(dir, 'scene.mp4')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const colors = ['black', 'white', 'blue', 'yellow', 'red']
  execFileSync(ffmpeg, [
    '-loglevel',
    'error',
    ...colors.flatMap((c) => ['-f', 'lavfi', '-i', 'color=' + c + ':s=256x144:r=8:d=1']),
    '-filter_complex',
    'concat=n=5:v=1:a=0',
    '-c:v',
    'mpeg4',
    file,
  ])
  const bytes = readFileSync(file)
  const hooks = {}
  const bot = { selfId: 'bot', platform: 'qq', id: 'one' }
  const target = { platform: 'qq', type: 'group', botId: 'one', id: 'groupA' }
  const ctx = {
    config: {},
    root: { config: { enabled: true } },
    bots: { get: () => bot },
    logger: { debug() {} },
    chat: { canReadMedia: () => true },
    on: (key, fn) => {
      hooks[key] = fn
    },
    harness: {
      attachments: {
        admitPromptContent: async ([image]) => {
          const size = imageSize(Buffer.from(image.data, 'base64'))
          assert.ok(size.width > 384)
          return [{ type: 'image', attachment: 'test-frame' }]
        },
      },
    },
  }
  let biliDownloads = 0
  let now = 0,
    downloads = 0
  const build = videoReader(ctx, new Semaphore(2), () => ({}), {
    media: () => dir,
    readBili: async (video, limit) => {
      biliDownloads++
      assert.equal(video.id, 'BV1YmPjzFETR')
      assert.ok(limit <= 60 * 1024 ** 2)
      return bytes
    },
    now: () => now,
    download: async (el, _bot, options) => {
      downloads++
      assert.equal(options.allowLocal, false)
      assert.equal(el.attrs.url, 'https://example.org/test.mp4')
      return bytes
    },
  })
  t.after(hooks.dispose)
  const incoming = async (url = 'https://example.org/test.mp4') => {
    const draft = {
      ...target,
      channelId: target.id,
      userId: 'user',
      bot,
      elements: [{ type: 'video', attrs: { url } }],
    }
    await hooks['before-parse'](draft)
    assert.equal(draft.elements[0].attrs.url, url)
    return parseInbound(draft)
  }
  const [a, b] = await Promise.all([incoming(), incoming()])
  assert.equal(a.text, b.text)
  assert.match(a.text, /3×3.*0、1、2、3、4/)
  assert.equal(downloads, 1)
  const image = Buffer.from(a.images[0].attrs.url.split(',')[1], 'base64')
  const size = imageSize(image)
  assert.equal(size.width, size.height)
  const videoId = a.text.match(/videoId=([a-f0-9-]+)/)[1]
  const zoom = (frame, id = target.id) =>
    build({ target: { ...target, id }, selfId: bot.selfId })[0].execute({ videoId, frame })
  assert.equal((await zoom(1, 'other')).ok, false)
  assert.equal((await zoom(6)).ok, false)
  assert.equal((await zoom(1)).ok, true)
  assert.equal((await zoom(5)).ok, true)
  assert.equal(downloads, 1)
  const share = 'https://www.bilibili.com/video/BV1YmPjzFETR/?p=2&share_source=qq'
  const card = { meta: { detail_1: { qqdocurl: share } } }
  for (const element of [
    { type: 'text', attrs: { content: share } },
    { type: 'json', attrs: { data: JSON.stringify(card) } },
    { type: 'video', attrs: { url: share } },
  ]) {
    const draft = { ...target, channelId: target.id, userId: 'user', bot, elements: [element] }
    await hooks['before-parse'](draft)
    const msg = parseInbound(draft)
    assert.equal(msg.media.length, 0)
    assert.match(msg.text, /BV1YmPjzFETR.*p=2/)
    if (element.type !== 'text') assert.doesNotMatch(msg.text, /share_source/)
  }
  assert.equal(biliDownloads, 0)
  assert.equal(downloads, 1)
  const tools = build({ target, selfId: bot.selfId })
  const read = tools.find((tool) => tool.name === 'aura-tool-read_bilibili_video')
  const [grid, cached] = await Promise.all([
    read.execute({ source: share }),
    read.execute({
      source: 'bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1YmPjzFETR&p=2&autoplay=true',
    }),
  ])
  assert.ok(grid.ok, grid.message)
  assert.equal(grid.videoId, cached.videoId)
  assert.equal(read.output.render({}, grid)[1].type, 'image')
  assert.equal(biliDownloads, 1)
  assert.ok((await tools[0].execute({ videoId: grid.videoId, frame: 2 })).ok)
  assert.equal(biliDownloads, 1)
  assert.notEqual((await read.execute({ source: 'BV1YmPjzFETR' })).videoId, grid.videoId)
  assert.equal(biliDownloads, 2)
  now += 1800001
  assert.equal((await zoom(1)).ok, false)
  assert.match((await incoming(pathToFileURL(file).href)).text, /视频分镜/)
  assert.equal(downloads, 1)
  const bad = join(dir, 'invalid.mp4')
  writeFileSync(bad, 'invalid')
  assert.match((await incoming(bad)).text, /抽帧失败/)
  assert.match((await incoming(process.execPath)).text, /抽帧失败/)
  ctx.config.processVideo = false
  assert.equal((await read.execute({ source: share })).ok, false)
  assert.equal(biliDownloads, 2)
  const original = await incoming()
  assert.equal(original.text, '[视频]')
  assert.deepEqual(original.images, [])
  assert.equal(build({ target, selfId: bot.selfId }).length, 0)
  assert.equal(downloads, 1)
  await hooks.dispose()
  ctx.config.processVideo = true
  assert.deepEqual((await incoming()).images, [])
  assert.equal(downloads, 1)
  assert.ok(existsSync(file))
})
