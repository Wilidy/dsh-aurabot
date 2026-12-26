import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { inflateRaw } from 'node:zlib'
import { cacheDirectory } from '../../../../src/core/store/temp.ts'
import type { DownloadFetch } from '../../../../src/core/net/github-download.ts'

const release = 'https://github.com/subframe7536/maple-font/releases/download/v7.9/MapleMono-CN.zip'
const fileName = 'MapleMono-CN-Regular.ttf'
const fontSize = 18594640
const fontDigest = 'e6338c3dca9a3bed3fb81f43c8bb8feca3b6ad54829f5a3229527d030a321dbd'
const inflate = promisify(inflateRaw)

function verified(font: Buffer) {
  return font.length === fontSize && createHash('sha256').update(font).digest('hex') === fontDigest
}
const headerSize = 54
const packedSize = 8516723
const length = headerSize + packedSize

async function readRange(response: Response, target: Buffer, start: number, end: number) {
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw Error('字体下载失败，HTTP ' + response.status)
  }
  const reader = response.body.getReader()
  let offset = start
  try {
    if (start && !response.headers.get('content-range')?.startsWith('bytes ' + start + '-'))
      throw Error('字体下载线路不支持分段读取')
    while (offset < end) {
      const { done, value } = await reader.read()
      if (done) throw Error('字体文件不完整')
      const part = value.subarray(0, end - offset)
      target.set(part, offset)
      offset += part.length
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function fetchRegular(fetcher: DownloadFetch, proxy: boolean, lifetime?: AbortSignal) {
  lifetime?.throwIfAborted()
  const bytes = Buffer.alloc(length)
  const timeout = AbortSignal.timeout(proxy ? 30000 : 60000)
  const signal = lifetime ? AbortSignal.any([lifetime, timeout]) : timeout
  const request = (url: string, start: number, end: number) => fetcher(url, {
    headers: { Range: 'bytes=' + start + '-' + (end - 1) }, signal,
  })
  let response = await request(release, 0, length)
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel()
    const asset = new URL(response.headers.get('location') || '', release)
    if (asset.origin !== 'https://release-assets.githubusercontent.com' || asset.username || asset.password)
      throw Error('字体下载地址无效')
    const chunk = 1024 * 1024
    for (let start = 0; start < length; start += chunk) {
      const end = Math.min(start + chunk, length)
      response = await request(asset.href, start, end)
      if (!start && response.status === 200) {
        await readRange(response, bytes, 0, length)
        break
      }
      await readRange(response, bytes, start, end)
    }
  } else await readRange(response, bytes, 0, length)
  if (bytes.readUInt32LE(0) !== 0x04034b50 || bytes.readUInt32LE(18) !== packedSize ||
      bytes.toString('utf8', 30, headerSize) !== fileName) throw Error('字体压缩包格式不符')
  const font = await inflate(bytes.subarray(headerSize), { maxOutputLength: fontSize })
  if (!verified(font)) throw Error('字体校验失败')
  return font
}

function systemFontDirs() {
  if (process.platform === 'win32') return [
    join(process.env.WINDIR || 'C:\\Windows', 'Fonts'),
    join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Microsoft', 'Windows', 'Fonts'),
  ]
  if (process.platform === 'darwin') return ['/Library/Fonts', join(homedir(), 'Library', 'Fonts')]
  return ['/usr/share/fonts', '/usr/local/share/fonts', '/usr/share/fonts/truetype',
    join(homedir(), '.fonts'), join(homedir(), '.local/share/fonts')]
}

export async function hasMapleCN(dirs = systemFontDirs()) {
  const regular = /^maple[-_ ]?mono(?:[-_ ]?nf)?[-_ ]?cn(?:[-_ ]?regular)?\.(?:ttf|otf)$/i
  for (const dir of dirs) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    if (entries.some(e => e.isFile() && regular.test(e.name))) return true
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^maple/i.test(entry.name)) continue
      const files = await readdir(join(dir, entry.name), { withFileTypes: true }).catch(() => [])
      if (files.some(f => f.isFile() && regular.test(f.name))) return true
    }
  }
  return false
}

async function fontStamp(file: string) {
  const stat = await lstat(file, { bigint: true }).catch(() => null)
  if (!stat?.isFile() || stat.size !== BigInt(fontSize)) return ''
  return [file, stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs].join(':')
}

async function validCache(file: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex') === fontDigest
}

export function registerFontRoute({ http, getClient, log, lifetime = () => undefined as AbortSignal | undefined, installed = hasMapleCN }) {
  let pending: Promise<string> | undefined
  let checked = ''
  async function load() {
    const file = join(cacheDirectory('fonts', 'maple-v7.9'), fileName)
    const stamp = await fontStamp(file)
    if (stamp && (stamp === checked || await validCache(file))) {
      checked = stamp
      return file
    }
    checked = ''
    const signal = lifetime()
    signal?.throwIfAborted()
    const client = await getClient()
    signal?.throwIfAborted()
    if (!client?.apifox) throw Error('HTTP 服务未启用')
    const font = await fetchRegular(client.apifox, true, signal).catch((error) => {
      signal?.throwIfAborted()
      if (!client.fetch) throw error
      log.debug('Apifox 字体下载失败，尝试通过当前 HTTP 服务下载', error.name)
      return fetchRegular(client.fetch, false, signal)
    })
    signal?.throwIfAborted()
    const temporary = file + '.' + randomUUID()
    try {
      await writeFile(temporary, font, { flag: 'wx' })
      signal?.throwIfAborted()
      await rename(temporary, file)
      checked = await fontStamp(file)
    } finally {
      await unlink(temporary).catch(() => {})
    }
    return file
  }
  const ensureFile = () => pending ??= load().finally(() => { pending = undefined })
  http.route('/fonts/maple-cn-v7.9.ttf', async (_req, res) => {
    try {
      const file = await ensureFile()
      if (res.destroyed) return
      res.setHeader('Content-Type', 'font/ttf')
      res.setHeader('Content-Length', fontSize)
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
      await pipeline(createReadStream(file), res)
    } catch (error) {
      if (res.destroyed || res.headersSent) return
      log.debug('枫糖字体暂不可用', error.name)
      http.send(res, 503, '', 'text/plain')
    }
  })
  return async (signal: AbortSignal) => {
    try {
      if (signal.aborted || await installed() || signal.aborted) return
      await ensureFile()
    } catch (error) {
      if (!signal.aborted) log.debug('后台字体下载暂不可用，已保留系统字体', error.name)
    }
  }
}
