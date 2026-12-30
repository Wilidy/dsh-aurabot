import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { findFfmpeg } from '../../src/core/runtime/executable.ts'
import { Semaphore } from '../../packages/modules/gif-to-grid/engine.ts'
import { layout, manifest, planVideo, selectFrames } from '../../packages/modules/gif-to-grid/timeline.ts'
import { offloadVideoSheets, videoSheetName } from '../../packages/modules/gif-to-grid/offload.ts'
import { temporary, videoService } from '../../packages/modules/gif-to-grid/video.ts'
import { videoReader } from '../../packages/modules/gif-to-grid/video-input.ts'

test('自动浏览、标准、精读按片段预算分镜，显式限制不超过四页', () => {
  for (const [mode, end, frames] of [
    ['quick', 3600, 10], ['standard', 360, 10], ['standard', 361, 20],
    ['deep', 180, 20], ['deep', 3600, 40],
  ]) {
    assert.equal(planVideo(4000, { mode, from: 80, to: 80 + end, perSheet: 10 }).frames, frames)
  }
  assert.equal(planVideo(180, { mode: 'quick', frames: 40, perSheet: 3 }).frames, 3)
  assert.equal(planVideo(180, { mode: 'standard', frames: 40, perSheet: 3 }).frames, 12)
  assert.equal(planVideo(15, { to: 80 }).to, 15)
  for (const bad of [{ mode: 'bad' }, { from: -1 }, { to: NaN }, { from: 9, to: 8 },
    { from: 20 }, { perSheet: 11 }, { frames: 41 }, { frames: 0.8 }])
    assert.throws(() => planVideo(20, bad))
})

test('五分钟画面左上角的跳动计时器不挤占分镜，四帧预算仍包含前后两次短暂插镜', () => {
  const samples = Array.from({ length: 1200 }, (_, i) => {
    const second = i / 4
    const color = second < 50 ? 30 : second < 52 ? 140 : second < 210 ? 30
      : second < 251 ? 65 : second < 253 ? 150 : 65
    const rgb = Buffer.alloc(32 * 24 * 3, color)
    for (let y = 0; y < 4; y++) rgb.fill(color + i % 11, 32 * y * 3, (32 * y + 8) * 3)
    return { second, rgb }
  })
  const plan = planVideo(300, { mode: 'deep', perSheet: 2 })
  assert.deepEqual(selectFrames(samples, plan).map(f => f.from), [0, 50, 52, 210, 251, 253])
  const tight = selectFrames(samples, { ...plan, frames: 4 })
  assert.deepEqual(tight.map(f => f.from), [0, 50, 251, 253])
})

test('深色录屏仅局部文字变化也保留，静帧去重，时间清单按页标记，超出片段的字幕不泄漏', () => {
  const base = Buffer.alloc(32 * 24 * 3, 20)
  const typed = Buffer.from(base)
  for (let y = 4; y < 8; y++) typed.fill(75, (32 * y + 4) * 3, (32 * y + 12) * 3)
  const frames = [base, base, typed, typed, base, base].map((rgb, i) => ({ rgb, second: i + 10 }))
  const picked = selectFrames(frames, planVideo(90, { from: 10, to: 16 }), [
    { from: 0, to: 10, text: '片段之外' }, { from: 12, to: 14, text: '新增函数' },
    { from: 16, to: 19, text: '片段之外' },
  ])
  assert.deepEqual(picked.map(p => p.second), [11, 13, 15])
  assert.match(manifest(picked, 2), /图1 #2 13 秒 .*新增函数\n图2 #3 15 秒/)
  assert.doesNotMatch(manifest(picked, 2), /之外/)
  assert.throws(() => selectFrames([frames[1], frames[1]], planVideo(90)))
})

test('横屏、竖屏和方形分镜按时间排布，预留标签空间，任意两格不重叠', () => {
  for (const aspect of [9 / 16, 1, 16 / 9, 3.2]) for (let n = 1; n <= 10; n++) {
    const points = Array.from({ length: n }, (_, i) => ({ from: i * i, to: (i + 1) ** 2 }))
    const { width, height, tiles } = layout(points, aspect, 720)
    assert.equal(tiles.length, n)
    assert.ok(width <= 2048 && height <= 2048)
    for (const [i, a] of tiles.entries()) {
      assert.ok(a.x >= 0 && a.width > 0 && a.x + a.width <= width)
      assert.ok(a.y >= 0 && a.height > 0 && a.y + a.height + 24 <= height)
      for (const b of tiles.slice(i + 1))
        assert.ok(a.y + a.height + 24 <= b.y || (a.y === b.y && a.x + a.width <= b.x))
    }
  }
})

test('分镜退出上下文只处理已看过的图片，不重扫普通聊天，保留用户原图、失败轮和迟到结果', async () => {
  let receive, dispose, reads = 0, flushes = 0
  const seen = []
  const session = {
    id: 'a', append: (name, data) => seen.push([name, data.targets]),
    surface: { get nodes() { reads++; return [2, 5, 6, 9, 12] },
      deriveEventMessage: e => e.data.message ?? e.data },
  }
  const ctx = {
    harness: { sessions: { get: () => session, flush: async () => { flushes++ } },
      on: (_, fn) => { receive = fn; return () => { receive = null } } },
    scope: { isActive: true }, chat: { chatOfSession: () => 'x' },
    on: (_, fn) => { dispose = fn }, logger: { debug: assert.fail },
  }
  offloadVideoSheets(ctx)
  const send = (type, seq, data = {}) => receive(session, { type, seq, data })
  const image = { type: 'image', attachment: { name: 'normal.jpg' } }
  const sheet = { type: 'image', attachment: { name: videoSheetName('7cc574ff-969b-41ff-89fb-ea14bc440924', 1) } }
  const done = seq => send('turn/end', seq, { reason: { kind: 'completed' } })
  send('user/message', 2, { content: [image] })
  done(3)
  await tick()
  assert.equal(reads, 0)
  send('user/message', 5, { content: [image, { type: 'text' }, sheet, { ...sheet, offloaded: true }] })
  send('tool/result', 6, { message: { content: [sheet, image] } })
  send('assistant/message', 7)
  send('turn/end', 8, { reason: { kind: 'error' } })
  send('tool/result', 9, { message: { content: [sheet] } })
  done(10)
  assert.deepEqual(seen, [])
  await tick()
  assert.deepEqual(seen, [['image/offload', [{ seq: 5, imageIndexes: [1] }, { seq: 6, imageIndexes: [0] }]]])
  send('assistant/message', 11)
  done(12)
  await tick()
  assert.deepEqual(seen[1], ['image/offload', [{ seq: 9, imageIndexes: [0] }]])
  assert.equal(flushes, 2)
  dispose()
  assert.equal(receive, null)
})

test('FFmpeg 读取五分钟原片和字幕，捕获两处两秒镜头，支持按区间重读与中断', async t => {
  const ffmpeg = findFfmpeg()
  if (!ffmpeg) return t.skip('需要 FFmpeg')
  await temporary(async dir => {
    const file = join(dir, 'clip.mkv')
    const sub = join(dir, 'captions.srt')
    writeFileSync(sub, '1\n00:00:50,000 --> 00:00:52,000\n第一次闪现\n\n2\n00:04:11,000 --> 00:04:13,000\n第二次闪现\n\n')
    execFileSync(ffmpeg, ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i',
      "color=c=blue:s=160x90:r=4:d=300,drawbox=w=iw:h=ih:color=orange:t=fill:enable='gte(t,50)*lt(t,52)'," +
      "drawbox=w=iw:h=ih:color=red:t=fill:enable='gte(t,251)*lt(t,253)'",
      '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=300', '-i', sub,
      '-c:v', 'mpeg4', '-c:a', 'pcm_s16le', '-c:s', 'srt', file], { windowsHide: true })
    const bytes = readFileSync(file)
    const opts = () => ({ ffmpegPath: ffmpeg, cellMaxSide: 320 })
    const svc = videoService(new Semaphore(2), opts)
    const result = await svc.read(bytes, { mode: 'deep', perSheet: 2 })
    assert.deepEqual(result.frames.map(f => f.second), [25, 51, 151.5, 252, 276.5])
    assert.equal(result.sheets.length, 3)
    assert.match(result.manifest, /第一次闪现/)
    assert.match(result.manifest, /第二次闪现/)
    assert.equal(result.approximate, false)
    const zoom = await svc.read(bytes, { from: 249, to: 256 })
    assert.ok(zoom.frames.every(f => f.second >= 249 && f.second < 256))
    assert.match(zoom.manifest, /第二次闪现/)
    assert.doesNotMatch(zoom.manifest, /第一次闪现/)
    await assert.rejects(svc.read(bytes, { signal: AbortSignal.abort() }), { name: 'AbortError' })

    const hooks = {}, bot = { selfId: 's1' }
    const target = { platform: 'discord', type: 'group', id: 'test-channel', botId: 'test-instance' }
    let vision = 0, calls = 0
    const chunks = []
    const ctx = {
      config: {}, root: { config: { enabled: true } }, chat: { canReadMedia: () => true },
      bots: { get: () => bot }, on: (k, fn) => { hooks[k] = fn }, logger: { debug() {} },
      ask: async ({ images, noTools }) => {
        vision++
        assert.equal(noTools, true)
        assert.equal(images.length, 1)
        return '画面文字'
      },
      get: name => name === 'asr' && { active: () => true, transcribeWav: async wav => {
        assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
        assert.equal(wav.readUInt32LE(4), wav.length - 8)
        chunks.push(wav.length)
        return '测试转写 ' + ++calls
      } },
    }
    const builder = videoReader(ctx, new Semaphore(2), opts, { media: () => dir })
    try {
      const draft = { ...target, userId: 'test', channelId: target.id, elements: [{ type: 'video', attrs: { url: file } }] }
      await hooks['before-parse'](draft)
      const hint = draft.elements[0].children[0].attrs.hint
      const videoId = hint.match(/videoId=([\da-f-]+)/)?.[1]
      assert.ok(videoId, hint)
      const tools = builder({ target, selfId: bot.selfId })
      const invoke = (name, args) => tools.find(tool => tool.name === 'aura-tool-' + name).execute({ videoId, ...args })
      const sub = await invoke('video_subtitle', { from: 50, to: 53 })
      assert.match(sub.message, /第一次闪现/)
      assert.doesNotMatch(sub.message, /第二次闪现/)
      assert.equal(vision + calls, 0)
      const ocr = () => invoke('video_ocr', { from: 50, to: 52 })
      assert.deepEqual((await Promise.all([ocr(), ocr()])).map(r => r.ok), [true, true])
      assert.equal(vision, 1)
      const transcript = await invoke('video_transcribe', { from: 10, to: 151 })
      assert.equal(transcript.ok, true)
      assert.match(transcript.message, /从第 130 秒/)
      assert.equal(chunks.length, 4)
      assert.ok(chunks.every(n => n >= 960000 && n < 961000), JSON.stringify(chunks))
      assert.equal((await invoke('video_transcribe', { from: 10, to: 40 })).ok, true)
      assert.equal(calls, 4)
    } finally { await hooks.dispose() }
  })
})
