import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { findFfmpeg } from '../../../src/core/runtime/executable.ts'
import { gifFrames } from '../../../src/core/message/media/inspect.ts'
import { difference, planVideo, selectFrames } from './timeline.ts'

const execFileAsync = promisify(execFile)
const SAMPLE_SIZE = 64
const FRAME_PIXELS = SAMPLE_SIZE * SAMPLE_SIZE

export interface GifGridOptions {
  maxFrames?: number
  changeThreshold?: number
  maxSizeKb?: number
  cellMaxSide?: number
  format?: 'jpeg' | 'webp'
  ffmpegPath?: string
  runFfmpeg?: (
    args: string[],
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ) => Promise<{ stdout: Buffer; stderr: Buffer }>
  timeoutMs?: number
  signal?: AbortSignal
}

export interface GifGridResult {
  buffer: Buffer
  mediaType: 'image/jpeg' | 'image/webp'
  totalFrames: number
  selectedIndices: number[]
  cols: number
  rows: number
  bytes: number
}

export function computeGridLayout(frameCount: number): { cols: number; rows: number } {
  const n = Math.max(1, Math.min(9, Math.floor(frameCount)))
  if (n === 1) return { cols: 1, rows: 1 }
  if (n === 2) return { cols: 2, rows: 1 }
  if (n === 3) return { cols: 3, rows: 1 }
  if (n === 4) return { cols: 2, rows: 2 }
  if (n <= 6) return { cols: 3, rows: 2 }
  return { cols: 3, rows: 3 }
}

export function frameDiff(
  buf: Buffer,
  offsetA: number,
  offsetB: number,
  pixelCount = FRAME_PIXELS,
): number {
  return difference(buf.subarray(offsetA, offsetA + pixelCount), buf.subarray(offsetB, offsetB + pixelCount))
}

export function selectMotionKeyframes(
  grayStream: Buffer,
  {
    maxFrames = 9,
    changeThreshold = 0.06,
    framePixels = FRAME_PIXELS,
  }: { maxFrames?: number; changeThreshold?: number; framePixels?: number } = {},
): { totalFrames: number; indices: number[] } {
  const totalFrames = Math.floor(grayStream.length / framePixels)
  if (totalFrames <= 0) return { totalFrames: 0, indices: [] }
  if (totalFrames === 1) return { totalFrames: 1, indices: [0] }

  const cap = Math.max(1, Math.min(9, Math.floor(maxFrames)))
  const threshold = Math.max(0.005, Math.min(0.6, Number(changeThreshold) || 0.06))

  const candidates: Array<{ index: number; score: number }> = [{ index: 0, score: 1 }]
  let lastKept = 0
  let maxDiffSeen = 0
  let peakIdx = 0

  for (let i = 1; i < totalFrames; i++) {
    const diffFromKept = frameDiff(grayStream, lastKept * framePixels, i * framePixels, framePixels)
    if (diffFromKept > maxDiffSeen) {
      maxDiffSeen = diffFromKept
      peakIdx = i
    }
    if (diffFromKept >= threshold) {
      const stepDiff = frameDiff(grayStream, (i - 1) * framePixels, i * framePixels, framePixels)
      candidates.push({ index: i, score: diffFromKept * 0.7 + stepDiff * 0.3 })
      lastKept = i
    }
  }

  if (candidates.length === 1 && maxDiffSeen >= threshold * 0.35 && peakIdx > 0) {
    candidates.push({ index: peakIdx, score: maxDiffSeen })
  } else if (candidates.length > 1) {
    const lastFrame = totalFrames - 1
    if (candidates[candidates.length - 1].index !== lastFrame) {
      const tailDiff = frameDiff(
        grayStream,
        candidates[candidates.length - 1].index * framePixels,
        lastFrame * framePixels,
        framePixels,
      )
      if (tailDiff >= threshold * 0.65) {
        candidates.push({ index: lastFrame, score: tailDiff })
      }
    }
  }

  if (candidates.length <= cap) {
    return { totalFrames, indices: candidates.map((c) => c.index) }
  }

  const chosen = new Set<number>([candidates[0].index, candidates[candidates.length - 1].index])
  const middle = candidates.slice(1, -1)
  const slots = cap - 2
  for (let s = 0; s < slots && middle.length > 0; s++) {
    const start = Math.floor((s * middle.length) / slots)
    const end = Math.max(start + 1, Math.floor(((s + 1) * middle.length) / slots))
    let best = middle[start]
    for (let j = start + 1; j < end; j++) {
      if (middle[j].score > best.score) best = middle[j]
    }
    chosen.add(best.index)
  }
  const indices = [...chosen].sort((a, b) => a - b).slice(0, cap)
  return { totalFrames, indices }
}

export class Semaphore {
  private active = 0
  private queue: Array<() => void> = []
  private readonly limit: number
  constructor(limit: number) {
    this.limit = limit
  }
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve))
    }
    this.active++
    try {
      return await task()
    } finally {
      this.active--
      const next = this.queue.shift()
      if (next) next()
    }
  }
}

export async function invokeFfmpeg(
  args: string[],
  options: GifGridOptions,
): Promise<{ stdout: Buffer; stderr: Buffer }> {
  const timeoutMs = Math.max(5_000, Math.min(60_000, options.timeoutMs ?? 25_000))
  options.signal?.throwIfAborted()
  if (options.runFfmpeg) return options.runFfmpeg(args, { timeoutMs, signal: options.signal })
  const bin = findFfmpeg(options.ffmpegPath || '')
  if (!bin) throw Error('未找到 FFmpeg，无法解析媒体帧')
  const res = await execFileAsync(bin, args, {
    encoding: 'buffer',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 48 * 1024 * 1024,
    signal: options.signal,
  })
  return { stdout: Buffer.from(res.stdout), stderr: Buffer.from(res.stderr) }
}

export async function gifBufferToGrid(
  input: Buffer,
  options: GifGridOptions = {},
): Promise<GifGridResult> {
  if (!Buffer.isBuffer(input) || input.length < 6) throw Error('无效的 GIF 数据')
  const header = input.subarray(0, 6).toString('ascii')
  if (header !== 'GIF87a' && header !== 'GIF89a') throw Error('输入内容不是 GIF 格式')

  const maxFrames = Math.max(1, Math.min(9, Number(options.maxFrames) || 9))
  const changeThreshold = Math.max(0.005, Math.min(0.6, Number(options.changeThreshold) || 0.06))
  const maxBytes = Math.min(1024, Math.max(64, Number(options.maxSizeKb) || 960)) * 1024
  const baseCellSide = Math.max(128, Math.min(640, Number(options.cellMaxSide) || 384))
  const format: 'jpeg' | 'webp' = options.format === 'webp' ? 'webp' : 'jpeg'

  const dir = mkdtempSync(join(tmpdir(), 'aurabot-gifgrid-'))
  const inFile = join(dir, 'input.gif')
  try {
    writeFileSync(inFile, input)

    const inputArgs = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', inFile]
    let legacy = false
    async function render(output: string[]) {
      const run = () => invokeFfmpeg([
        ...inputArgs,
        ...(legacy ? ['-vsync', '0'] : ['-fps_mode', 'passthrough']),
        ...output,
      ], options)
      try {
        return await run()
      } catch (error) {
        const diagnostic = String(error?.stderr || error?.message || '')
        if (legacy || !/\b(?:unrecognized|unknown) option\s+['"]?-?fps_mode\b/i.test(diagnostic))
          throw error
        legacy = true
        return run()
      }
    }

    // Keep the analysis pass small. GIF frames have irregular durations, so keep their
    // original frame numbers instead of resampling them onto a video clock.
    const { stdout: pixels } = await render([
      '-vf',
      'scale=32:32:flags=fast_bilinear,format=rgb24',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ])

    const stride = 32 * 32 * 3
    const totalFrames = Math.floor(pixels.length / stride)
    const samples = Array.from({ length: Math.min(2400, totalFrames) }, (_, i) => {
      const frame = totalFrames <= 2400 ? i : Math.round(i * (totalFrames - 1) / 2399)
      return { second: frame, rgb: pixels.subarray(frame * stride, (frame + 1) * stride) }
    })
    const indices = selectFrames(samples, planVideo(Math.max(1, totalFrames), { mode: 'quick', frames: Math.floor(maxFrames) }),
      undefined, changeThreshold).map(f => f.second)
    const safeIndices = indices.length ? indices : [0]
    const { cols, rows } = computeGridLayout(safeIndices.length)
    const selectExpr = safeIndices.map((idx) => `eq(n\\,${idx})`).join('+')

    const attempts: Array<{ side: number; quality: number }> =
      format === 'webp'
        ? [
            { side: baseCellSide, quality: 82 },
            { side: baseCellSide, quality: 66 },
            { side: Math.min(baseCellSide, 288), quality: 58 },
            { side: Math.min(baseCellSide, 224), quality: 46 },
            { side: 160, quality: 38 },
          ]
        : [
            { side: baseCellSide, quality: 4 },
            { side: baseCellSide, quality: 8 },
            { side: Math.min(baseCellSide, 288), quality: 10 },
            { side: Math.min(baseCellSide, 224), quality: 14 },
            { side: 160, quality: 18 },
          ]

    const ext = format === 'webp' ? 'webp' : 'jpg'
    let bestBuf: Buffer | null = null
    for (let i = 0; i < attempts.length; i++) {
      const { side, quality } = attempts[i]
      const outFile = join(dir, `grid-${i}.${ext}`)
      const filter = [
        `select='${selectExpr}'`,
        'setpts=N/FRAME_RATE/TB',
        `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease`,
        `pad=${side}:${side}:(ow-iw)/2:(oh-ih)/2:color=0x18181b`,
        `tile=${cols}x${rows}:padding=4:margin=4:color=0x27272a`,
      ].join(',')
      const codecArgs =
        format === 'webp'
          ? ['-c:v', 'libwebp', '-quality', String(quality), '-compression_level', '4']
          : ['-c:v', 'mjpeg', '-q:v', String(quality)]
      await render(['-vf', filter, '-frames:v', '1', ...codecArgs, outFile])
      const buf = readFileSync(outFile)
      bestBuf = buf
      if (buf.length <= maxBytes) break
    }
    if (!bestBuf || !bestBuf.length) throw Error('未能生成 GIF 网格图')
    if (bestBuf.length > maxBytes) throw Error('GIF 网格图压缩后仍超过体积上限')
    return {
      buffer: bestBuf,
      mediaType: format === 'webp' ? 'image/webp' : 'image/jpeg',
      totalFrames: totalFrames || Math.max(1, gifFrames(input)),
      selectedIndices: safeIndices,
      cols,
      rows,
      bytes: bestBuf.length,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
