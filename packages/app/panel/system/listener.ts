import { isIP } from 'node:net'
import { randomUUID } from 'node:crypto'
import { isHostOwner } from '../../../../src/core/runtime/host-owner.ts'
import { detectLanConsole } from './lan-console.ts'
import { loopbackEntry } from './loopback-entry.ts'

export function consoleListener(ctx, log) {
  const instanceId = randomUUID()
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/aurabot/login',
    handler(req, res) {
      res.setHeader('X-AuraBot-Instance', instanceId)
      if (req.method === 'GET' || req.method === 'HEAD')
        res.writeHead(302, { Location: '/?aurabotTab=overview', 'Cache-Control': 'no-store' })
      else res.writeHead(405, { Allow: 'GET, HEAD' })
      res.end()
    },
  }), 'aurabot: 兼容旧控制台地址')
  ctx.effect(() => {
    const { host, port, protocol } = ctx.webServer
    if (!isIP(host) || !port || host === '127.0.0.1' || host === '0.0.0.0' || host === '::') return
    const entry = loopbackEntry(host, port, protocol || 'http:')
    entry.on('error', (error) => log.warn('AuraBot 本机入口未启动：', error.message))
    return () => {
      entry.close()
      entry.closeAllConnections()
    }
  }, 'aurabot: 本机控制台入口')
  async function pocketInstallation() {
    const manager = ctx.get?.('pluginManager', false)
    if (!manager?.listBundles) return null
    const bundles = await manager.listBundles()
    const pocket = bundles.find((bundle) => bundle.name === 'dsh-pocket')
    const entryId = pocket?.rows?.find((row) => row.moduleName === 'dsh-pocket')?.entryId
    const row =
      pocket?.enabled && entryId
        ? (await manager.listPlugins()).find((row) => row.entryId === entryId)
        : undefined
    return {
      installed: !!pocket && pocket.availability !== 'missing',
      enabled: pocket?.enabled === true && row?.enabled !== false,
      disabledEntry: row?.enabled === false ? entryId : undefined,
    }
  }
  let activating: Promise<any> | undefined
  async function activatePocket() {
    const state = await pocketInstallation()
    if (!state) return { ok: false, message: '当前 DSH 无法管理插件，请打开插件管理。' }
    if (state.installed && state.enabled) return { ok: true, message: 'DSH Pocket 已启用。' }
    const manager = ctx.get('pluginManager')
    let result
    if (!state.installed) result = await manager.installBundle('dsh-pocket', { enabled: true })
    else if (state.disabledEntry) result = await manager.setPluginEnabled(state.disabledEntry, true)
    else result = await manager.setBundleEnabled('dsh-pocket', true)
    if (result.application === 'restart-required')
      return { ok: true, restart: true, message: 'DSH 已保存更改，重启宿主后生效。' }
    if (result.application !== 'applied')
      return { ok: false, message: 'DSH 未能启用 Pocket，请在插件管理中查看操作结果。' }
    return { ok: true, message: 'DSH Pocket 已启用。' }
  }
  return {
    canEditPermissions(req) {
      return isHostOwner(ctx, req)
    },
    status: () => ({ host: ctx.webServer.host, port: ctx.webServer.port }),
    pocketInstallation,
    enablePocket(req) {
      if (req.method !== 'POST' || !isHostOwner(ctx, req))
        return { ok: false, message: '请通过已登录的 DSH 所有者会话启用 Pocket。' }
      activating ??= activatePocket().finally(() => {
        activating = undefined
      })
      return activating
    },
    detect: (req) => detectLanConsole(ctx.webServer, instanceId, req),
  }
}
