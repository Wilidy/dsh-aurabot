import { crc32, deflateSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findFfmpeg } from '../../src/core/message/media/resize.ts'

export function png(width, height, level = 6, horizontal = false) {
  const int = (n) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  const chunk = (kind, data) => {
    const body = Buffer.concat([Buffer.from(kind), data])
    return Buffer.concat([int(data.length), body, int(crc32(body))])
  }
  const raw = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y++) {
    const offset = y * (width + 1)
    if (horizontal) {
      for (let x = 0; x < width; x++) raw[offset + 1 + x] = Math.floor((255 * x) / width)
    } else raw.fill(Math.floor((255 * y) / height), offset + 1, offset + width + 1)
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([int(width), int(height), Buffer.from([8, 0, 0, 0, 0])])),
    chunk('IDAT', deflateSync(raw, { level })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

export function animation(large = false) {
  const src = large
    ? 'testsrc2=duration=1.6:size=1024x768:rate=10,noise=alls=50:allf=t'
    : 'testsrc=duration=1.2:size=160x120:rate=8'
  return execFileSync(
    findFfmpeg(),
    ['-loglevel', 'error', '-f', 'lavfi', '-i', src, '-f', 'gif', 'pipe:1'],
    { windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
  )
}

export async function localAttachments(dir, options = {}) {
  const modules = process.env.AURABOT_TEST_DSH_MODULES
  if (!modules) return
  const pkg = (name) =>
    import(pathToFileURL(join(modules, '@deepseek-ai', name, 'lib/index.js')).href)
  const { Context } = await pkg('cordis')
  const { LocalAttachmentStore } = await pkg('dsh-attachment-local')
  return new LocalAttachmentStore(new Context(), { dshHome: dir, ...options })
}
