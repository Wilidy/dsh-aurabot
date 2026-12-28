import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { type GithubMirrorOptions } from '../../../../../src/core/config/github-mirrors.ts'
import { type NotRainMeowRelease, MAX_ZIP_BYTES } from './notrainmeow-types.ts'
import {
  ensureNotRainMeowWebuiTokenBootstrap,
  notRainMeowRootDir,
  notRainMeowRuntimeDir,
  writeMeta,
} from './notrainmeow-runtime.ts'
import { downloadNotRainMeowZip, resolveLatestNotRainMeowRelease } from './notrainmeow-download.ts'

function normalizeZipEntryName(rawName: string): string {
  return rawName
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '')
}

function isSafeZipPath(entryName: string): boolean {
  if (!entryName || entryName.includes('\0') || /^[a-zA-Z]:/.test(entryName)) return false
  const parts = entryName.split('/').filter(Boolean)
  if (!parts.length) return false
  return parts.every(
    (seg) =>
      seg !== '.' &&
      seg !== '..' &&
      !/[:<>"|?*\u0000-\u001f]/.test(seg) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(seg),
  )
}

export function extractNotRainMeowZip(buf: Buffer, targetDir: string): number {
  let end = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error('下载的文件不是有效的 zip 压缩包')
  const count = buf.readUInt16LE(end + 10)
  let pointer = buf.readUInt32LE(end + 16)
  const rawEntries: Array<{ name: string; data: Buffer }> = []
  let totalBytes = 0
  for (let i = 0; i < count; i++) {
    if (pointer + 46 > buf.length || buf.readUInt32LE(pointer) !== 0x02014b50) {
      throw new Error('zip 中央目录损坏')
    }
    const flags = buf.readUInt16LE(pointer + 8)
    const method = buf.readUInt16LE(pointer + 10)
    const crc = buf.readUInt32LE(pointer + 16)
    const packed = buf.readUInt32LE(pointer + 20)
    const size = buf.readUInt32LE(pointer + 24)
    const nameLen = buf.readUInt16LE(pointer + 28)
    const extraLen = buf.readUInt16LE(pointer + 30)
    const commentLen = buf.readUInt16LE(pointer + 32)
    const localOffset = buf.readUInt32LE(pointer + 42)
    const rawName = buf.toString('utf8', pointer + 46, pointer + 46 + nameLen)
    pointer += 46 + nameLen + extraLen + commentLen
    if (flags & 1) throw new Error('zip 不能加密')
    if (rawName.endsWith('/') || rawName.endsWith('\\')) continue
    const name = normalizeZipEntryName(rawName)
    if (!isSafeZipPath(name)) throw new Error(`zip 包含不安全路径：${rawName}`)
    if (method !== 0 && method !== 8) throw new Error(`zip 使用了不支持的压缩方式：${name}`)
    totalBytes += size
    if (totalBytes > MAX_ZIP_BYTES) throw new Error('解压体积超出安全上限')
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('zip 本地文件头损坏')
    }
    const start =
      localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28)
    const compressed = buf.subarray(start, start + packed)
    const data =
      method === 8
        ? inflateRawSync(compressed, { maxOutputLength: MAX_ZIP_BYTES })
        : Buffer.from(compressed)
    if (data.length !== size || crc32(data) !== crc) throw new Error(`zip 校验失败：${name}`)
    rawEntries.push({ name, data })
  }
  if (!rawEntries.length) throw new Error('zip 压缩包为空')

  const firstSegments = new Set(rawEntries.map((entry) => entry.name.split('/')[0]))
  const stripRoot =
    firstSegments.size === 1 &&
    rawEntries.every((entry) => entry.name.includes('/')) &&
    !rawEntries.some((entry) => entry.name === 'index.mjs')

  mkdirSync(targetDir, { recursive: true })
  for (const entry of rawEntries) {
    const rel = stripRoot ? entry.name.split('/').slice(1).join('/') : entry.name
    if (!rel) continue
    const outPath = join(targetDir, rel)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, entry.data)
  }
  return rawEntries.length
}

export function cleanupNotRainMeowStaging(baseDir?: string) {
  const root = notRainMeowRootDir(baseDir)
  if (!existsSync(root)) return
  try {
    for (const name of readdirSync(root)) {
      if (name.startsWith('.staging-') && existsSync(join(root, name, 'preserved-config'))) continue
      if (name.startsWith('.staging-') || name.endsWith('.tmp')) {
        rmSync(join(root, name), { recursive: true, force: true })
      }
    }
  } catch {}
}

export async function downloadAndInstallNotRainMeow(opts?: {
  baseDir?: string
  mirrors?: GithubMirrorOptions
  signal?: AbortSignal
  apifox?: typeof fetch
  fetcher?: typeof fetch
  apiUrl?: string
  onProgress?: (info: {
    phase: 'downloading' | 'extracting'
    stage: string
    progress: number
    downloadedBytes: number
    totalBytes: number
    version?: string
  }) => void
}): Promise<{ release: NotRainMeowRelease; runtimeDir: string }> {
  const root = notRainMeowRootDir(opts?.baseDir)
  const runtimeDir = notRainMeowRuntimeDir(opts?.baseDir)
  mkdirSync(root, { recursive: true })
  const stagingDir = join(root, '.staging-' + randomUUID().slice(0, 8))
  try {
    opts?.onProgress?.({
      phase: 'downloading',
      stage: '正在获取内置协议端最新版本信息…',
      progress: 5,
      downloadedBytes: 0,
      totalBytes: 0,
    })
    const release = await resolveLatestNotRainMeowRelease({
      mirrors: opts?.mirrors,
      signal: opts?.signal,
      apifox: opts?.apifox,
      fetcher: opts?.fetcher,
      apiUrl: opts?.apiUrl,
      onRetry: reason => opts?.onProgress?.({
        phase: 'downloading',
        stage: `查询版本列表失败（${reason}），正在重试最新版本接口（2/2）…`,
        progress: 5,
        downloadedBytes: 0,
        totalBytes: 0,
      }),
    })
    opts?.signal?.throwIfAborted()

    opts?.onProgress?.({
      phase: 'downloading',
      stage: `正在下载内置协议端 ${release.tag}…`,
      progress: 10,
      downloadedBytes: 0,
      totalBytes: release.size,
      version: release.tag,
    })

    let maxProgress = 10
    let maxBytes = 0
    const zipBuffer = await downloadNotRainMeowZip(release.downloadUrl, release.size, {
      mirrors: opts?.mirrors,
      signal: opts?.signal,
      apifox: opts?.apifox,
      fetcher: opts?.fetcher,
      timeoutMs: 180000,
      onProgress: (downloaded, total) => {
        const effectiveTotal = total > 0 ? total : release.size
        if (downloaded > maxBytes) maxBytes = downloaded
        const ratio = effectiveTotal > 0 ? Math.min(1, maxBytes / effectiveTotal) : 0.4
        const nextProgress = Math.max(maxProgress, Math.round(10 + ratio * 65))
        maxProgress = nextProgress
        opts?.onProgress?.({
          phase: 'downloading',
          stage: `正在下载内置协议端 ${release.tag}…`,
          progress: nextProgress,
          downloadedBytes: maxBytes,
          totalBytes: effectiveTotal,
          version: release.tag,
        })
      },
    }).catch(error => {
      opts?.signal?.throwIfAborted()
      throw new Error(`下载 NotRainMeow ${release.tag} 压缩包失败：${error.name === 'TimeoutError' ? '请求超时，请检查网络后重试' : error.message}`)
    })

    opts?.signal?.throwIfAborted()
    opts?.onProgress?.({
      phase: 'extracting',
      stage: '正在解压并部署内置协议端运行环境…',
      progress: 80,
      downloadedBytes: zipBuffer.length,
      totalBytes: zipBuffer.length,
      version: release.tag,
    })

    opts?.signal?.throwIfAborted()
    mkdirSync(stagingDir, { recursive: true })
    const extractDir = join(stagingDir, 'extracted')
    extractNotRainMeowZip(zipBuffer, extractDir)
    if (!existsSync(join(extractDir, 'index.mjs'))) {
      throw new Error('压缩包中缺少 index.mjs 入口文件')
    }
    opts?.signal?.throwIfAborted()

    const preservedConfigDir = join(stagingDir, 'preserved-config')
    if (existsSync(join(runtimeDir, 'config'))) {
      renameSync(join(runtimeDir, 'config'), preservedConfigDir)
    }
    rmSync(runtimeDir, { recursive: true, force: true })
    renameSync(extractDir, runtimeDir)
    if (existsSync(preservedConfigDir)) {
      rmSync(join(runtimeDir, 'config'), { recursive: true, force: true })
      renameSync(preservedConfigDir, join(runtimeDir, 'config'))
    }
    ensureNotRainMeowWebuiTokenBootstrap(runtimeDir)

    writeMeta(
      {
        tag: release.tag,
        assetName: release.assetName,
        installedAt: Date.now(),
      },
      opts?.baseDir,
    )

    opts?.onProgress?.({
      phase: 'extracting',
      stage: '内置协议端部署完成',
      progress: 92,
      downloadedBytes: zipBuffer.length,
      totalBytes: zipBuffer.length,
      version: release.tag,
    })
    return { release, runtimeDir }
  } finally {
    if (!existsSync(join(stagingDir, 'preserved-config'))) rmSync(stagingDir, { recursive: true, force: true })
  }
}
