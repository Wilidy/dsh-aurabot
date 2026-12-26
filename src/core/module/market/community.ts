import { directoryDigest, fileDigest, treeDigest } from './fingerprint.ts'
import { pluginVersions } from '../../runtime/releases.ts'
import { preparePluginPurge } from '../../store/index.ts'
import { storageBase } from '../../store/version-root.ts'
import { parse } from 'acorn'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { compareVersions } from '../../runtime/update.ts'
import type { AurabotConfig } from '../../config/index.ts'
import type { AreaLogger } from '../../support/log/logger.ts'
import { pluginPackage } from '../../store/plugin-package.ts'
import { API_VERSION, ID_RE, idDir, userDir } from '../loader.ts'
import { readManifest } from '../manifest.ts'
import { catalogRequirements } from './requirements.ts'
import {
  parseCatalog,
  REGISTRY_URL,
  PAGES_URL,
  LOCAL_REGISTRY,
  type CommunityIndex,
  type CommunityModuleEntry,
} from './catalog.ts'
import { fetchMarketBytes, proxyOptions } from './transport.ts'
import { readZip } from './zip.ts'

export { REGISTRY_URL, PAGES_URL, LOCAL_REGISTRY } from './catalog.ts'
export { readZip, compareVersions }
export const SOURCE_FILE = '.aurabot-source.json'
export const SCRIPTS_FILE = '.aurabot-scripts.json'

interface Source {
  localSha256?: string
  id: string
  version: string
  sha256: string
}
interface ScriptRecord {
  id: string
  version: string
  sha256: string
  source: string
  filename: string
  installedAt: string
}
function failure(error: unknown) {
  return {
    ok: false,
    message: error instanceof Error ? error.message : String(error),
  }
}

interface ModuleStatus {
  localDevelopment?: boolean
  startupFailed?: boolean
  instances?: { id: string; error?: string; startupFailed?: boolean }[]
  id: string
  name: string
  enabled?: boolean
  error?: string
  description?: string
}
interface MarketModules {
  services?: { get(id: string): unknown }
  isBuiltinAdapter?(id: string): boolean
  status(): ModuleStatus[]
  sync(): Promise<unknown>
  stop(id: string, options?: { resetSource?: boolean }): unknown
}
export interface CommunityDeps {
  httpTransport?(): import('../../net/github-download.ts').DownloadTransport
  mods: MarketModules
  getConfig(): AurabotConfig
  setConfig(config: AurabotConfig): void
  log: AreaLogger
  version: string
  registryUrl?: string
  fetcher?: typeof fetch
  retryMs?: number
}
interface Progress {
  id: string
  name: string
  stage: 'index' | 'download' | 'install' | 'start'
  received: number
  total: number
}

function readSource(id: string): Source | undefined {
  if (!ID_RE.test(id)) return
  try {
    const dir = idDir(id)
    if (!lstatSync(dir).isDirectory() || !lstatSync(join(dir, SOURCE_FILE)).isFile()) return
    const source = JSON.parse(readFileSync(join(dir, SOURCE_FILE), 'utf8')) as Source
    if (source.id === id && typeof source.version === 'string') return source
  } catch {}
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

function directory(path: string) {
  mkdirSync(path, { recursive: true })
  if (!lstatSync(path).isDirectory()) throw new Error('插件目录不能是链接')
}

export const localMarketDir = () => storageBase() + '.market-local'
export const localMarketAvailable = () => existsSync(join(localMarketDir(), 'market.json'))

async function readLocalMarketFile(relative: string, limit: number) {
  const file = join(localMarketDir(), relative)
  if ((await stat(file)).size > limit) throw Error('本机市场文件超过索引大小限制')
  return readFile(file)
}

export function createCommunity({
  mods,
  getConfig,
  setConfig,
  log,
  version,
  registryUrl,
  httpTransport,
  fetcher = fetch,
  retryMs = 1000,
}: CommunityDeps) {
  let cache: { at: number; url: string; index: CommunityIndex } | undefined
  let busy = false
  let progress: Progress | null = null
  const registry = () =>
    registryUrl ||
    String(
      getConfig().ext?.market?.registryUrl || process.env.AURABOT_REGISTRY_URL || REGISTRY_URL,
    ).trim()
  const indexUrls = (url: string) => {
    const clean = url.replace(/\/+$/, '')
    if (
      !registryUrl &&
      !process.env.AURABOT_REGISTRY_URL &&
      (clean === REGISTRY_URL || clean === PAGES_URL)
    )
      return [REGISTRY_URL, PAGES_URL]
    return [url]
  }

  const transport = () =>
    httpTransport?.() ?? { fetcher, mirrors: proxyOptions(getConfig().github) }
  async function loadIndex(force: boolean, url = registry()) {
    const { fetcher: request, mirrors: options } = transport()
    const urls = indexUrls(url)
    const key = JSON.stringify([urls, options])
    if (!force && cache?.url === key && Date.now() - cache.at < 300_000) return cache.index
    const parse = (bytes: Buffer) => {
      const parsed = parseCatalog(JSON.parse(bytes.toString('utf8')))
      if (
        urls.length > 1 &&
        !parsed.entries.length &&
        !parsed.personas?.length &&
        !parsed.scripts?.length
      )
        throw Error('市场返回空索引')
      return parsed
    }
    const read = () =>
      url === LOCAL_REGISTRY
        ? readLocalMarketFile('market.json', 4 * 1024 * 1024)
        : fetchMarketBytes(request, urls, options, 'index', 20_000, 4 * 1024 * 1024, parse)
    let bytes: Buffer
    try {
      bytes = await read()
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      await new Promise((done) => setTimeout(done, retryMs))
      bytes = await read()
    }
    const index = parse(bytes)
    cache = { index, url: key, at: Date.now() }
    return index
  }

  function installedDependencies() {
    const installed = new Set<string>()
    for (const { id } of mods.status()) {
      installed.add(id)
      installed.add(pluginPackage(id))
      if (ID_RE.test(id) && existsSync(join(idDir(id), 'package.json'))) {
        for (const service of readManifest(idDir(id)).manifest?.provides || []) installed.add(service)
      }
    }
    return installed
  }

  function blocked(index: CommunityIndex, entry: CommunityModuleEntry, installed = installedDependencies(),
    requirements = catalogRequirements(index.entries, installed, id => !!mods.services?.get(id))(entry)) {
    if (entry.api !== API_VERSION)
      return '需要插件接口 v' + entry.api + '，当前接口为 v' + API_VERSION
    if (compareVersions(entry.minPluginVersion, version) > 0)
      return '需要 AuraBot ' + entry.minPluginVersion + ' 或更新版本'
    const revoked = index.revoked?.find(
      (r) => r.id === entry.id && r.versions.includes(entry.version),
    )
    if (revoked) return '发行版已撤回：' + revoked.reason
    const missingPlugins = requirements.filter(row => row.missing)
    if (missingPlugins.length)
      return '要先装：' + missingPlugins.map(row => row.label + (row.problem ? '（' + row.problem + '）' : '')).join('、')
    const missing = [...new Set(entry.requires?.filter((id) => !installed.has(id) && !mods.services?.get(id)).map((id) => {
      const providers = index.entries.filter(row => row.provides?.includes(id)).map(row => row.displayName || row.id)
      return providers.length ? providers.join(' 或 ') + '（service:' + id + '）' : id
    }))]
    return missing?.length ? '要先装：' + missing.join('、') : ''
  }

  async function localStatus(entry: CommunityModuleEntry, record?: Source) {
    if (!record) return ''
    const dir = idDir(entry.id)
    let expected = record.localSha256
    if (!expected) {
      try {
        const artifact = entry.artifact.sha256 === record.sha256 ? entry.artifact :
          (await pluginVersions(entry, transport())).find(row => row.version === record.version && row.sha256 === record.sha256)
        if (artifact) {
          expected = treeDigest(await download({ ...entry, artifact }, registry(), true))
          const now = readSource(entry.id)
          if (now?.sha256 === record.sha256 && now.version === record.version && !now.localSha256)
            writeFileSync(join(dir, SOURCE_FILE), JSON.stringify({ ...now, localSha256: expected }))
        }
      } catch {}
    }
    if (!expected) return '无法核验原安装包，已跳过更新'
    return directoryDigest(dir, SOURCE_FILE) === expected ? '' : '本地已修改，已跳过更新'
  }

  async function list({ force = false } = {}) {
    const index = await loadIndex(force)
    const dependencies = installedDependencies()
    const resolve = catalogRequirements(index.entries, dependencies, id => !!mods.services?.get(id))
    const entries = await Promise.all(index.entries.map(async (entry) => {
      const record = readSource(entry.id)
      const installed = record?.version || ''
      const protectedReason = await localStatus(entry, record)
      const requirements = resolve(entry)
      return {
        ...entry,
        name: entry.displayName || entry.name,
        installed,
        foreign: !installed && existsSync(idDir(entry.id)),
        modified: Boolean(protectedReason),
        update: Boolean(installed && !protectedReason && (compareVersions(entry.version, installed) > 0 ||
          (entry.version === installed && record.sha256 !== entry.artifact.sha256))),
        requirements,
        blocked: protectedReason || blocked(index, entry, dependencies, requirements),
      }
    }))
    const revoked = (index.revoked || []).flatMap((r) => {
      const installed = readSource(r.id)?.version
      return installed && r.versions.includes(installed)
        ? [{ id: r.id, version: installed, reason: r.reason }]
        : []
    })
    return {
      list: entries,
      revoked,
      generatedAt: index.generatedAt,
      downloads: { at: 0, source: '' },
    }
  }

  async function download(entry: CommunityModuleEntry, registryUrl: string, quiet = false) {
    const { url, size, sha256 } = entry.artifact
    if (!quiet) progress = {
      id: entry.id,
      name: entry.displayName || entry.name,
      stage: 'download',
      total: size,
      received: 0,
    }
    const verify = (data: Buffer) => {
      if (data.length !== size || createHash('sha256').update(data).digest('hex') !== sha256)
        throw Error('安装包校验失败：大小或 SHA-256 与索引不符')
    }
    if (registryUrl === LOCAL_REGISTRY) {
      const bytes = await readLocalMarketFile(join('artifacts', sha256 + '.zip'), size)
      verify(bytes)
      return readZip(bytes)
    }
    const mirror = entry.artifact.mirror
    const cleanRegistry = registryUrl.replace(/\/+$/, '')
    const urls = mirror
      ? cleanRegistry === REGISTRY_URL || cleanRegistry === PAGES_URL
        ? [new URL(mirror, REGISTRY_URL).href, new URL(mirror, PAGES_URL).href, url]
        : [new URL(mirror, registryUrl).href, url]
      : [url]
    const { fetcher: request, mirrors } = transport()
    const bytes = await fetchMarketBytes(
      request,
      urls,
      mirrors,
      'archive',
      120_000,
      size,
      verify,
      (received) => {
        if (!quiet && progress?.stage === 'download')
          progress.received = Math.max(progress.received, received)
      },
    )
    return readZip(bytes)
  }

  async function exclusive(
    action: () => Promise<{ ok: boolean; message: string; archive?: string }>,
  ) {
    if (busy) return { ok: false, message: '上一个操作还没做完，稍等' }
    busy = true
    try {
      return await action()
    } catch (error) {
      const result = failure(error)
      log.warn('模块市场操作失败：', result.message)
      return result
    } finally {
      busy = false
      progress = null
    }
  }

  async function versions(id: string) {
    const index = await loadIndex(false)
    const entry = index.entries.find((e) => e.id === id)
    if (!entry) throw Error('插件不在市场中')
    const rows = await pluginVersions(entry, transport())
    return [
      ...(blocked(index, entry) ? [] : [entry.version]),
      ...rows.map((r) => r.version),
    ].filter((v) => !index.revoked?.some((r) => r.id === id && r.versions.includes(v)))
  }
  const install = (
    id: string,
    options?: { confirmReplace?: boolean; version?: string; from?: string },
  ) =>
    exclusive(async () => {
      const scoped = id.startsWith('@')
      if (!ID_RE.test(scoped ? id.slice(1) : id) || !id.includes('/'))
        throw new Error('请输入市场插件的 @scope/name')
      progress = { id, name: id, stage: 'index', received: 0, total: 0 }
      const catalogUrl = registry()
      const index = await loadIndex(true, catalogUrl)
      const entry = index.entries.find((e) =>
        scoped ? (e.packageName || pluginPackage(e.id)) === id : e.id === id,
      )
      if (!entry) throw new Error('社区库里没有「' + id + '」')
      if (options?.from !== undefined && readSource(entry.id)?.version !== options.from)
        throw Error('本地版本已变化，请刷新后确认')
      let target = entry
      if (options?.version && options.version !== entry.version) {
        if (!readSource(entry.id) || catalogUrl === LOCAL_REGISTRY)
          throw Error('仅支持已安装的在线市场插件切换版本')
        const found = (await pluginVersions(entry, transport())).find((p) => p.version === options.version)
        if (!found) throw Error('目标发行包缺失或无法验证')
        target = {
          ...entry,
          api: API_VERSION,
          requires: [],
          requiredPlugins: [],
          minPluginVersion: '0.0.0',
          version: found.version,
          artifact: found,
        }
      }
      return installEntry(index, target, catalogUrl)
    })

  async function installEntry(
    index: CommunityIndex,
    entry: CommunityModuleEntry,
    catalogUrl: string,
  ) {
    const id = entry.id
    progress = { id, name: entry.displayName || entry.name, stage: 'index', received: 0, total: 0 }
    const why = blocked(index, entry)
    if (why) throw new Error(why)
    const target = idDir(id)
    directory(userDir())
    const parent = dirname(target)
    directory(parent)
    if (readManifest(parent).manifest) throw new Error('作者目录已被本地插件占用')
    if (existsSync(target) && (!lstatSync(target).isDirectory() || !readSource(id)))
      throw new Error('这是你自己的文件夹，请先移走它')
    const baseline = readSource(id)
    const protectedReason = await localStatus(entry, baseline)
    if (protectedReason) throw Error(protectedReason)
    const files = await download(entry, catalogUrl)
    progress.stage = 'install'
    const stage = mkdtempSync(join(userDir(), '.install-'))
    const backup = join(userDir(), '.previous-' + randomUUID())
    let startError = ''
    try {
      for (const [name, data] of files) {
        const path = join(stage, name)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, data)
      }
      const { manifest, error } = readManifest(stage)
      if (!manifest || error) throw new Error(error || '发行包清单无效')
      const pkg = JSON.parse(readFileSync(join(stage, 'package.json'), 'utf8'))
      const incompatible = blocked(index, {
        ...entry,
        api: manifest.api,
        minPluginVersion: manifest.minPluginVersion || '0.0.0',
        requires: manifest.requires,
        requiredPlugins: manifest.requiredPlugins,
      })
      if (incompatible) throw Error(incompatible)
      if (manifest.version !== entry.version)
        throw new Error(
          `市场索引标注 ${entry.name}@${entry.version}，下载包内为 ${pkg.name}@${manifest.version}。请等待市场重新同步后再试。`,
        )
      if (
        (entry.packageName
          ? pkg.name !== entry.packageName
          : pkg.name !== entry.name && pkg.name !== '@' + entry.owner + '/' + entry.name) ||
        pkg.type !== 'module' ||
        pkg.aurabot.api !== entry.api
      )
        throw new Error('发行包的名称、模块类型或接口版本与索引不符')
      writeFileSync(
        join(stage, SOURCE_FILE),
        JSON.stringify({
          id,
          version: entry.version,
          sha256: entry.artifact.sha256,
          localSha256: directoryDigest(stage, SOURCE_FILE),
          source: entry.source,
          installedAt: new Date().toISOString(),
        }),
      )
      const upgrading = existsSync(target)
      const previousSwitch = getConfig().modules[id]
      const developing = mods.status().some((m) => m.id === id && m.localDevelopment)
      const current = readSource(id)
      if (upgrading !== !!baseline || (upgrading && (!current?.localSha256 ||
          current.sha256 !== baseline.sha256 || directoryDigest(target, SOURCE_FILE) !== current.localSha256)))
        throw Error('本地插件已变化，未覆盖')
      let placed = false
      try {
        if (upgrading) {
          if (!developing) mods.stop(id, { resetSource: true })
          renameSync(target, backup)
        } else if (!developing || previousSwitch?.enabled == null) {
          const cfg = getConfig()
          setConfig({
            ...cfg,
            modules: { ...cfg.modules, [id]: { ...previousSwitch, enabled: false } },
          })
        }
        renameSync(stage, target)
        placed = true
        progress.stage = 'start'
        await mods.sync()
        const status = mods.status().find((m) => m.id === id)
        if (!status) throw new Error('宿主没有发现安装的插件')
        if (!status.localDevelopment) {
          if (status.error && !status.startupFailed) throw new Error(status.error)
          const issues = status.error ? [status.error] : []
          for (const instance of status.instances || []) {
            if (!instance.error) continue
            if (!instance.startupFailed) throw new Error(instance.error)
            issues.push('实例「' + instance.id + '」' + instance.error)
          }
          startError = issues.join('\n')
        }
      } catch (error) {
        if (placed) {
          if (!developing) mods.stop(id, { resetSource: true })
          rmSync(target, { force: true, recursive: true })
        }
        if (existsSync(backup)) renameSync(backup, target)
        if (!upgrading) {
          const cfg = getConfig()
          const modules = { ...cfg.modules }
          if (previousSwitch) modules[id] = previousSwitch
          else delete modules[id]
          setConfig({ ...cfg, modules })
        }
        await mods.sync()
        throw error
      }
      rmSync(backup, { force: true, recursive: true })
    } finally {
      rmSync(stage, { force: true, recursive: true })
    }
    log.info('已安装 ' + id + '@' + entry.version)
    if (startError) return { ok: true, startError, message: '更新成功，启动失败：' + startError }
    return { ok: true, message: '已安装 ' + id + '@' + entry.version }
  }

  const updateMany = (items: { id: string; from: string; to: string; sha256?: string }[]) =>
    exclusive(async () => {
      if (
        !Array.isArray(items) ||
        !items.length ||
        items.some(
          (row) =>
            !row ||
            typeof row.id !== 'string' ||
            typeof row.from !== 'string' ||
            !row.from ||
            typeof row.to !== 'string' ||
            !row.to,
        ) ||
        new Set(items.map((row) => row.id)).size !== items.length
      )
        throw Error('更新列表无效，请刷新市场')
      const catalogUrl = registry()
      const index = await loadIndex(true, catalogUrl)
      const entries = new Map(index.entries.map((entry) => [entry.id, entry]))
      const results = []
      for (const { id, from, to, sha256 } of items) {
        try {
          const entry = entries.get(id)
          if (
            !entry ||
            entry.version !== to ||
            readSource(id)?.version !== from ||
            (sha256 && sha256 !== entry.artifact.sha256) ||
            compareVersions(to, from) < 0 ||
            (to === from && (!sha256 || readSource(id)?.sha256 === sha256))
          )
            throw Error('版本已变化，请刷新市场后重新确认')
          const installed = await installEntry(index, entry, catalogUrl)
          results.push({ id, ok: true, ...(installed.startError && { startError: installed.startError }) })
        } catch (error) {
          const result = failure(error)
          log.warn('更新 ' + id + ' 失败：', result.message)
          results.push({ id, ...result })
        }
      }
      const count = results.filter((row) => row.ok).length
      const failedStarts = results.filter((row) => row.startError).length
      return {
        ok: count === items.length,
        message: '已更新 ' + count + ' / ' + items.length + ' 个插件' +
          (failedStarts ? '，其中 ' + failedStarts + ' 个启动失败' : ''),
        results,
      }
    })

  const remove = (id: string, { purge = false } = {}) =>
    exclusive(async () => {
      if (id.startsWith('@')) {
        const installed = mods.status().find((m) => readSource(m.id) && pluginPackage(m.id) === id)
        if (installed) id = installed.id
      }
      if (mods.isBuiltinAdapter?.(id))
        throw Error('内置适配器随框架提供，请在机器人页面删除对应实例')
      if (!ID_RE.test(id) || !readSource(id)) throw new Error('只能卸载市场安装的插件')
      const developing = mods.status().some((m) => m.id === id && m.localDevelopment)
      if (developing && purge) throw Error('开发源码正在使用同一份配置和数据，请选择保留数据卸载')
      const target = idDir(id)
      directory(dirname(target))
      if (!lstatSync(target).isDirectory()) throw new Error('无法归档插件目录')
      const trash = join(userDir(), '.trash')
      directory(trash)
      const folder = id.replace('/', '__') + '-' + randomUUID()
      const archive = 'modules/.trash/' + folder
      if (!developing) mods.stop(id)
      try {
        renameSync(target, join(trash, folder))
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
        `已卸载插件「${id}」，源码归档到 ${archive}，${purge ? '已清除数据和设置' : '已保留数据和设置'}`,
      )
      return { ok: true, archive, message: '已卸载，源码已归档到 ' + archive }
    })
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
      progress = { id, name: id, stage: 'index', received: 0, total: 0 }
      const { script, raw } = await scriptFile(id, digest)
      progress = {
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
        progress.stage = 'start'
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

  return {
    progress: () => progress,
    registryUrl: registry,
    list,
    install,
    versions,
    updateMany,
    remove,
    source: readSource,
    personaFile,
    listMarketScriptsInfo,
    scriptFile,
    importScript,
    installScript,
    removeScript,
    httpTransport: transport,
    listMarketPersonas: async (force = false) => (await loadIndex(force)).personas ?? [],
    listMarketPersonasInfo: async (force = false) => {
      const index = await loadIndex(force)
      return { cards: index.personas ?? [], generatedAt: index.generatedAt || '' }
    },
  }
}
