import { safeMode } from '../../../../src/core/runtime/safe-mode.ts'
import { isHostOwner } from '../../../../src/core/runtime/host-owner.ts'
import { panelSecret } from './secret-field.ts'
import { registeredThemes } from '../../../../src/core/config/plugin-themes.ts'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { cpus, freemem, release, totalmem, type } from 'node:os'
import { DEFAULTS } from '../../../../src/core/config/shape/defaults.ts'
import { configRevision, publicConfig } from '../../../../src/core/config/index.ts'

const STAGE: Record<string, string> = {
  online: 'connected',
  connecting: 'connecting',
  registered: 'connecting',
  offline: 'disconnected',
  error: 'disconnected',
}

function harnessVersion() {
  try {
    if (!process.argv[1]) return
    const entry = realpathSync(process.argv[1])
    if (!/[\\/]lib[\\/]bin\.js$/i.test(entry)) return
    const pkg = JSON.parse(readFileSync(join(dirname(entry), '..', 'package.json'), 'utf8'))
    if (pkg.name === '@deepseek-ai/dsh' && typeof pkg.version === 'string') return pkg.version
  } catch {
  }
}

export function connectionRows(
  enabled: boolean,
  rows: Array<{
    instance: string
    platform: string
    id: string
    selfId: string
    status: string
    nativeActions?: readonly string[]
    protocol?: string
    appId?: string
    nickname?: string
    avatar?: string
    reason?: string
    configured?: boolean
    adapterEnabled?: boolean
  }>,
) {
  return rows.map((row) => {
    const active = enabled && row.adapterEnabled !== false
    return {
      ...(row.appId && { appId: row.appId }),
      ...(row.nickname && { nickname: row.nickname }),
      ...(row.avatar && { avatar: row.avatar }),
      nativeActions: row.nativeActions,
      protocol: row.protocol,
      platform: row.platform,
      instanceId: row.instance,
      ...(row.configured !== undefined && { configured: row.configured }),
      id: row.id,
      selfId: row.selfId,
      enabled: active,
      stage: active ? STAGE[row.status] || 'connecting' : 'disabled',
      status: row.status,
      reason: row.reason || '',
    }
  })
}

export function registerBootstrap({
  ctx = undefined,
  getConfig,
  connections,
  getMessageStats = undefined,
  mods,
  coreIsReady,
  http,
  bootId,
  VERSION,
  areModulesReady,
  adapterRegistry,
}) {
  const { send, route, query } = http

  const controlsView = () => ({
    enabled: Boolean(getConfig().enabled),
    debug: Boolean(getConfig().debug),
    safeMode: safeMode(getConfig()),
  })
  const connectionsView = () => connectionRows(Boolean(getConfig().enabled), connections())

  const navSummary = () => (mods ? mods.summarizeModules() : { navigationRevision: 0, modules: [] })
  const navRevision = () => (mods ? mods.navigationRevision() : 0)

  const bootstrapping = (res) => {
    if (coreIsReady()) return false
    send(res, 503, { ok: false, code: 'BOOTSTRAPPING', bootId })
    return true
  }
  route('/panel/bootstrap', async (req, res) => {
    if (bootstrapping(res)) return
    const nav = navSummary()
    return {
      ok: true,
      bootId,
      configRevision: configRevision(),
      version: VERSION,
      controls: controlsView(),
      connections: connectionsView(),
      modulesReady: areModulesReady(),
      navigationRevision: nav.navigationRevision,
      modules: nav.modules,
      themes: registeredThemes(mods?.services),
      pages: mods ? mods.pages() : [],
    }
  })
  route('/panel/pulse', async (req, res) => {
    if (bootstrapping(res)) return
    return {
      ok: true,
      bootId,
      configRevision: configRevision(),
      navigationRevision: navRevision(),
      controls: controlsView(),
      connections: connectionsView(),
      stats: getMessageStats?.(),
    }
  })
  const { node, electron, chrome, v8, modules, napi, uv, openssl, icu } = process.versions
  const host = {
    version: VERSION,
    harnessVersion: harnessVersion(),
    runtime: { node, electron, chrome, v8, modules, napi, uv, openssl, icu },
    system: [type(), release().match(/^\d+(?:\.\d+)*/)?.[0]].filter(Boolean).join(' '),
    arch: process.arch,
  }
  let previous:
    | {
        total: number
        idle: number
        at: number
        cpu: number | null
        cpuModel: string
        logicalCpus: number
      }
    | undefined
  route('/panel/machine', () => {
    const now = Date.now()
    if (!previous || now - previous.at >= 800) {
      const cores = cpus()
      const idle = cores.reduce((sum, core) => sum + core.times.idle, 0)
      const total = cores.reduce(
        (sum, core) => sum + Object.values(core.times).reduce((a, b) => a + b, 0),
        0,
      )
      const cpu =
        previous && total > previous.total
          ? Math.round(100 * (1 - (idle - previous.idle) / (total - previous.total)))
          : null
      previous = {
        at: now,
        total,
        idle,
        cpu,
        cpuModel: cores[0]?.model.trim().replace(/\s+/g, ' ') || '',
        logicalCpus: cores.length,
      }
    }
    const total = totalmem()
    return {
      ok: true,
      machine: {
        ...host,
        cpu: previous.cpu,
        cpuModel: previous.cpuModel,
        logicalCpus: previous.logicalCpus,
        memory: total - freemem(),
        total,
        uptime: process.uptime(),
      },
    }
  })
  route('/panel/bots', async () => {
    return { ok: true, bots: adapterRegistry.list() }
  })

  route('/panel/browser', async (req) => {
    return {
      ok: true,
      ...(mods.use('browser')?.status(query(req).refresh === '1') ?? {
        found: false,
        candidates: [],
        message: '浏览器插件已停用',
      }),
    }
  })
  route('/panel/secret', async (req, res) => {
    if (req.method !== 'POST' || req.headers?.['x-aurabot-reveal'] !== '1') {
      return send(res, 403, { ok: false, message: '请从配置项查看密码' })
    }
    const ref = await http.readBody(req)
    if (ref?.module === 'server-satori' && !isHostOwner(ctx, req))
      return send(res, 403, { ok: false, message: '只有主人可以查看 Satori 服务端令牌。' })
    return { ok: true, value: panelSecret(getConfig(), mods?.fields, ref) }
  })
  route('/panel/config', async (req, res) => {
    if (bootstrapping(res)) return

    return {
      ok: true,
      bootId,
      configRevision: configRevision(),
      defaults: DEFAULTS,
      config: publicConfig(getConfig(), mods?.fields),
    }
  })
}
