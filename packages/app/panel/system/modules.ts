import { safeMode } from '../../../../src/core/runtime/safe-mode.ts'
import { DEFAULTS } from '../../../../src/core/config/shape/defaults.ts'
import { instanceSections } from '../../../../src/core/config/plugin-sections.ts'
import { targetOptions } from './targets.ts'
import { registerGroupRoutes } from './groups.ts'
import { readLocalFile } from '../local-file.ts'
import { registerSchemaFiles } from './schema-files.ts'
import { canvasCatalog } from '../../../../src/core/config/state/files.ts'
import { moduleDefaults, resetPreview } from './module-defaults.ts'
import { API_VERSION, PKG } from '../../../../src/core/module/index.ts'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { gzip } from 'node:zlib'
import { promisify } from 'node:util'
import { ROOT } from '../../../../src/core/support/util/root.ts'
import { join } from 'node:path'
import { configRevision, publicConfig, mergeFromPanel } from '../../../../src/core/config/index.ts'
import {
  REGISTRY_URL,
  PAGES_URL,
  LOCAL_REGISTRY,
  localMarketAvailable,
} from '../../../../src/core/module/market/community.ts'
import { registerSimulationRoutes } from './simulation.ts'

const compress = promisify(gzip)

export function registerModuleRoutes({
  http,
  mods,
  getConfig,
  community,
  setConfig,
  log,
  openFolder,
  hub,
  pipeline,
  directory,
  waitPlugins,
  bots,
}) {
  const { route, query, readBody, send } = http

  registerSchemaFiles(http, mods, getConfig)
  route('/modules/schema-options', async (req) => {
    if (
      req.method !== 'POST' ||
      !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || '')
    )
      return { ok: false, message: '请使用 POST JSON 请求' }
    const { source, draft = {}, moduleId, instance } = await readBody(req)
    if (typeof source !== 'string' || !draft || typeof draft !== 'object' || Array.isArray(draft))
      return { ok: false, message: '无效的候选项请求' }
    try {
      if (source === 'aurabot.onlineBots') {
        const options = bots.list().filter(bot => bot.status === 'online' && bot.platform && bot.id)
          .map(bot => ({ value: JSON.stringify([bot.platform, bot.id]),
            label: [bot.user?.nick || bot.user?.name, bot.selfId, bot.platform + '/' + bot.id].filter(Boolean).join(' · ') }))
        return { ok: true, options }
      }
      if (source === 'aurabot.bot' || source === 'aurabot.channel') return await targetOptions({
        bots, adapterUuid: mods.adapterUuid,
        conversations: (platform, id) => directory.conversationTargets(platform, id, false, true).values(),
      }, source, draft)
      const id = typeof moduleId === 'string' ? moduleId : ''
      const key = id && typeof instance === 'string' && instance ? id + '@' + instance : id
      return { ok: true, options: await mods.schemaOptions(source, draft, key) }
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })

  registerGroupRoutes(http, mods)
  const preview = (room: string, user: string) => hub?.previewChatTools?.(room, user)
  route('/modules/tool-catalog', req => query(req).view === 'model'
    ? { ok: true, model: mods.modelToolCatalog(preview) }
    : ({
      ok: true,
      tools: mods.toolCatalog(preview),
      accounts: (bots?.list() || [])
        .filter((b) => b.status === 'online')
        .map(({ platform, id, selfId }) => ({ platform, botId: id, selfId })),
    }))
  route('/modules', async () => ({
    ok: true,
    dir: mods.dir(),
    safeMode: safeMode(getConfig()),
    apiVersion: API_VERSION,
    list: mods.status(),
    prompt: mods.promptFor(''),
  }))
  route('/modules/switch-database', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const { from, to, confirmed } = await readBody(req)
    if (confirmed !== true) return { ok: false, message: '请确认迁移数据库。' }
    const before = getConfig()
    await mods.switchDatabase(from, to)
    mods.testEnabledServices?.(before, getConfig())
    return {
      ok: true,
      config: publicConfig(getConfig(), mods.fields),
      configRevision: configRevision(),
      modules: mods.status(),
    }
  })
  if (process.env.AURABOT_DEV === '1')
    route('/modules/hmr', () => ({ ok: true, ...mods.reloadDiagnostics() }))
  route('/modules/service-health', async (req, res) => {
    const after = Number(query(req).after ?? -1)
    const controller = new AbortController()
    const close = () => controller.abort()
    res.once?.('close', close)
    try {
      return {
        ok: true,
        ...(await mods.healthUpdates(after, controller.signal)),
      }
    } finally {
      res.off?.('close', close)
    }
  })
  route('/modules/service-test', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const { id, account } = await readBody(req)
    const result = await mods.testService(id, account)
    return { ...result, modules: mods.status() }
  })
  for (const action of ['copy', 'remove']) {
    route('/modules/instance/' + action, async (req) => {
      if (req.method !== 'POST' || !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || ''))
        return { ok: false, message: '请使用 POST JSON 请求' }
      try {
        const { id, instance = '', uuid, revision } = await readBody(req)
        const tree = canvasCatalog()
        const source = tree.instances.find(row => row.moduleId === id && row.instance === instance)
        if (!source || uuid !== source.id || revision !== tree.revision)
          throw Error('分组或配置已更新，请刷新后再操作')
        const mod = mods.status().find(m => m.id === id)
        if (!mod) throw Error('找不到插件')
        if (action === 'copy') {
          if (!mod.reusable) throw Error('该插件不支持复制配置。')
          const { created } = mods.cloneGroup({ id: uuid, revision, single: true })
          return { ok: true, instance: created }
        }
        if (mod.locked || (mod.kind === 'adapter' && id !== 'adapter-sandbox'))
          throw Error('此实例不能在这里删除')
        const cfg = getConfig()
        const master = cfg.modules[id]
        const old = cfg.ext[id] ?? {}
        const rows = (old.instances ?? []).filter(row => (row.id ?? row.name) !== instance)
        if (!master || (instance ? rows.length === old.instances?.length || !old.instances : master.baseDisabled))
          throw Error('实例已移除')
        const next = { ...cfg, modules: { ...cfg.modules }, ext: { ...cfg.ext } }
        if (!instance || master.baseDisabled) {
          if (rows.length) {
            next.modules[id] = { ...master, enabled: rows.some(row => row.enabled !== false),
              baseDisabled: true, baseEnabled: false, copiesOnly: true }
            next.ext[id] = { instances: rows }
          } else {
            delete next.modules[id]
            delete next.ext[id]
          }
          for (const key of instanceSections(id, cfg.canvasInitialized)) next[key] = structuredClone(DEFAULTS[key])
        } else {
          next.ext[id] = { ...old, instances: rows }
          next.modules[id] = { ...master, enabled: master.enabled !== false &&
            (master.baseEnabled !== false || rows.some(row => row.enabled !== false)) }
        }
        setConfig(next)
        await waitPlugins()
        return { ok: true }
      } catch (error) {
        return { ok: false, message: error.message }
      }
    })
  }
  route('/modules/community', async (req) => {
    try {
      return {
        ok: true,
        ...(await community.list({ force: query(req).force === '1' })),
      }
    } catch (error) {
      return { ok: false, message: error.message, list: [] }
    }
  })
  route('/modules/scripts/market', async (req) => {
    try {
      return {
        ok: true,
        ...(await community.listMarketScriptsInfo(query(req).force === '1')),
      }
    } catch (error) {
      return { ok: false, message: error.message, scripts: [] }
    }
  })
  route('/modules/scripts/market/preview', async (req) => {
    try {
      const q = query(req)
      return {
        ok: true,
        ...(await community.scriptFile(String(q.id || ''), String(q.sha256 || ''))),
      }
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })
  route('/modules/scripts/import', async (req) => {
    const { filename, raw } = await readLocalFile(req, http.readRaw, /\.m?js$/i)
    return community.importScript(filename, raw)
  })
  route('/modules/scripts/market/install', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const b = await readBody(req)
    return {
      ...((await community.installScript(String(b.id || ''), String(b.sha256 || ''), b.from)) as Record<
        string,
        any
      >),
      modules: mods.status(),
    }
  })
  route('/modules/scripts/market/remove', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const b = await readBody(req)
    return {
      ...((await community.removeScript(String(b.id || ''), {
        purge: b.purge === true,
      })) as Record<string, any>),
      modules: mods.status(),
    }
  })
  route('/modules/builtins', () => ({
    ok: true,
    list: mods.builtinInventory(),
  }))
  route('/modules/builtins/install-state', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const { id, installed, purge } = await readBody(req)
    if (typeof installed !== 'boolean') return { ok: false, message: '安装状态无效' }
    return {
      ...(await mods.setBuiltinInstalled(id, installed, purge === true)),
      modules: mods.status(),
    }
  })
  route('/modules/tutorial', async () => {
    try {
      return {
        ok: true,
        text: readFileSync(join(PKG, 'sdk', 'API.md'), 'utf8'),
      }
    } catch (error) {
      return { ok: false, message: '教程文件不见了' }
    }
  })
  route('/modules/community/progress', async () => ({
    ok: true,
    progress: community.progress(),
  }))
  route('/modules/community/update-many', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    return community.updateMany((await readBody(req)).items)
  })
  route('/modules/community/versions', async (req) => ({
    ok: true,
    versions: await community.versions(String((await readBody(req)).id || '')),
  }))
  route('/modules/community/install', async (req) => {
    const b = await readBody(req)
    return {
      ...((await community.install(String(b.id || ''), {
        confirmReplace: b.confirmReplace === true,
        version: b.version,
        from: b.from,
      })) as Record<string, any>),
      modules: mods.status(),
    }
  })
  route('/modules/community/remove', async (req) => {
    const b = await readBody(req)
    return {
      ...((await community.remove(String(b.id || ''), {
        purge: b.purge === true,
      })) as Record<string, any>),
      modules: mods.status(),
    }
  })
  route('/modules/remove', async (req) => {
    const b = await readBody(req)
    return {
      ...(await mods.remove(String(b.id || ''), { purge: b.purge === true })),
      list: mods.status(),
    }
  })

  route('/panel/market/registry', async (req) => {
    if (String(req?.method || 'GET').toUpperCase() === 'POST') {
      const b = await readBody(req)
      const u = String(b.registryUrl ?? '')
        .trim()
        .slice(0, 1000)
        .replace(/\/+$/, '')
      if (u === LOCAL_REGISTRY && !localMarketAvailable())
        return { ok: false, message: '尚未生成本机开发市场' }
      if (u && u !== LOCAL_REGISTRY && !/^https?:\/\//i.test(u))
        return {
          ok: false,
          message: '要填 http(s):// 开头的完整地址，如 https://example.com/registry/index.json',
        }
      setConfig(mergeFromPanel(getConfig(), { ext: { market: { registryUrl: u } } }))
      log.info(`面板已保存模块市场地址｜${u || '（留空，回到内置 GitHub 索引）'}`)
      return {
        ok: true,
        registryUrl: community.registryUrl(),
        message: '已保存市场设置',
      }
    }
    return {
      ok: true,
      registryUrl: community.registryUrl(),
      default: REGISTRY_URL,
      sources: [
        {
          id: 'github',
          label: 'GitHub 官方源',
          url: REGISTRY_URL,
          note: '默认；海外直连，国内偶尔慢',
        },
        {
          id: 'pages',
          label: 'GitHub Pages',
          url: PAGES_URL,
          note: '市场构建发布的同版索引',
        },
        ...(localMarketAvailable()
          ? [{ id: 'local', label: '本机开发市场', url: LOCAL_REGISTRY }]
          : []),
        {
          id: 'custom',
          label: '自定义',
          url: '',
          note: '自建索引 / ghproxy 中转 / 内网部署',
        },
      ],
    }
  })
  route('/modules/default-settings', async (req) => {
    const { id } = await readBody(req)
    const mod = mods.status().find((m) => m.id === id)
    return mod
      ? {
          ok: true,
          ...moduleDefaults(mod, getConfig()),
          preview: resetPreview(mod, getConfig(), mods.fields),
        }
      : { ok: false, message: '找不到这个插件' }
  })
  route('/modules/reload', async (req) => {
    const id = String((await readBody(req)).id || '')
    if (!id) {
      await mods.sync()
      return { ok: true, message: '检查过了', list: mods.status() }
    }
    const m = await mods.reload(id)
    return {
      ok: Boolean(m && !m.error),
      message: m?.error ? '加载失败：' + m.error : '重新加载好了',
      list: mods.status(),
    }
  })
  route('/modules/create', async (req) => {
    const b = await readBody(req)
    const r = mods.create(String(b.id || '').trim(), String(b.name || '').trim())
    if (r.ok) await mods.sync()
    return {
      ...r,
      list: mods.status(),
      prompt: r.ok ? mods.promptFor(String(b.id).trim()) : '',
    }
  })
  route('/modules/prompt', async (req) => ({
    ok: true,
    prompt: mods.promptFor(String(query(req).id || '')),
  }))
  route('/modules/open', async (req) => {
    const id = String(query(req).id || '')
    const directory = id ? mods.moduleDirectory(id) : mods.dir()
    if (!directory) return { ok: false, message: '找不到插件目录' }
    return openFolder(directory)
  })

  registerSimulationRoutes({ mods, getConfig, hub, pipeline, bots, http })

  const clientAsset = (file: string) => async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, '')
    try {
      const source = await readFile(join(ROOT, 'dist', file))
      const accepted = String(req.headers?.['accept-encoding'] || '').split(',')
      const gzipAllowed = accepted.some(item => /^\s*gzip\s*(?:;\s*q\s*=\s*(?!0(?:\.0*)?\s*$)[\d.]+)?\s*$/i.test(item))
      const body = gzipAllowed ? await compress(source) : source
      res.setHeader?.('vary', 'accept-encoding')
      if (gzipAllowed) res.setHeader?.('content-encoding', 'gzip')
      send(res, 200, body, 'text/javascript; charset=utf-8')
    } catch {
      send(res, 503, { ok: false, message: '本地组件包暂不可用。' })
    }
  }
  route('/modules/affect.js', clientAsset('openaffectui.js'))
  route('/modules/persona-merge.js', clientAsset('persona-merge.js'))
  route('/modules/panel', async (req, res) => {
    const src = mods.panelSource(String(query(req).id || ''))
    if (src === null) return send(res, 404, '')
    send(res, 200, src, 'text/javascript; charset=utf-8')
  })
}
