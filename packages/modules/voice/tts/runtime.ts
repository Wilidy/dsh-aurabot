import { createKeyRouter } from '../../../../src/core/config/state/key-pool.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdirSync, statSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { buildWav } from '../../../../src/core/message/media/wav.ts'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { cacheDirectory } from '../../../../src/core/store/temp.ts'

export const runCloud = createKeyRouter()
export const ttsRuntimeContext = new AsyncLocalStorage<{
  outDir?: string
  runCloud?: ReturnType<typeof createKeyRouter>
  transport?: typeof fetch
  preview?: boolean
}>()
export function activeRunCloud() {
  return ttsRuntimeContext.getStore()?.runCloud ?? runCloud
}

let nextSweep = 0
export function outDir() {
  const scopedDir = ttsRuntimeContext.getStore()?.outDir
  if (scopedDir) {
    mkdirSync(scopedDir, { recursive: true })
    return scopedDir
  }
  const d = cacheDirectory('voice')
  if (Date.now() < nextSweep) return d
  nextSweep = Date.now() + 3600_000

  try {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (Date.now() - statSync(p).mtimeMs > 86400_000) unlinkSync(p)
    }
  } catch (error) {}
  return d
}

export function saveAudio(buf, sampleRate?) {
  const isWav = buf.toString('ascii', 0, 4) === 'RIFF'
  const isMp3 =
    buf.toString('ascii', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
  const isOgg = buf.toString('ascii', 0, 4) === 'OggS'
  let out = buf
  let ext = isWav ? 'wav' : isMp3 ? 'mp3' : isOgg ? 'ogg' : 'wav'

  if (!isWav && !isMp3 && !isOgg)
    out = buildWav(
      new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2)),
      sampleRate,
    )
  const file = join(outDir(), `${randomUUID()}.${ext}`)
  writeFileSync(file, out)
  return file
}
