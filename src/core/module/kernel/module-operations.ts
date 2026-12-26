import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { readManifest } from '../manifest.ts'
import { join } from 'node:path'
import { dataDir, preparePluginPurge } from '../../store/index.ts'
import { BUILTIN_DIR, userDir, ID_RE, idDir } from '../loader.ts'
import { loadDefinition } from './definition.ts'
import type { ModuleKernel } from './module-state.ts'
import type { ModuleBindings } from './module-bindings.ts'
import type { ModuleLifecycle } from './module-lifecycle.ts'
import type { ModuleQueue } from './module-queue.ts'

type RemoveModuleOptions = Partial<Record<'purge', any>>
export function createModuleOperations(
  kernel: ModuleKernel,
  bindings: ModuleBindings,
  lifecycle: ModuleLifecycle,
  queue: ModuleQueue,
) {
  const {
    getConfig, setConfig, version, log, builtinDefs, importer, scanUser, live, services,
    bumpNavigation, coreModules, modCfg, isUserOn, installed,
  } = kernel
  const { exportsOf, inside } = bindings
  const { stopModule } = lifecycle
  const { sync } = queue

  const builtinOff = () =>
    new Set([...builtinDefs.keys()].filter((id) => live.get(id)?.source !== 'builtin'))

  function capabilitiesOf(id) {
    const key = String(id || '')
    if (!ID_RE.test(key)) return []
    const builtin = builtinDefs.get(key)
    const bundled = builtin && (builtin.packageDir || join(BUILTIN_DIR, key))
    const running = live.get(key)
    const locations = running?.dir
      ? [running.dir]
      : modCfg(key).useBuiltin
        ? [bundled]
        : [idDir(key), bundled]
    for (const dir of locations) {
      if (!dir || !existsSync(dir)) continue
      const { manifest } = readManifest(dir, { id: key })
      if (manifest) return manifest.capabilities
    }
    return []
  }

  async function removeModule(id, { purge = false }: RemoveModuleOptions = {}) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, message: 'id 不对' }
    if (builtinDefs.get(id)?.kind === 'adapter')
      return {
        ok: false,
        message: '内置适配器随框架提供，请在机器人页面删除对应实例',
      }

    if (installed.get(id)?.localDevelopment)
      return { ok: false, message: '开发插件请在项目的 plugins 目录中管理源码。' }
    const singleName = existsSync(join(userDir(), `${id}.js`))
      ? `${id}.js`
      : existsSync(join(userDir(), `${id}.mjs`))
        ? `${id}.mjs`
        : ''
    if (singleName) {
      const singleFile = join(userDir(), singleName)
      const trashDir = join(userDir(), '.trash')
      mkdirSync(trashDir, { recursive: true })
      const folder = `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
      stopModule(id)
      try {
        mkdirSync(join(trashDir, folder), { recursive: true })
        renameSync(singleFile, join(trashDir, folder, singleName))
        const scriptsMetaFile = join(userDir(), '.aurabot-scripts.json')
        if (existsSync(scriptsMetaFile)) {
          try {
            const meta = JSON.parse(readFileSync(scriptsMetaFile, 'utf8'))
            if (meta && typeof meta === 'object' && id in meta) {
              delete meta[id]
              writeFileSync(scriptsMetaFile, JSON.stringify(meta, null, 2) + '\n', 'utf8')
            }
          } catch {}
        }
        log.info(`已卸载单文件插件「${id}」，源码归档到 modules/.trash/${folder}`)
        if (purge) {
          const clearData = preparePluginPurge(id)
          const cfg = getConfig()
          const { [id]: _ext, ...ext } = cfg.ext || {}
          const { [id]: _mod, ...modules } = cfg.modules || {}
          setConfig({ ...cfg, ext, modules })
          clearData()
        }
      } finally {
        await sync()
      }
      const dataStatus = purge ? '数据和设置已清除' : '数据和设置已保留'
      return {
        ok: true,
        archive: `modules/.trash/${folder}`,
        message: `删掉了，源码已移到 modules/.trash/${folder}。${dataStatus}。`,
      }
    }
    const dir = idDir(id)
    if (!inside(userDir(), dir)) return { ok: false, message: 'id 不对' }
    if (!existsSync(dir)) return { ok: false, message: `modules/${id} 不存在` }
    if (!lstatSync(dir).isDirectory()) return { ok: false, message: `modules/${id} 不是文件夹` }
    const trash = join(userDir(), '.trash')
    mkdirSync(trash, { recursive: true })
    if (!lstatSync(trash).isDirectory())
      return { ok: false, message: 'modules/.trash 不是文件夹，没法归档' }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const folder = `${id.replaceAll('/', '__')}-${stamp}-${randomUUID().slice(0, 8)}`
    const archive = `modules/.trash/${folder}`
    stopModule(id)
    try {
      renameSync(dir, join(trash, folder))
      log.info(`已卸载插件「${id}」，源码归档到 ${archive}`)
      if (purge) {
        const clearData = preparePluginPurge(id)
        const cfg = getConfig()
        const { [id]: _ext, ...ext } = cfg.ext || {}
        const { [id]: _mod, ...modules } = cfg.modules || {}
        setConfig({ ...cfg, ext, modules })
        clearData()
      }
    } finally {
      await sync()
    }
    const dataStatus = purge ? '数据和设置已清除' : '数据和设置已保留'
    const fallback = builtinDefs.has(id) ? '内置版本会继续运行。' : ''
    return {
      ok: true,
      archive,
      message: `删掉了，源码和本地改动已移到 ${archive}。${dataStatus}。${fallback}`,
    }
  }

  let migrating = false
  async function switchDatabase(from: string, to: string) {
    if (migrating) throw Error('正在迁移数据库。')
    const active = () => services.provider('database-backend')
    if (active() !== from || !from || to === from) throw Error('当前数据库已经改变，请刷新。')
    migrating = true
    try {
      const source = isUserOn() && scanUser().find((entry) => entry.id === to)
      const def = source ? (await loadDefinition(importer, source)).def : builtinDefs.get(to)
      if (typeof def?.openDatabaseBackend !== 'function')
        throw Error('目标插件未安装或版本不支持迁移。')
      const dir = dataDir('modules-data', to)
      const backend = await def.openDatabaseBackend({
        dataDir: (...parts: string[]) => join(dir, ...parts),
      })
      const manager = exportsOf('database')
      if (active() !== from || !manager?.migrate) throw Error('数据库服务尚未就绪。')
      const select = (a: string, b: string) => {
        const cfg = getConfig()
        setConfig({
          ...cfg,
          modules: {
            ...cfg.modules,
            [a]: { ...cfg.modules?.[a], enabled: false },
            [b]: { ...cfg.modules?.[b], enabled: true },
          },
        })
      }
      const unlock = await manager.migrate(backend)
      try {
        select(from, to)
        await sync()
        if (active() !== to || !services.has('database')) throw Error('新数据库启动失败。')
      } catch (error) {
        unlock()
        select(to, from)
        await sync()
        throw error
      }
    } finally {
      migrating = false
    }
  }

  const builtinInventory = () =>
    [...builtinDefs.values()]
      .filter((def) => !coreModules.has(def.id))
      .map((def) => ({
        id: def.id,
        name: def.name || def.id,
        description: def.description || '',
        version: def.version || version,
        builtin: true,
        installed: !modCfg(def.id).removed,
        category: 'builtin',
        kind: def.kind || 'plugin',
      }))

  async function setBuiltinInstalled(id: string, installed: boolean, purge: boolean) {
    if (!installed && builtinDefs.get(id)?.kind === 'adapter')
      return {
        ok: false,
        message: '内置适配器随框架提供，请在机器人页面删除对应实例',
      }
    if (!builtinDefs.has(id) || coreModules.has(id))
      return { ok: false, message: '不能更改此内核功能' }
    if (scanUser().some((entry) => entry.id === id))
      return { ok: false, message: '请先卸载同名的外部插件' }
    if (Boolean(modCfg(id).removed) === !installed) return { ok: true, message: '安装状态已同步' }
    const cfg = getConfig()
    const clearData = !installed && purge ? preparePluginPurge(id) : undefined
    const item = !installed && purge ? {} : cfg.modules?.[id]
    const ext = { ...cfg.ext }
    if (!installed && purge) delete ext[id]
    if (!installed) stopModule(id)
    setConfig({
      ...cfg,
      ext,
      modules: {
        ...cfg.modules,
        [id]: { ...item, enabled: false, removed: !installed },
      },
    })
    bumpNavigation()
    await sync()
    clearData?.()
    const message = (installed ? '已重新安装' : '已卸载') + '内置插件「' + id + '」'
    log.info(message)
    return { ok: true, message }
  }

  return {
    builtinOff, capabilitiesOf, removeModule, switchDatabase, builtinInventory, setBuiltinInstalled,
  }
}
