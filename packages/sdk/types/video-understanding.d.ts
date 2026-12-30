/** Optional host service. Providers pass media bytes or small RGB samples, never a remote URL. */
export type VideoReadingMode = 'quick' | 'standard' | 'deep'
export type VideoCue = { from: number; to: number; text: string }
export interface VideoRequest {
  mode?: VideoReadingMode
  from?: number
  to?: number
  frames?: number
  perSheet?: number
  cues?: VideoCue[]
  signal?: AbortSignal
}
export interface VideoPlan {
  mode: VideoReadingMode
  from: number
  to: number
  frames: number
  perSheet: number
}
export interface VideoPoint {
  second: number
  from: number
  to: number
  caption?: string
  preview?: boolean
}
export type VideoTile = { x: number; y: number; width: number; height: number }
export interface VideoLayout {
  width: number
  height: number
  tiles: VideoTile[]
}
export interface VideoReading {
  duration: number
  plan: VideoPlan
  frames: (VideoPoint & { jpeg: Buffer })[]
  sheets: Buffer[]
  manifest: string
  approximate?: boolean
}
export interface VideoUnderstanding {
  readonly version: 1
  plan(duration: number, options?: VideoRequest): VideoPlan
  /** Indices refer to the caller's chronological array. One RGB triplet per pixel. */
  select(samples: { second: number; rgb: Uint8Array }[], plan: VideoPlan, cues?: VideoCue[]): (VideoPoint & { index: number })[]
  layout(points: VideoPoint[], aspect: number, side: number): VideoLayout
  manifest(points: VideoPoint[], perSheet: number): string
  read(media: Buffer, options?: VideoRequest): Promise<VideoReading>
  compose(frames: (VideoPoint & { jpeg: Buffer })[], perSheet: number, signal?: AbortSignal): Promise<Buffer[]>
}
