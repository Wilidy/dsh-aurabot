import { directoryDigest, treeDigest } from './fingerprint.ts'
import { pluginVersions } from '../../runtime/releases.ts'
import { preparePluginPurge } from '../../store/index.ts'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { compareVersions } from '../../runtime/update.ts'
import { pluginPackage } from '../../store/plugin-package.ts'
import { API_VERSION, ID_RE, idDir, userDir } from '../loader.ts'
import { readManifest } from '../manifest.ts'
import { catalogRequirements } from './requirements.ts'
import {
  LOCAL_REGISTRY,
  type CommunityIndex,
  type CommunityModuleEntry,
} from './catalog.ts'
import { readZip } from './zip.ts'
import { failure, type CommunityDeps, directory, createMarketClient } from './market-client.ts'
import { createMarketScripts } from './market-scripts.ts'

export { type CommunityDeps, localMarketDir, localMarketAvailable } from './market-client.ts'
export { SCRIPTS_FILE } from './market-scripts.ts'

export { REGISTRY_URL, PAGES_URL, LOCAL_REGISTRY } from './catalog.ts'
export { readZip, compareVersions }
export const SOURCE_FILE = '.aurabot-source.json'

interface Source {
  localSha256?: string
  id: string
  version: string
  sha256: string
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

export function createCommunity(options: CommunityDeps) {
  const { mods, getConfig, setConfig, log, version } = options
  const client = createMarketClient(options)
  const { registry, transport, loadIndex, download, exclusive } = client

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
    const local = new Set(mods.status().filter(m => m.localDevelopment).map(m => m.id))
    const entries = await Promise.all(index.entries.map(async (entry) => {
      const localDevelopment = local.has(entry.id)
      const record = readSource(entry.id)
      const installed = record?.version || ''
      const protectedReason = localDevelopment ? '' : await localStatus(entry, record)
      const requirements = resolve(entry)
      return {
        ...entry,
        name: entry.displayName || entry.name,
        installed,
        localDevelopment,
        foreign: !localDevelopment && !installed && existsSync(idDir(entry.id)),
        modified: Boolean(protectedReason),
        update: Boolean(!localDevelopment && installed && !protectedReason && (compareVersions(entry.version, installed) > 0 ||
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
      client.progress = { id, name: id, stage: 'index', received: 0, total: 0 }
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
    client.progress = { id, name: entry.displayName || entry.name, stage: 'index', received: 0, total: 0 }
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
    client.progress.stage = 'install'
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
        client.progress.stage = 'start'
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

  return {
    progress: () => client.progress,
    registryUrl: registry,
    list,
    install,
    versions,
    updateMany,
    remove,
    source: readSource,
    ...createMarketScripts(options, client),
    httpTransport: transport,
    listMarketPersonas: async (force = false) => (await loadIndex(force)).personas ?? [],
    listMarketPersonasInfo: async (force = false) => {
      const index = await loadIndex(force)
      return { cards: index.personas ?? [], generatedAt: index.generatedAt || '' }
    },
  }
}
