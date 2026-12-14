type ImageDimensions = { width: number; height: number; bytes: number }

function isWebp(bytes: Uint8Array) {
  return (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
}

export function stickerSizeOk(
  { width, height, bytes }: ImageDimensions,
  limits: { maxSide?: number } = {},
) {
  const maxSide = limits.maxSide ?? 1024
  if (!(bytes > 0)) return false
  if (!(width > 0) || !(height > 0)) return true
  if (width > maxSide || height > maxSide) return false
  const r = width / height
  return r >= 0.75 && r <= 1.33
}

export function imageSize(buf) {
  try {
    if (!buf || buf.length < 24) return { width: 0, height: 0 }
    if (buf[0] === 0x89 && buf[1] === 0x50)
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    if (buf[0] === 0x47 && buf[1] === 0x49)
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) }
    if (isWebp(buf)) {
      const chunk = buf.toString('ascii', 12, 16)
      if (chunk === 'VP8X')
        return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) }
      if (chunk === 'VP8 ')
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff }
      if (chunk === 'VP8L') {
        const b = buf.readUInt32LE(21)
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 }
      }
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) {
          i++
          continue
        }
        const marker = buf[i + 1]
        const len = buf.readUInt16BE(i + 2)
        if (
          marker >= 0xc0 &&
          marker <= 0xcf &&
          marker !== 0xc4 &&
          marker !== 0xc8 &&
          marker !== 0xcc
        ) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) }
        }
        i += 2 + len
      }
    }
  } catch (error) {}
  return { width: 0, height: 0 }
}

export function gifFrameCount(buf) {
  if (
    !Buffer.isBuffer(buf) ||
    buf.length < 14 ||
    !/^GIF8[79]a$/.test(buf.toString('ascii', 0, 6)) ||
    !buf.readUInt16LE(6) ||
    !buf.readUInt16LE(8)
  )
    return 0
  let p = 13 + (buf[10] & 128 ? 3 * (1 << ((buf[10] & 7) + 1)) : 0),
    frames = 0
  const skipBlocks = () => {
    while (p < buf.length) {
      const n = buf[p++]
      if (!n) return true
      p += n
      if (p > buf.length) return false
    }
    return false
  }
  while (p < buf.length) {
    const tag = buf[p++]
    if (tag === 0x3b) return frames
    if (tag === 0x21) {
      if (p >= buf.length) return 0
      p++
      if (!skipBlocks()) return 0
    } else if (tag === 0x2c) {
      if (p + 9 > buf.length || !buf.readUInt16LE(p + 4) || !buf.readUInt16LE(p + 6)) return 0
      const packed = buf[p + 8]
      p += 9
      if (packed & 128) p += 3 * (1 << ((packed & 7) + 1))
      if (p >= buf.length || buf[p] < 2 || buf[p] > 8) return 0
      p++
      if (!buf[p] || !skipBlocks()) return 0
      frames++
    } else return 0
  }
  return 0
}

export function gifFrames(buf) {
  if (!buf || buf[0] !== 0x47 || buf[1] !== 0x49) return 0
  const frames = gifFrameCount(buf)
  if (frames) return frames
  let n = 0
  for (let i = 13; i + 2 < buf.length; i++)
    if (buf[i] === 0x21 && buf[i + 1] === 0xf9 && buf[i + 2] === 4) n++
  return n
}

export function mimeOf(buf) {
  if (!buf || buf.length < 12) return 'application/octet-stream'
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png'
  if (buf[0] === 0x47 && buf[1] === 0x49) return 'image/gif'
  if (isWebp(buf)) return 'image/webp'
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
  return 'application/octet-stream'
}
