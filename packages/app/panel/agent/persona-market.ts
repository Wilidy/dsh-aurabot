import { createHash, randomUUID } from 'node:crypto'
import {
  constants, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { fileDigest } from '../../../../src/core/module/market/fingerprint.ts'
import { parsePersona, personaDir } from '../../../../src/persona/personas.ts'
import { isValidPersonaId, personaHeader } from '../../../../src/persona/frontmatter.ts'

const sourceFile = '.aurabot-source.json'
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')

function readSource(folder: string) {
  try {
    const path = join(folder, sourceFile)
    const stat = lstatSync(path)
    if (stat.isFile() && stat.size < 4096) return JSON.parse(readFileSync(path, 'utf8'))
  } catch {}
}

export function cardStatus(id: string, upstream: string, root = personaDir()) {
  if (!isValidPersonaId(id)) return { installed: false, update: false }
  const folder = join(root, id)
  const file = join(folder, id + '.md')
  if (!existsSync(folder)) return { installed: false, update: false }
  try {
    if (lstatSync(folder).isDirectory()) {
      const source = readSource(folder)
      if (source?.id === id && source.localSha256 && source.sha256 && source.localSha256 === fileDigest(file))
        return { installed: true, update: source.sha256 !== upstream, installedSha256: source.sha256 }
    }
  } catch {}
  return { installed: true, update: false, modified: true }
}

// The market may supply the display name outside the Markdown. Compare exactly what install writes.
function prepareCard(raw: string, displayName: string) {
  const parsed = parsePersona('', raw)
  if (!parsed.body) throw Error('人格正文为空')
  let installed = raw
  if (!parsed.name && displayName) {
    const name = displayName.replace(/[\r\n]+/g, ' ')
    const text = raw.replace(/^\uFEFF/, '')
    const header = personaHeader(text)
    installed = header
      ? '---\n' + header[1] + '\nname: ' + name + '\n---\n' + text.slice(header[0].length)
      : '---\nname: ' + name + '\n---\n\n' + text
  }
  return { installed, parsed }
}

export const conflict = { ok: false as const, message: '本机已有这个 ID 的人格，请换一个 ID' }
export function storeCard(base: string, raw: string, displayName: string, allowCopy: boolean, market?: { sha256: string; from?: string }) {
  const { installed, parsed } = prepareCard(raw, displayName)
  const root = personaDir()
  let localId = base
  let folder = join(root, localId)
  const updating = !!market?.from
  if (market) {
    const state = cardStatus(base, market.sha256, root)
    if (state.modified) return { ok: false as const, code: 'LOCAL_MODIFIED', message: '本地人格已有更改，未覆盖。请先对比更改或另存为副本。' }
    if (updating && state.installedSha256 !== market.from) return conflict
    if (state.installed && !updating) return conflict
  }
  if (!updating) for (let number = 2; ; number++) {
    try {
      mkdirSync(folder)
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (!allowCopy) return conflict
      const suffix = '-' + number
      localId = base.slice(0, 40 - suffix.length) + suffix
      folder = join(root, localId)
    }
  }
  try {
    writeCard(folder, localId, installed, updating, market?.sha256)
  } catch (error) {
    if (!updating) {
      try { rmdirSync(folder) } catch {}
    }
    throw error
  }
  return { ok: true as const, localId, parsed }
}

// Only the Markdown and, when following a verified release, the tracking record are replaced.
// Supplements, local artwork and per-group settings live alongside them.
function writeCard(folder: string, id: string, raw: string, replace: boolean, release?: string) {
  const file = join(folder, id + '.md')
  const tmp = join(folder, '.' + randomUUID() + '.tmp')
  const metadata = join(folder, sourceFile)
  const revision = digest(raw)
  const backup = tmp + '.previous'
  let retainBackup = false
  try {
    writeFileSync(tmp, raw, { flag: 'wx' })
    if (release) {
      const source = { id, sha256: release, localSha256: revision }
      writeFileSync(tmp + '.json', JSON.stringify(source), { flag: 'wx' })
    }
    if (replace && release) copyFileSync(file, backup, constants.COPYFILE_EXCL)
    if (replace) renameSync(tmp, file)
    else linkSync(tmp, file)
    if (release) {
      try { renameSync(tmp + '.json', metadata) } catch (error) {
        if (replace) {
          try { renameSync(backup, file) } catch (cause) {
            retainBackup = true
            throw Error('写入市场记录失败，原文件无法自动恢复，备份保留在人格目录的 ' + basename(backup), { cause })
          }
        } else rmSync(file, { force: true })
        throw error
      }
    }
    return revision
  } finally {
    if (!retainBackup) rmSync(backup, { force: true })
    rmSync(tmp, { force: true })
    rmSync(tmp + '.json', { force: true })
  }
}

const maxLocalBytes = 1024 * 1024

function localCard(id: string) {
  const folder = join(personaDir(), id)
  const path = join(folder, id + '.md')
  if (!existsSync(folder) || !lstatSync(folder).isDirectory() || !existsSync(path))
    throw Error('找不到本地人格文件，请刷新人格市场')
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > maxLocalBytes) throw Error('请选择不超过 1 MiB 的本地人格文件')
  const bytes = readFileSync(path)
  const local = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  return { folder, revision: digest(bytes), local }
}

function validCard(id: unknown, sha256: unknown) {
  return typeof id === 'string' && id !== 'dafeiyu' && id === id.trim().toLowerCase() &&
    isValidPersonaId(id) && typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256)
}

export function registerPersonaComparison({ http, community, bridge, personaPost }) {
  const { route, readBody, readRaw } = http
  // Pin the verified public text the user actually reviewed, never a local draft.
  const reviewed = new Map<string, string>()
  route('/persona/market/compare', async (req, res) => {
    if (!personaPost(req, res)) return
    const { id, sha256 } = await readBody(req)
    if (!validCard(id, sha256)) return { ok: false, message: '人格市场条目无效' }
    const { card, raw } = await community.personaFile(id, sha256)
    const { installed: market } = prepareCard(raw, card.name)
    const { folder, local, revision } = localCard(id)
    const key = id + ':' + sha256
    reviewed.delete(key)
    reviewed.set(key, market)
    if (reviewed.size > 16) reviewed.delete(reviewed.keys().next().value)
    return { ok: true, revision, local, market, tracked: readSource(folder)?.id === id }
  })

  route('/persona/market/resolve', async (req, res) => {
    if (!personaPost(req, res)) return
    const bytes = await readRaw(req, 6 * maxLocalBytes + 4096)
    const { id, sha256, revision, action, raw } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (!validCard(id, sha256) || (action !== 'overwrite' && action !== 'save'))
      return { ok: false, message: '人格或保存操作无效' }
    const market = reviewed.get(id + ':' + sha256)
    if (market === undefined)
      return { ok: false, code: 'STALE', message: '对比已过期，请重新读取后再保存' }
    const content = action === 'overwrite' ? market : raw
    if (typeof content !== 'string' || content.includes('\0') ||
        Buffer.byteLength(content) > maxLocalBytes || !content.isWellFormed())
      return { ok: false, message: '人格文件必须是 1 MiB 以内的 UTF-8 文本' }
    if (!parsePersona(id, content).body) return { ok: false, message: '人格正文不能为空' }

    // No await between the last disk check and the atomic replacement.
    const current = localCard(id)
    if (current.revision !== revision)
      return { ok: false, code: 'STALE', message: '本地文件已被其他操作修改，未覆盖。请先复制需要保留的编辑，再重新读取。' }
    const synced = content === market
    const next = writeCard(current.folder, id, content, true, synced ? sha256 : undefined)
    bridge.refresh()
    return { ok: true, revision: next, synced, status: cardStatus(id, sha256) }
  })
}
