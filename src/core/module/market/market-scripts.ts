import { fileDigest } from './fingerprint.ts'
import { preparePluginPurge } from '../../store/index.ts'
import { parse } from 'acorn'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { idDir, userDir } from '../loader.ts'
import { REGISTRY_URL, PAGES_URL, LOCAL_REGISTRY } from './catalog.ts'
import { fetchMarketBytes } from './transport.ts'
import { type CommunityDeps, directory, readLocalMarketFile, type MarketClient } from './market-client.ts'

export const SCRIPTS_FILE = '.aurabot-scripts.json'

interface ScriptRecord {
  id: string
  version: string
  sha256: string
  source: string
  filename: string
  installedAt: string
}
const SCRIPT_ID_RE = /^[a-z][a-z0-9-]{1,39}$/

function readScriptsMeta(): Record<string, ScriptRecord> {
  try {
    const raw = JSON.parse(readFileSync(join(userDir(), SCRIPTS_FILE), 'utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw))
      return raw as Record<string, ScriptRecord>
  } catch {}
  return {}
}

function writeScriptsMeta(records: Record<string, ScriptRecord>) {
  directory(userDir())
  writeFileSync(join(userDir(), SCRIPTS_FILE), JSON.stringify(records, null, 2) + '\n', 'utf8')
}

function existingSingleScriptFile(id: string): string {
  if (!SCRIPT_ID_RE.test(id)) return ''
  for (const ext of ['.js', '.mjs']) {
    const candidate = join(userDir(), id + ext)
    if (existsSync(candidate)) return candidate
  }
  return ''
}

export function createMarketScripts(
  { mods, getConfig, setConfig, log }: CommunityDeps,
  client: MarketClient,
) {
  const { registry, transport, loadIndex, exclusive } = client
  async function personaFile(
    id: string,
    digest: string,
    purpose: 'preview' | 'install' = 'preview',
  ) {
    const url = registry()
    const card = (await loadIndex(false, url)).personas?.find(
      (row) => row.id === id && row.sha256 === digest,
    )
    if (!card) throw Error('人格市场条目已变化，请刷新市场')
    const path = 'artifacts/' + card.sha256 + '.md'
    function verify(bytes: Buffer) {
      if (
        bytes.length !== card.size ||
        createHash('sha256').update(bytes).digest('hex') !== card.sha256
      )
        throw Error('人格文件校验失败')
    }
    const { fetcher: request, mirrors } = transport()
    let bytes: Buffer
    if (card.rawUrl) {
      bytes = await fetchMarketBytes(
        request,
        [card.rawUrl],
        mirrors,
        'archive',
        20000,
        card.size,
        verify,
      )
    } else if (url === LOCAL_REGISTRY) {
      bytes = await readLocalMarketFile(path, card.size)
    } else {
      const fetchFile = (source: string) =>
        fetchMarketBytes(request, [source], mirrors, 'archive', 20000, card.size, verify)
      const staticUrl = new URL(path, url).href
      bytes =
        purpose === 'install' && card.downloadUrl
          ? await fetchFile(card.downloadUrl).catch(() => fetchFile(staticUrl))
          : await fetchFile(staticUrl)
    }
    verify(bytes)
    return { card, raw: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  }

  async function listMarketScriptsInfo(force = false) {
    const index = await loadIndex(force)
    const meta = readScriptsMeta()
    const scripts = (index.scripts ?? []).map((entry) => {
      const record = meta[entry.id]
      const fileOnDisk = existingSingleScriptFile(entry.id)
      const folderExists = existsSync(idDir(entry.id))
      const managed = Boolean(record && fileOnDisk)
      const installed = Boolean(fileOnDisk)
      const foreign = Boolean((fileOnDisk || folderExists) && !managed)
      const modified = managed && (fileDigest(fileOnDisk) !== record.sha256 || record.filename !== basename(fileOnDisk))
      const update = managed && !modified && record.sha256 !== entry.sha256
      return {
        ...entry,
        installed,
        managed,
        modified,
        foreign,
        update,
        installedVersion: managed ? record.version || '' : '',
        installedSha256: managed ? record.sha256 || '' : '',
      }
    })
    return { scripts, generatedAt: index.generatedAt || '' }
  }

  async function scriptFile(id: string, digest: string) {
    const url = registry()
    let index = await loadIndex(false, url)
    let script = index.scripts?.find((row) => row.id === id && (!digest || row.sha256 === digest))
    if (!script) {
      index = await loadIndex(true, url)
      script = index.scripts?.find((row) => row.id === id && (!digest || row.sha256 === digest))
    }
    if (!script) throw Error('脚本市场条目已变化，请刷新市场')
    const verify = (bytes: Buffer) => {
      if (
        bytes.length !== script!.size ||
        createHash('sha256').update(bytes).digest('hex') !== script!.sha256
      ) {
        throw Error('脚本文件校验失败：大小或 SHA-256 与索引不符')
      }
    }
    const { fetcher: request, mirrors } = transport()
    let bytes: Buffer
    if (url === LOCAL_REGISTRY && script.mirror) {
      bytes = await readLocalMarketFile(script.mirror, script.size)
    } else {
      const cleanRegistry = url.replace(/\/+$/, '')
      const urls = script.mirror
        ? cleanRegistry === REGISTRY_URL || cleanRegistry === PAGES_URL
          ? [
              new URL(script.mirror, REGISTRY_URL).href,
              new URL(script.mirror, PAGES_URL).href,
              script.rawUrl,
            ]
          : [new URL(script.mirror, url).href, script.rawUrl]
        : [script.rawUrl]
      bytes = await fetchMarketBytes(request, urls, mirrors, 'archive', 20_000, script.size, verify)
    }
    verify(bytes)
    return { script, raw: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  }

  const importScript = (filename: string, raw: string) =>
    exclusive(async () => {
      let program
      try {
        program = parse(raw, { ecmaVersion: 'latest', sourceType: 'module' })
      } catch (error) {
        const line = error.loc?.line
        throw Error(line ? '脚本语法错误，请检查第 ' + line + ' 行' : '脚本语法错误')
      }
      const hasApply = program.body.some((node) => {
        if (node.type !== 'ExportNamedDeclaration') return false
        const decl = node.declaration
        if (decl?.type === 'FunctionDeclaration') return decl.id?.name === 'apply'
        if (decl?.type === 'VariableDeclaration')
          return decl.declarations.some(({ id }) => id.type === 'Identifier' && id.name === 'apply')
        return node.specifiers.some(
          ({ exported }) => exported.type === 'Identifier' && exported.name === 'apply',
        )
      })
      if (!hasApply) throw Error('请选择 AuraBot 单文件脚本，文件需要具名导出 apply 函数')
      const slug = filename
        .replace(/\.m?js$/i, '')
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40)
      const id =
        SCRIPT_ID_RE.test(slug) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9]|constructor)$/.test(slug)
          ? slug
          : 'script-' + createHash('sha256').update(raw).digest('hex').slice(0, 12)
      directory(userDir())
      if (
        mods.status().some((entry) => entry.id === id) ||
        existsSync(idDir(id)) ||
        existingSingleScriptFile(id) ||
        readScriptsMeta()[id]
      )
        throw Error('本机已有同名插件或脚本「' + id + '」，请重命名后再导入')
      const target = join(userDir(), id + '.js')
      const tmp = join(userDir(), '.import-' + randomUUID() + '.tmp')
      const cfg = getConfig()
      const previous = cfg.modules[id]
      let placed = false
      try {
        setConfig({ ...cfg, modules: { ...cfg.modules, [id]: { enabled: false } } })
        if (getConfig().modules[id]?.enabled !== false) throw Error('无法保存脚本停用状态')
        writeFileSync(tmp, raw, { flag: 'wx' })
        linkSync(tmp, target)
        placed = true
        await mods.sync()
        const module = mods.status().find((entry) => entry.id === id)
        if (!module || module.error || module.enabled)
          throw Error(module?.error || '未能以停用状态导入脚本')
      } catch (error) {
        if (placed) rmSync(target, { force: true })
        const current = getConfig()
        const modules = { ...current.modules }
        if (previous) modules[id] = previous
        else delete modules[id]
        setConfig({ ...current, modules })
        await mods.sync()
        throw error
      } finally {
        rmSync(tmp, { force: true })
      }
      return { ok: true, id, message: '已导入脚本「' + id + '」，请检查配置后手动启用' }
    })

  const installScript = (id: string, digest = '', from?: string) =>
    exclusive(async () => {
      if (!SCRIPT_ID_RE.test(id)) throw Error('脚本 ID 无效')
      client.progress = { id, name: id, stage: 'index', received: 0, total: 0 }
      const { script, raw } = await scriptFile(id, digest)
      client.progress = {
        id: script.id,
        name: script.name,
        stage: 'install',
        received: script.size,
        total: script.size,
      }
      directory(userDir())
      if (existsSync(idDir(id))) throw Error('同名文件夹插件已存在，请先移除它再安装脚本')
      const meta = readScriptsMeta()
      const existingFile = existingSingleScriptFile(id)
      const managed = Boolean(meta[id] && existingFile)
      if (from && (!managed || meta[id].sha256 !== from)) throw Error('本地脚本已变化，请重新检查')
      if (existingFile && !managed) throw Error('这是你本地自建的脚本文件，请先移走它')
      if (managed && (meta[id].filename !== basename(existingFile) || fileDigest(existingFile) !== meta[id].sha256))
        throw Error('本地脚本已修改，未覆盖')
      const target = join(userDir(), `${id}.js`)
      const tmp = join(userDir(), `.script-${id}-${randomUUID()}.tmp`)
      const backup = join(userDir(), `.script-prev-${id}-${randomUUID()}.bak`)
      const previousSwitch = getConfig().modules[id]
      const previousMeta = meta[id]
      let placed = false
      try {
        writeFileSync(tmp, raw, 'utf8')
        if (existingFile) renameSync(existingFile, backup)
        if (!managed) {
          const cfg = getConfig()
          setConfig({
            ...cfg,
            modules: { ...cfg.modules, [id]: { ...previousSwitch, enabled: false } },
          })
        }
        renameSync(tmp, target)
        placed = true
        meta[id] = {
          id,
          version: script.version || '1.0.0',
          sha256: script.sha256,
          source: script.source,
          filename: `${id}.js`,
          installedAt: new Date().toISOString(),
        }
        writeScriptsMeta(meta)
        client.progress.stage = 'start'
        await mods.sync()
        const status = mods.status().find((m) => m.id === id)
        if (!status || status.error) throw Error(status?.error || '宿主没有发现安装的脚本')
        if (existsSync(backup)) rmSync(backup, { force: true })
      } catch (error) {
        if (existsSync(tmp)) rmSync(tmp, { force: true })
        if (placed && existsSync(target)) rmSync(target, { force: true })
        if (existsSync(backup) && existingFile) renameSync(backup, existingFile)
        const nextMeta = readScriptsMeta()
        if (previousMeta) nextMeta[id] = previousMeta
        else delete nextMeta[id]
        writeScriptsMeta(nextMeta)
        if (!managed) {
          const cfg = getConfig()
          const modules = { ...cfg.modules }
          if (previousSwitch) modules[id] = previousSwitch
          else delete modules[id]
          setConfig({ ...cfg, modules })
        }
        await mods.sync()
        throw error
      }
      log.info(`已安装脚本「${script.name}」(${id}.js)`)
      return { ok: true, message: `已安装脚本「${script.name}」` }
    })

  const removeScript = (id: string, { purge = false } = {}) =>
    exclusive(async () => {
      if (!SCRIPT_ID_RE.test(id)) throw Error('脚本 ID 无效')
      const file = existingSingleScriptFile(id)
      const meta = readScriptsMeta()
      if (!file || !meta[id]) throw Error('只能卸载脚本市场安装的脚本')
      const filename = file.endsWith('.mjs') ? `${id}.mjs` : `${id}.js`
      const trash = join(userDir(), '.trash')
      directory(trash)
      const folder = `${id}-${randomUUID()}`
      const archive = 'modules/.trash/' + folder
      mods.stop(id)
      try {
        mkdirSync(join(trash, folder), { recursive: true })
        renameSync(file, join(trash, folder, filename))
        delete meta[id]
        writeScriptsMeta(meta)
        if (purge) {
          const clearData = preparePluginPurge(id)
          const cfg = getConfig()
          const { [id]: _settings, ...ext } = cfg.ext || {}
          const { [id]: _module, ...modules } = cfg.modules || {}
          setConfig({ ...cfg, ext, modules })
          clearData()
        }
      } finally {
        await mods.sync()
      }
      log.info(
        `已卸载脚本「${id}」，源码归档到 ${archive}，${purge ? '已清除数据和设置' : '已保留数据和设置'}`,
      )
      return { ok: true, archive, message: '已卸载，源码已归档到 ' + archive }
    })

  return { personaFile, listMarketScriptsInfo, scriptFile, importScript, installScript, removeScript }
}
