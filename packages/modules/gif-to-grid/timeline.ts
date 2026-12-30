import type { VideoCue, VideoLayout, VideoPlan, VideoPoint, VideoRequest } from '../../sdk/aurabot.js'

const bounded = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
export const millis = (n: number) => Math.round(n * 1000) / 1000

export function planVideo(duration: number, request: VideoRequest = {}): VideoPlan {
  const { mode = 'standard', from = 0, to = duration, frames, perSheet = 9 } = request
  if (!['quick', 'standard', 'deep'].includes(mode)) throw Error('未知视频阅读模式')
  if (![duration, from, to].every(Number.isFinite) || duration <= 0 || from < 0 ||
      from >= duration || to <= from) throw Error('视频时间范围无效')
  if (!Number.isInteger(perSheet) || perSheet < 1 || perSheet > 10 ||
      (frames != null && (!Number.isInteger(frames) || frames < 1 || frames > 40)))
    throw Error('分镜数量无效')
  const end = Math.min(to, duration)
  const pages = mode === 'quick' ? 1 : bounded(Math.ceil((end - from) / (mode === 'deep' ? 90 : 360)), 1, 4)
  const cap = Math.min(perSheet * (mode === 'quick' ? 1 : 4), frames ?? perSheet * pages)
  if (millis(end) <= millis(from)) throw Error('视频片段过短')
  return { mode, from: millis(from), to: millis(end), perSheet, frames: cap }
}

export function cleanCues(input: VideoCue[] | undefined, duration: number): VideoCue[] {
  if (!Array.isArray(input)) return []
  const result: VideoCue[] = []
  let left = 120_000
  for (const cue of input.slice(0, 6000)) {
    if (!Number.isFinite(cue?.from) || !Number.isFinite(cue.to) || cue.from < 0 ||
        cue.to <= cue.from || cue.from >= duration || typeof cue.text !== 'string') continue
    const text = cue.text.slice(0, Math.min(left, 480)).replace(/\s+/g, ' ').trim()
    if (text) result.push({ from: millis(cue.from), to: millis(Math.min(duration, cue.to)), text })
    if ((left -= text.length) <= 0) break
  }
  return result.sort((a, b) => a.from - b.from)
}

export function timecode(seconds: number) {
  const ticks = Math.round(seconds * 100)
  return String(Math.floor(ticks / 6000)).padStart(2, '0') + ':' +
    ((ticks % 6000) / 100).toFixed(2).padStart(5, '0')
}

export function manifest(points: VideoPoint[], perSheet: number) {
  const chars = Math.min(110, Math.floor(1200 / Math.max(1, points.length)))
  return points.map((p, i) => {
    const sheet = points.length > perSheet ? '图' + (1 + Math.floor(i / perSheet)) + ' ' : ''
    const range = p.caption ? ' [' + timecode(p.from) + '–' + timecode(p.to) + '] ' + p.caption.slice(0, chars) : ''
    return sheet + '#' + (i + 1) + ' ' + p.second + ' 秒' + (p.preview ? '（进度条预览帧）' : '') + range
  }).join(points.some(p => p.caption) ? '\n' : '、')
}

/** Used for both GIF deltas and video cuts. RGB channels count separately, even at equal luminance. */
export function difference(a: Uint8Array, b: Uint8Array) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i])
  return sum / (255 * a.length)
}

type Sample = { second: number; rgb: Uint8Array }
type Scene = { from: number; to: number; start: number; end: number; strength: number }

// Screencasts, slides and hard subtitles can change without a full-frame cut.
// Compare an 8 × 6 grid on the two supported 4:3 scout sizes. A lone blinking
// cursor should not outweigh two regions of changing text.
function visualChange(a: Uint8Array, b: Uint8Array) {
  const mean = difference(a, b)
  const unit = a.length === 32 * 24 * 3 ? 4 : a.length === 16 * 12 * 3 ? 2 : 0
  if (!unit || mean < 0.0015) return mean
  const stride = unit * 8 * 3
  let largest = 0, next = 0
  for (let y = 0; y < 6; y++) for (let x = 0; x < 8; x++) {
    let sum = 0
    for (let row = 0; row < unit; row++) {
      const offset = (y * unit + row) * stride + x * unit * 3
      for (let i = offset; i < offset + unit * 3; i++) sum += Math.abs(a[i] - b[i])
    }
    if (sum > largest) { next = largest; largest = sum }
    else if (sum > next) next = sum
  }
  return Math.max(mean, (largest + next * 2) / (3 * 255 * unit * unit * 3))
}

function quality(rgb: Uint8Array) {
  let detail = 0, light = 0
  for (let i = 0; i < rgb.length; i += 3) {
    const luma = (rgb[i] + 2 * rgb[i + 1] + rgb[i + 2]) / 4
    if (luma > 13 && luma < 246) light++
    if (i) detail += Math.abs(rgb[i] - rgb[i - 3])
  }
  return Math.min(1, 3 * detail / (rgb.length * 32)) + 3 * light / rgb.length
}

// Retain the temporal ends and then distribute the remaining slots across the whole
// time span. Within a window a clear cut beats an arbitrary wall-clock midpoint.
function spread(scenes: Scene[], plan: VideoPlan) {
  if (scenes.length <= plan.frames) return scenes
  const span = plan.to - plan.from
  const midpoint = (s: Scene) => (s.from + s.to) / 2
  if (plan.frames === 1)
    return [scenes.find(s => s.to > plan.from + span / 2) ?? scenes.at(-1)!]
  const chosen = new Set([scenes[0], scenes.at(-1)!])
  const slots = plan.frames - 2
  if (!slots) return [...chosen]
  const stride = span / slots
  for (let i = 0; i < slots; i++) {
    const center = plan.from + (i + 0.5) * stride
    let best: Scene | undefined, high = -Infinity
    for (const [index, s] of scenes.entries()) {
      if (chosen.has(s)) continue
      const distance = Math.abs(midpoint(s) - center) / stride
      // A short insert has a cut on both sides. Without the exit cut, the
      // longer shot after it tends to win the same slot.
      const duration = s.to - s.from
      const insert = duration <= Math.min(5, stride / 3)
        ? Math.min(0.4, s.strength, scenes[index + 1]?.strength ?? 0) : 0
      const score = Math.min(0.55, s.strength) + insert + 0.1 * Math.min(1, duration / stride) - distance
      if (score > high) { best = s; high = score }
    }
    if (best) chosen.add(best)
  }
  return [...chosen].sort((a, b) => a.from - b.from)
}

export function selectFrames(
  samples: Sample[], plan: VideoPlan, cues?: VideoCue[], threshold = 0.06,
): (VideoPoint & { index: number })[] {
  if (!samples.length) return []
  const size = samples[0].rgb.length
  if (!size || size % 3 || size > 12_288 || samples.length > 2400 ||
      samples.some((s, i) => s.rgb.length !== size || !Number.isFinite(s.second) ||
        s.second < plan.from || s.second >= plan.to || (i > 0 && s.second <= samples[i - 1].second)))
    throw Error('视频候选帧无效')
  const limit = bounded(threshold || 0.06, 0.005, 0.6)
  const interval = (plan.to - plan.from) / plan.frames
  const scenes: Scene[] = []
  let start = 0, strength = 0
  const close = (end: number) => {
    const from = start ? samples[start].second : plan.from
    const to = end < samples.length ? samples[end].second : plan.to
    scenes.push({ start, end, strength, from, to })
  }
  for (let i = 1; i < samples.length; i++) {
    const step = visualChange(samples[i - 1].rgb, samples[i].rgb)
    const drift = start === i - 1 ? step : visualChange(samples[start].rgb, samples[i].rgb)
    // Small running counters and cursors drift continuously but occupy very
    // little of the frame. Let an actual local edit or broader motion through.
    const slowChange = samples[i].second - samples[start].second >= interval &&
      drift >= limit * 0.24 && (drift >= limit * 0.8 ||
        difference(samples[start].rgb, samples[i].rgb) >= limit * 0.1)
    if (!slowChange && step < limit && drift < limit * 1.5) continue
    close(i)
    strength = 0.8 * step + 0.2 * drift
    start = i
  }
  close(samples.length)
  const captions = cleanCues(cues, plan.to)
  const result = spread(scenes, plan).map(scene => {
    const { from, to, start, end } = scene
    const middle = (from + to) / 2
    let index = start, high = -Infinity
    for (let i = start; i < end; i++) {
      const sample = samples[i]
      const centrality = Math.abs(sample.second - middle) / (to - from)
      const score = 0.18 * quality(sample.rgb) - centrality
      if (score > high) { index = i; high = score }
    }
    const second = samples[index].second
    const lines = captions.filter(c => c.from < to && c.to > from)
    const caption = lines.sort((a, b) => Math.abs(a.from + a.to - 2 * second) -
      Math.abs(b.from + b.to - 2 * second)).slice(0, 3).sort((a, b) => a.from - b.from)
      .map(c => c.text).join(' ').slice(0, 180)
    return { index, from, to, second, ...(caption ? { caption } : {}) }
  })
  return result
}

// Contiguous rows, in reading order. Give long shots more space and adapt the row
// breaks to portrait/landscape video. No cropped subtitles or empty trailing cells.
export function layout(points: VideoPoint[], aspect: number, side: number): VideoLayout {
  const count = points.length
  if (!count || count > 10 || !Number.isFinite(aspect) || !Number.isFinite(side)) throw Error('分镜尺寸无效')
  const ratio = bounded(aspect, 0.32, 3)
  const size = bounded(side, 160, 720)
  const rows = bounded(Math.round(Math.sqrt(count * ratio / 1.3)), 1, Math.min(count, 5))
  const average = points.reduce((s, p) => s + Math.max(0.01, p.to - p.from), 0) / count
  const weights = points.map(p => bounded(Math.pow(Math.max(0.01, p.to - p.from) / average, 0.18), 0.78, 1.32))
  const total = weights.reduce((s, n) => s + n, 0)
  const groups: number[][] = []
  let at = 0, accumulated = 0
  for (let row = 1; row <= rows; row++) {
    const group: number[] = []
    const end = total * row / rows
    do {
      group.push(at)
      accumulated += weights[at++]
    } while (at < count - (rows - row) && (row === rows || accumulated + weights[at] / 2 < end))
    groups.push(group)
  }
  const even = (v: number) => Math.max(2, Math.floor(v / 2) * 2)
  const widths = groups.map(row => row.reduce((s, i) => s + weights[i], 0))
  const max = Math.max(...widths)
  const label = 24
  const rawWidth = Math.min(2016, size * Math.min(1, ratio) * max)
  const heights = widths.map(w => Math.min(size, rawWidth / w / ratio * 1.07))
  const scale = Math.min(1, (2016 - rows * label) / heights.reduce((s, h) => s + h, 0))
  const width = even(rawWidth * scale)
  const tiles: VideoLayout['tiles'] = []
  let y = 0
  groups.forEach((group, row) => {
    let x = 0
    const height = even(heights[row] * scale)
    group.forEach((i, j) => {
      const w = j === group.length - 1 ? width - x : even(width * weights[i] / widths[row])
      tiles.push({ x, y, width: w, height })
      x += w
    })
    y += height + label
  })
  return { width, height: y, tiles }
}
