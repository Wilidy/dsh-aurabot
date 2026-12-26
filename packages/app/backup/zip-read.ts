import type { FileHandle } from 'node:fs/promises'
import { crc32, inflateRawSync } from 'node:zlib'
import {
  type ZipReadEntry,
  MANIFEST,
  MAX_ZIP,
  MAX_FILE,
  DEFLATE_MAX,
  MAX_EXPANDED,
  MAX_DIRECTORY,
  MAX_MANIFEST,
  skipped,
  unsafePath,
  safeName,
} from './backup.ts'

async function readExact(file: FileHandle, length: number, position: number): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await file.read(bytes, offset, length - offset, position + offset)
    if (!bytesRead) throw new Error('备份文件读取不完整')
    offset += bytesRead
  }
  return bytes
}

export async function readEntries(fh: FileHandle, size: number): Promise<ZipReadEntry[]> {
  if (size < 22 || size > MAX_ZIP) throw new Error('不是有效的备份文件')
  const tailLen = Math.min(size, 22 + 65535)
  const tail = await readExact(fh, tailLen, size - tailLen)
  let end = tailLen - 22
  while (
    end >= 0 &&
    (tail.readUInt32LE(end) !== 0x06054b50 || end + 22 + tail.readUInt16LE(end + 20) !== tailLen)
  )
    end--
  if (end < 0) throw new Error('不是有效的备份文件')
  const count = tail.readUInt16LE(end + 10)
  const dirSize = tail.readUInt32LE(end + 12)
  const dirOffset = tail.readUInt32LE(end + 16)
  if (
    tail.readUInt32LE(end + 4) ||
    tail.readUInt16LE(end + 8) !== count ||
    !count ||
    dirSize < count * 46 ||
    dirSize > MAX_DIRECTORY ||
    dirOffset + dirSize !== size - tailLen + end
  ) {
    throw new Error('备份目录范围无效或超过限制')
  }
  const dir = await readExact(fh, dirSize, dirOffset)
  const entries: ZipReadEntry[] = []
  const names = new Set<string>()
  let p = 0
  let expanded = 0
  for (let i = 0; i < count; i++) {
    if (p + 46 > dir.length || dir.readUInt32LE(p) !== 0x02014b50)
      throw new Error('备份文件的目录损坏')
    const nameLen = dir.readUInt16LE(p + 28)
    const next = p + 46 + nameLen + dir.readUInt16LE(p + 30) + dir.readUInt16LE(p + 32)
    if (!nameLen || next > dir.length || dir.readUInt16LE(p + 34))
      throw new Error('备份文件的目录损坏')
    const entry: ZipReadEntry = {
      flags: dir.readUInt16LE(p + 8),
      method: dir.readUInt16LE(p + 10),
      crc: dir.readUInt32LE(p + 16),
      packed: dir.readUInt32LE(p + 20),
      size: dir.readUInt32LE(p + 24),
      offset: dir.readUInt32LE(p + 42),
      name: dir.toString('utf8', p + 46, p + 46 + nameLen),
      start: 0,
      time: 0,
      date: 0,
    }
    const { name, method, packed, size: length, offset, flags } = entry
    const key = process.platform === 'win32' ? name.toLowerCase() : name
    const session = name.startsWith('dsh-sessions/')
    const rel = name.slice(session ? 13 : 5)
    if (
      names.has(key) ||
      !safeName(name) ||
      (name !== MANIFEST && !session && (!name.startsWith('data/') || skipped(rel)))
    )
      throw unsafePath(name)
    names.add(key)
    expanded += length
    if (
      flags & ~0x0808 ||
      (method !== 0 && method !== 8) ||
      length > MAX_FILE ||
      expanded > MAX_EXPANDED ||
      offset + 30 + packed > dirOffset ||
      (method === 0 && packed !== length) ||
      (method === 8 && (length > DEFLATE_MAX || packed > DEFLATE_MAX + 1024 * 1024)) ||
      (name === MANIFEST && length > MAX_MANIFEST)
    ) {
      throw new Error('备份条目格式无效或超过资源限制')
    }
    entries.push(entry)
    p = next
  }
  if (p !== dir.length) throw new Error('备份文件的目录损坏')

  let dataEnd = 0
  for (const entry of [...entries].sort((a, b) => a.offset - b.offset)) {
    if (entry.offset < dataEnd) throw new Error('备份条目范围重叠')
    const head = await readExact(fh, 30, entry.offset)
    if (
      head.readUInt32LE(0) !== 0x04034b50 ||
      head.readUInt16LE(6) !== entry.flags ||
      head.readUInt16LE(8) !== entry.method ||
      (!(entry.flags & 8) &&
        (head.readUInt32LE(14) !== entry.crc ||
          head.readUInt32LE(18) !== entry.packed ||
          head.readUInt32LE(22) !== entry.size))
    ) {
      throw new Error('备份条目头与目录不一致')
    }
    const nameLength = head.readUInt16LE(26)
    entry.start = entry.offset + 30 + nameLength + head.readUInt16LE(28)
    dataEnd = entry.start + entry.packed
    if (
      !nameLength ||
      dataEnd > dirOffset ||
      (await readExact(fh, nameLength, entry.offset + 30)).toString('utf8') !== entry.name
    ) {
      throw new Error('备份条目范围无效')
    }
  }
  return entries
}

export async function readEntry(
  fh: FileHandle,
  entry: ZipReadEntry,
  output?: FileHandle,
): Promise<Buffer | undefined> {
  const invalid = () => new Error('备份文件校验失败：' + entry.name)
  if (output && entry.method === 0) {
    let checksum = 0
    for (let offset = 0; offset < entry.size;) {
      const part = await readExact(
        fh,
        Math.min(1024 * 1024, entry.size - offset),
        entry.start + offset,
      )
      checksum = crc32(part, checksum)
      await output.writeFile(part)
      offset += part.length
    }
    if (checksum !== entry.crc) throw invalid()
    return
  }
  const packed = await readExact(fh, entry.packed, entry.start)
  const data =
    entry.method === 8
      ? inflateRawSync(packed, { maxOutputLength: Math.max(entry.size, 1) })
      : packed
  if (data.length !== entry.size || crc32(data) !== entry.crc) throw invalid()
  if (output) await output.writeFile(data)
  else return data
}
