import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageSize } from '../../../src/core/message/media/inspect.ts'
import type { VideoCue, VideoPlan, VideoPoint, VideoReading, VideoRequest, VideoUnderstanding } from '../../sdk/aurabot.js'
import { invokeFfmpeg, type GifGridOptions, type Semaphore } from './engine.ts'
import { cleanCues, layout, manifest, millis, planVideo, selectFrames } from './timeline.ts'
import { labels } from './labels.ts'

const maxSize = 60 * 1024 ** 2
const base = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-filter_threads', '1']
const formats = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,flv,mpegts,mpeg,asf'
function input(file: string, from = 0, duration?: number) {
  return [
    '-protocol_whitelist', 'file', '-format_whitelist', formats, '-threads', '2',
    ...(from > 0 ? ['-ss', String(from)] : []),
    ...(duration ? ['-t', String(duration)] : []), '-i', file,
  ]
}
const visual = ['-map', '0:V:0', '-an', '-sn', '-dn']
const jpeg = ['-frames:v', '1', '-c:v', 'mjpeg', '-threads', '1', '-q:v', '4', '-f', 'image2pipe', 'pipe:1']

export type VideoInfo = { duration: number; width: number; height: number; audio: boolean; subtitles: boolean }
export type Shot = VideoPoint & { jpeg: Buffer }

export async function temporary<T>(run: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'aurabot-storyboard-'))
  try { return await run(dir) } finally { await rm(dir, { force: true, recursive: true, maxRetries: 3 }) }
}

// The desktop installer may only ship ffmpeg. Reading the demuxer's header avoids
// requiring a separately installed ffprobe or trusting a page-supplied duration.
export async function probeVideo(file: string, options: GifGridOptions): Promise<VideoInfo> {
  const { stderr } = await invokeFfmpeg([
    ...base, '-loglevel', 'info', ...input(file), ...visual, '-frames:v', '1', '-f', 'null', '-',
  ], options)
  const info = stderr.toString().split('Output #')[0]
  const t = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(info)
  const size = /Video:.*?\b(\d{2,5})x(\d{2,5})\b/.exec(info)
  let duration = t ? +t[1] * 3600 + +t[2] * 60 + +t[3] : 0
  if (!duration) {
    // Fragmented MP4 / streaming WebM can lack a duration. Copy packets without decoding.
    const { stdout } = await invokeFfmpeg([
      ...base, ...input(file), ...visual, '-c:v', 'copy', '-progress', 'pipe:1', '-f', 'null', '-',
    ], options)
    duration = Number([...stdout.toString().matchAll(/out_time_us=(\d+)/g)].at(-1)?.[1]) / 1e6
  }
  if (!Number.isFinite(duration) || duration <= 0) throw Error('无法确定视频时长')
  return { duration: millis(duration), width: Number(size?.[1] || 0), height: Number(size?.[2] || 0),
    audio: /Stream #.*Audio:/.test(info), subtitles: /Stream #.*Subtitle:/.test(info) }
}

export async function videoFrame(file: string, second: number, options: GifGridOptions, side = 1600) {
  if (!Number.isFinite(second) || second < 0) throw Error('取帧时间无效')
  const { stdout } = await invokeFfmpeg([
    ...base, ...input(file, second), ...visual,
    '-vf', 'scale=' + side + ':' + side + ':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1',
    ...jpeg,
  ], options)
  if (stdout[0] !== 255 || stdout[1] !== 216 || stdout.length > 4 * 1024 ** 2) throw Error('没有可用画面')
  return stdout
}

export async function audioWindow(file: string, from: number, to: number, options: GifGridOptions) {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from || to - from > 31)
    throw Error('转写时间无效')
  // Decode through the packet straddling a chunk boundary. Seeking exactly to
  // the start in Matroska can otherwise drop the first few milliseconds.
  const seek = Math.max(0, from - 1)
  const { stdout } = await invokeFfmpeg([
    ...base, ...input(file, seek), '-ss', String(millis(from - seek)), '-t', String(millis(to - from)),
    '-map', '0:a:0', '-vn', '-dn', '-sn',
    '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1',
  ], options)
  if (stdout.length < 80 || stdout.length > 1_000_000) throw Error('视频片段没有可用音轨')
  // ffmpeg streams WAV with unknown lengths. Fix the RIFF and data sizes before ASR.
  const data = stdout.indexOf('data', 12, 'ascii')
  if (data >= 12 && data < 1024 && stdout.length > data + 8) {
    stdout.writeUInt32LE(stdout.length - 8, 4)
    stdout.writeUInt32LE(stdout.length - data - 8, data + 4)
  }
  return stdout
}

export async function embeddedCues(file: string, options: GifGridOptions): Promise<VideoCue[]> {
  const { stdout } = await invokeFfmpeg([
    ...base, ...input(file), '-map', '0:s:0', '-vn', '-dn', '-an',
    '-c:s', 'srt', '-fs', '1000000', '-f', 'srt', 'pipe:1',
  ], options)
  const time = (s: string) => s.replace(',', '.').split(':').reduce((n, part) => n * 60 + Number(part), 0)
  const cues: VideoCue[] = []
  for (const group of stdout.toString('utf8').split(/\r?\n\r?\n/)) {
    const m = /([\d:,]+)\s+-->\s+([\d:,]+)[^\n]*\n([\s\S]+)/.exec(group)
    if (m) cues.push({ from: time(m[1]), to: time(m[2]), text: m[3].replace(/<[^>]*>/g, '') })
  }
  return cues
}

function fallback(plan: VideoPlan, cues: VideoCue[] = []) {
  const span = (plan.to - plan.from) / plan.frames
  return Array.from({ length: plan.frames }, (_, i) => {
    const from = millis(plan.from + span * i), to = millis(plan.from + span * (i + 1))
    const second = millis((from + to) / 2)
    const cue = cues.find(c => c.from <= second && c.to > second)
    return { from, to, second, ...(cue ? { caption: cue.text.slice(0, 180) } : {}) }
  })
}

async function scout(file: string, plan: VideoPlan, options: GifGridOptions, cues?: VideoCue[]) {
  const span = plan.to - plan.from
  const rate = plan.mode === 'deep' ? 4 : span < 30 ? 4 : 2
  const count = Math.max(1, Math.min(1800, Math.ceil(span * rate)))
  const fps = (count * 1000) + '/' + Math.round(span * 1000)
  const { stdout } = await invokeFfmpeg([
    ...base, ...input(file, plan.from, span), ...visual, '-vf',
    'fps=' + fps + ':round=up,scale=32:24:flags=area,format=rgb24',
    '-frames:v', String(count), '-threads', '1', '-f', 'rawvideo', 'pipe:1',
  ], options)
  const stride = 32 * 24 * 3
  const n = Math.floor(stdout.length / stride)
  if (!n || n < count * 0.92) return []
  const samples = Array.from({ length: n }, (_, i) => ({
    second: millis(plan.from + i * span / count),
    rgb: stdout.subarray(i * stride, (i + 1) * stride),
  }))
  return selectFrames(samples, plan, cues, options.changeThreshold)
}

export async function compose(
  shots: Shot[], perSheet: number, options: GifGridOptions, cropSubtitles = false,
): Promise<Buffer[]> {
  if (!shots.length || shots.length > 40 || !Number.isInteger(perSheet) || perSheet < 1 || perSheet > 10)
    throw Error('分镜数量无效')
  return temporary(async dir => {
    const result: Buffer[] = []
    for (let offset = 0; offset < shots.length; offset += perSheet) {
      const group = shots.slice(offset, offset + perSheet)
      const files: string[] = []
      for (const shot of group) {
        const { width, height } = imageSize(shot.jpeg)
        if (!width || !height || width * height > 12_000_000 || shot.jpeg.length > 4 * 1024 * 1024 ||
            !Number.isFinite(shot.second) || shot.second < 0 || shot.jpeg[0] !== 255 || shot.jpeg[1] !== 216)
          throw Error('分镜图片无效')
        const file = join(dir, String(files.length) + '.jpg')
        await writeFile(file, shot.jpeg)
        files.push(file)
      }
      const { width, height } = imageSize(group[0].jpeg)
      const box = layout(group, width / height * (cropSubtitles ? 2.5 : 1),
        cropSubtitles ? 720 : options.cellMaxSide || 384)
      const overlay = join(dir, 'labels.pam')
      await writeFile(overlay, labels(box, group, offset))
      async function render() {
        const filters = box.tiles.map((cell, i) => {
          const w = cell.width - 2, h = cell.height - 2
          return '[' + i + ':v]' + (cropSubtitles ? 'crop=iw:ih*0.4:0:ih*0.6,' : '') +
            'scale=' + w + ':' + h + ':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,' +
            'pad=' + cell.width + ':' + (cell.height + 24) + ':(ow-iw)/2:(' + cell.height + '-ih)/2:color=0x141820' +
            '[c' + i + ']'
        })
        const stack = box.tiles.map((_, i) => '[c' + i + ']').join('') +
          (files.length === 1 ? 'null' : 'xstack=inputs=' + files.length + ':layout=' +
            box.tiles.map(c => c.x + '_' + c.y).join('|') + ':fill=0x141820') + '[sheet]'
        return (await invokeFfmpeg([
          ...base, '-filter_complex_threads', '1',
          ...files.flatMap(file => ['-protocol_whitelist', 'file', '-f', 'image2', '-c:v', 'mjpeg', '-threads', '1', '-i', file]),
          '-protocol_whitelist', 'file', '-f', 'image2', '-c:v', 'pam', '-i', overlay,
          '-filter_complex', [...filters, stack, '[sheet][' + files.length + ':v]overlay=shortest=1[labelled]'].join(';'),
          '-map', '[labelled]', ...jpeg,
        ], options)).stdout
      }
      const buffer = await render()
      if (buffer[0] !== 255 || buffer[1] !== 216 || buffer.length > 2 * 1024 ** 2)
        throw Error('分镜图片生成失败或超过限制')
      result.push(buffer)
    }
    return result
  })
}

export async function readVideo(
  file: string, info: VideoInfo, request: VideoRequest, options: GifGridOptions, cropSubtitles = false,
): Promise<VideoReading> {
  const plan = planVideo(info.duration, request)
  const cues = cleanCues(request.cues, plan.to)
  const points: VideoPoint[] = await scout(file, plan, options, cues).catch(() => [])
  options.signal?.throwIfAborted()
  const approximate = !points.length
  if (approximate) points.push(...fallback(plan, cues))
  const frames: Shot[] = []
  let failures = 0
  for (const point of points) {
    options.signal?.throwIfAborted()
    try {
      const jpeg = await videoFrame(file, point.second, options, plan.mode === 'deep' ? 1024 : 720)
      frames.push({ ...point, jpeg })
      failures = 0
    } catch (error) {
      options.signal?.throwIfAborted()
      if (++failures >= 3) throw error
    }
  }
  if (!frames.length) throw Error('视频没有可用画面')
  const sheets = await compose(frames, plan.perSheet, options, cropSubtitles)
  return { duration: info.duration, plan, frames, sheets, manifest: manifest(frames, plan.perSheet),
    approximate: approximate || frames.length < points.length }
}

export function videoService(limiter: Semaphore, options: () => GifGridOptions): VideoUnderstanding {
  function settings(signal?: AbortSignal) {
    const opts = options()
    const signals = [opts.signal, signal, AbortSignal.timeout(45_000)].filter(Boolean) as AbortSignal[]
    return { ...opts, signal: AbortSignal.any(signals) }
  }
  return {
    version: 1, plan: planVideo, manifest, layout,
    select: (samples, plan, cues) => selectFrames(samples, plan, cues, options().changeThreshold),
    compose: (frames, n, signal) => limiter.run(() => compose(frames, n, settings(signal))),
    async read(media, request = {}) {
      if (!Buffer.isBuffer(media) || !media.length || media.length > maxSize) throw Error('视频大小无效')
      planVideo(Number.MAX_SAFE_INTEGER, request)
      const opts = settings(request.signal)
      return limiter.run(() => temporary(async dir => {
        opts.signal.throwIfAborted()
        const file = join(dir, 'source.video')
        await writeFile(file, media)
        const info = await probeVideo(file, opts)
        const cues = request.cues?.length || !info.subtitles ? request.cues :
          await embeddedCues(file, opts).catch(() => [])
        return readVideo(file, info, { ...request, cues }, opts)
      }))
    },
  }
}
