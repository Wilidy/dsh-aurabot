import { canvasTree } from '../../../../src/core/config/state/files.ts'
import { oneBotAccountId } from '../../../../src/core/config/state/onebot.ts'
import { cancelSlot, untouchedSettings } from './guide-slot.ts'
import { discoverSatoriLogins, satoriEndpoints } from '../../../adapters/satori/src/client.ts'
import { biliQrFailureMessage, startBiliQr } from '../../../modules/bilibili/qr.ts'
import { qrSessions } from '../../../qr-sessions.ts'
import { qqScanSessions } from '../../../adapters/qq/qq-official/src/qr.ts'
import { createNotRainMeowController } from '../../../adapters/qq/onebot-v11/src/notrainmeow.ts'
import { redact } from '../../../../src/core/support/log/redact.ts'
import { sandboxAdapterId } from '../../../../src/core/bot/sandbox.ts'
import { instanceSettings, publicPluginSettings } from '../../../../src/core/config/plugin-settings.ts'
import { INSTANCE_RE, instanceKey } from '../../../../src/core/module/loader.ts'
import {
  type Options,
  record,
  fail,
  reservedSlot,
  expiredSlot,
  createAccountConnector,
} from './connect-account.ts'
import { registerNotRainMeowRoutes } from './notrainmeow-routes.ts'
import { registerStickerImport } from './connect-stickers.ts'

export function registerConnectionRoutes({
  readTree = canvasTree,
  pairing,
  http,
  mods,
  adapterRegistry,
  botProfiles,
  getConfig,
  setConfig,
  onReloadError,
  qqScans = qqScanSessions(),
  biliScans = qrSessions(startBiliQr, biliQrFailureMessage),
  notRainMeow,
}: Options) {
  const nrm =
    notRainMeow ||
    createNotRainMeowController({
      apifox: (url, init) => {
        const http = mods.services.get('http')?.client?.('adapter-onebot', 'adapter-onebot')
        if (!http?.apifox) throw Error('请启用 HTTP 服务后重试')
        return http.apifox(url, init)
      },
      getGithubOptions: () => getConfig().github,
      lookupNickname: (uin) => {
        const live = adapterRegistry
          .connections()
          .find((row) => row.platform === 'qq' && row.selfId === uin && row.nickname)
        if (live?.nickname) return live.nickname
        const cfg = getConfig()
        for (const id of ['adapter-onebot']) {
          const baseProfile = botProfiles?.get(id)
          if (baseProfile?.selfId === uin && baseProfile.name) return baseProfile.name
          const rows = Array.isArray(record(cfg.ext[id]).instances)
            ? (record(cfg.ext[id]).instances as unknown[]).map(record)
            : []
          for (const item of rows) {
            const itemId = String(item.id ?? item.name ?? '').trim()
            if (!itemId) continue
            const p = botProfiles?.get(instanceKey(id, itemId))
            if (p?.selfId === uin && p.name) return p.name
          }
        }
        return ''
      },
    })
  let catalogRevision = -1
  let catalog: ReturnType<typeof mods.adapterCatalog.list> = []
  function connections() {
    const rows = adapterRegistry.connections()
    void botProfiles?.sync(rows)
    for (const { instance, reason } of mods.failedAdapters()) {
      if (!rows.some((row) => row.instance === instance))
        rows.push({
          instance,
          platform: '',
          id: '',
          selfId: '',
          status: 'error',
          reason: redact(reason).slice(0, 400),
        })
    }
    const cfg = getConfig()
    const revision = mods.navigationRevision()
    if (catalogRevision !== revision) {
      catalog = mods.adapterCatalog.list()
      catalogRevision = revision
    }
    const appIds = new Map<string, string>()
    const configured = new Set<string>()
    const disabled = new Set<string>()
    for (const adapter of catalog) {
      const base = record(cfg.ext[adapter.id])
      const instances = Array.isArray(base.instances) ? base.instances.map(record) : []
      const enabled = cfg.modules[adapter.id]?.enabled
      if (
        !cfg.modules[adapter.id]?.baseDisabled &&
        (cfg.modules[adapter.id]?.instanceBotIds?.includes(adapter.id) ||
          adapter.fields.some((field) => Object.hasOwn(base, field.key)))
      )
        instances.unshift({
          id: '',
          enabled: enabled !== false && cfg.modules[adapter.id]?.baseEnabled !== false,
          config: base,
        })
      for (const item of instances) {
        const instance = item.id ? instanceKey(adapter.id, String(item.id)) : adapter.id
        configured.add(instance)
        if (enabled === false || item.enabled === false) disabled.add(instance)
        const settings = record(item.config)
        if (adapter.id === 'adapter-qq-official' && settings.appId)
          appIds.set(instance, String(settings.appId))
        const platform = String(
          settings.platform || base.platform || adapter.platforms.find((p) => p !== '*') || '',
        )
        const existing = rows.find((row) => row.instance === instance)
        if (existing) {
          if (!existing.platform) existing.platform = platform
          existing.protocol ??= adapter.protocol
          continue
        }
        rows.push({
          instance,
          platform,
          protocol: adapter.protocol,
          id: instance,
          selfId: '',
          status: 'offline',
          reason: item.enabled === false || !enabled ? '已停用' : '等待连接',
        })
      }
    }
    return rows.map((row) => {
      const appId = appIds.get(row.instance)
      const cached = botProfiles?.get(row.instance)
      const selfId = row.selfId || cached?.selfId || ''
      const platform = row.platform || cached?.platform || ''
      const nickname = row.nickname || cached?.name || undefined
      const avatar = row.avatar || cached?.avatar || undefined
      return {
        ...row,
        platform,
        selfId,
        ...(nickname ? { nickname } : {}),
        ...(avatar ? { avatar } : {}),
        ...(appId && {
          appId,
          nickname: nickname === selfId ? undefined : nickname,
        }),
        instanceScoped:
          cfg.modules[row.instance.split('@')[0]]?.instanceBotIds?.includes(row.instance) === true,
        adapterEnabled: !disabled.has(row.instance),
        configured: configured.has(row.instance) || row.status === 'online',
      }
    })
  }
  http.route('/panel/connections', () => ({
    ok: true,
    connections: connections(),
  }))
  const { scanRoutes, connectAccount } = createAccountConnector({
    readTree, mods, adapterRegistry, getConfig, setConfig, onReloadError, qqScans, biliScans, connections,
  })
  registerNotRainMeowRoutes(http, nrm, readTree, connectAccount)
  registerStickerImport({ http, adapterRegistry, mods, readTree, getConfig, setConfig })

  for (const { path, adapterId, platform, scans } of scanRoutes)
    http.route(path, async (req) => {
      if (req.method !== 'POST') return fail('请使用 POST')
      const { action, ticket, requestId, reserved } = await http.readBody(req)
      if (action === 'start') {
        if (reserved !== undefined && !reservedSlot(readTree(), reserved, adapterId)) return expiredSlot()
        const onConnected = (scanTicket: string) =>
          connectAccount({
            adapterId,
            platform,
            phase: 'connect',
            newAccount: true,
            revise: true,
            requestId, reserved,
            scanTicket,
          })
        return {
          ok: true,
          ticket: scans.start(String(requestId || ''), onConnected),
        }
      }
      if (typeof ticket !== 'string') return fail('缺少扫码会话')
      if (action === 'cancel') {
        scans.cancel(ticket)
        return { ok: true }
      }
      if (action === 'status') {
        const scan = scans.status(ticket)
        const connection =
          scan.instance && connections().find((row) => row.instance === scan.instance)
        return {
          ok: true,
          ...scan,
          connection: connection?.status,
          reason: connection?.reason,
          enabled: getConfig().enabled,
        }
      }
      return fail('无效的扫码操作')
    })
  http.route('/panel/adapters', () => {
    const cfg = getConfig()
    const installed = mods.adapterCatalog.list()
    const forms = publicPluginSettings(cfg.ext, new Map(installed.map((d) => [d.id, d.fields])))
    return {
      ok: true,
      owners: cfg.owners,
      adapters: installed.map(({ validate, normalize, ...d }) => ({
        ...d,
        enabled: cfg.modules[d.id]?.enabled === true,
        settings: forms[d.id] ?? {},
      })),
      connections: connections(),
    }
  })
  http.route('/panel/satori/logins', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    const { endpoint, token, instance } = record(await http.readBody(req))
    if (typeof endpoint !== 'string' || !endpoint.trim()) return fail('请先填写 Satori 服务地址')
    let credential = typeof token === 'string' ? token : ''
    try {
      if (!credential && instance && token !== null) {
        const [id, suffix] = String(instance).split('@')
        if (id !== 'adapter-satori') return fail('实例无效')
        const saved = instanceSettings(
          getConfig().ext[id],
          [{ key: 'token', type: 'password' }],
          suffix,
        )
        if (
          typeof saved.token === 'string' &&
          typeof saved.endpoint === 'string' &&
          satoriEndpoints(saved.endpoint).ws === satoriEndpoints(endpoint).ws
        )
          credential = saved.token
      }
      return {
        ok: true,
        logins: await discoverSatoriLogins(endpoint, credential),
      }
    } catch {
      return fail('无法读取登录账号，请检查服务地址、访问令牌和服务端连接。')
    }
  })
  http.route('/panel/adapter-form', async (req) => {
    const { adapterId } = record(await http.readBody(req))
    const adapter = mods.adapterCatalog.list().find((entry) => entry.id === adapterId)
    if (!adapter) return fail('请选择已安装的平台适配器')
    const { validate, normalize, ...form } = adapter
    const settings = publicPluginSettings(getConfig().ext, new Map([[adapter.id, adapter.fields]]))
    return {
      ok: true,
      adapter: { ...form, settings: settings[adapter.id] ?? {} },
    }
  })
  http.route('/panel/connect/remove', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    const { instance, reserved, requestId } = record(await http.readBody(req))
    if (typeof instance !== 'string') return fail('机器人实例无效')
    const [id, suffix, extra] = instance.split('@')
    const adapter = mods.adapterCatalog.list().find((row) => row.id === id)
    if (!adapter || extra !== undefined || (suffix !== undefined && !INSTANCE_RE.test(suffix)))
      return fail('找不到适配器实例')
    const cfg = getConfig()
    const old = record(cfg.ext[id])
    const rows = Array.isArray(old.instances) ? old.instances.map(record) : []
    let neverConnected = false
    if (reserved !== undefined) {
      const row = suffix ? rows.find(item => item.id === suffix) : undefined
      const ownerKey = oneBotAccountId(instance, cfg.modules[id]?.legacyOneBotInstances)
      const attempt = suffix ? row?.creationId : cfg.modules[id]?.baseCreationId
      const status = cancelSlot(
        readTree().instances, record(reserved), instance, requestId,
        attempt,
        !!cfg.modules[id]?.instanceBotIds?.includes(instance) &&
          !cfg.adapterRanges?.[instance] && !cfg.adapterChat?.[instance] &&
          untouchedSettings(adapter.fields, suffix ? record(row?.config) : old),
        cfg.owners.some(owner => owner.botId === ownerKey || owner.botId === instance),
      )
      if (status === 'absent') return { ok: true }
      if (status === 'bound') return { ok: true, bound: true }
      if (status !== 'remove') return fail('这份配置已在其他位置更改，已保留。')
      neverConnected = !attempt
    }
    if (suffix && !rows.some((row) => row.id === suffix)) return fail('实例已移除')
    if (!suffix && cfg.modules[id]?.baseDisabled) return fail('实例已移除')
    const remaining = suffix
      ? rows.filter((row) => row.id !== suffix)
      : rows.map((row) => ({
          ...row,
          config: instanceSettings(old, adapter.fields, String(row.id)),
        }))
    const settings = suffix ? { ...old, instances: remaining } : { instances: remaining }
    const baseDisabled = !suffix || Boolean(cfg.modules[id]?.baseDisabled)
    const modules = {
      ...cfg.modules,
      [id]: {
        ...cfg.modules[id],
        baseDisabled,
        instanceBotIds: cfg.modules[id]?.instanceBotIds?.filter((key) => key !== instance),
        enabled: cfg.modules[id]?.enabled === true && (!baseDisabled || remaining.length > 0),
      },
    }
    const priorBots = cfg.modules[id]?.legacyOneBotInstances
    if (priorBots) modules[id].legacyOneBotInstances = priorBots.filter((key) => key !== instance)
    const adapterRanges = { ...cfg.adapterRanges }
    const adapterChat = { ...cfg.adapterChat }
    delete adapterRanges[instance]
    delete adapterChat[instance]
    const ext = { ...cfg.ext, [id]: settings }
    if (baseDisabled && !remaining.length) {
      delete modules[id]
      delete ext[id]
    } else if (!suffix && cfg.canvasInitialized) {
      modules[id].baseEnabled = false
      modules[id].copiesOnly = true
      delete modules[id].baseCreationId
    }
    if (neverConnected) {
      setConfig({ ...cfg, modules, ext, adapterRanges, adapterChat })
      await mods.sync()
      return { ok: true }
    }
    const accounts = connections().filter(row => row.instance === instance)
    const botIds = new Set([instance, oneBotAccountId(instance, priorBots), ...accounts.map(row => row.id)])
    const platforms = new Set(accounts.map(row => row.platform))
    const removedScope = (scope: { botId?: string; platform: string }) =>
      !!scope.botId && botIds.has(scope.botId) &&
      (scope.botId === instance || platforms.has(scope.platform))
    setConfig({
      ...cfg,
      modules,
      adapterRanges,
      adapterChat,
      ext,
      ...(cfg.inboundAccess && {
        inboundAccess: {
          ...cfg.inboundAccess,
          allBots: cfg.inboundAccess.allBots?.filter((row) => !removedScope(row)),
          privateUsers: cfg.inboundAccess.privateUsers.filter((row) => !removedScope(row)),
          groups: cfg.inboundAccess.groups.filter((row) => !removedScope(row)),
          blockedUsers: cfg.inboundAccess.blockedUsers.filter((row) => !removedScope(row)),
          blockedGroups: cfg.inboundAccess.blockedGroups?.filter((row) => !removedScope(row)),
        },
      }),
      accessRules: cfg.accessRules?.filter(row => !removedScope(row)),
      commandPolicies: cfg.commandPolicies?.filter(row => !removedScope(row)),
      owners: cfg.owners.filter((owner) => !removedScope(owner)),
    })
    pairing?.revoke?.(removedScope)
    mods.disposeBotScopes?.({
      adapterInstance: instance,
      matchesScope: removedScope,
    })
    void botProfiles?.remove(instance)
    await mods.sync()
    return { ok: true }
  })
  http.route('/panel/connect/owner', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    const { instance, platform, botId, ownerId, selfId, action, recipient, code } = record(await http.readBody(req))
    const bot = connections().find(
      (row) =>
        row.instance === instance &&
        row.platform === platform &&
        row.instance !== sandboxAdapterId &&
        row.id === botId &&
        row.status === 'online',
    )
    if (!bot) return fail('请等待机器人上线后再绑定主人')
    if (ownerId !== undefined) return fail('请通过私聊验证码绑定主人')
    if (selfId && bot.selfId !== selfId) return fail('登录账号已变化，请重新核对账号')
    if (!pairing || !bot.selfId) return fail('请等待机器人上线')
    try {
      if (action === 'send' || action === 'verify') {
        if (selfId !== bot.selfId || typeof recipient !== 'string' || !recipient.trim()) return fail('请核对账号及用户 ID')
        const id = recipient.trim()
        if (action === 'verify') {
          if (typeof code !== 'string' || !pairing.verify(bot.platform, bot.id, bot.selfId, id, code))
            return fail('验证码或用户 ID 不正确，或验证码已失效。')
          return { ok: true }
        }
        const live = adapterRegistry.get(bot.id, bot.platform)
        if (!live || live.selfId !== bot.selfId) return fail('登录账号已变化，请重新核对账号')
        const ticket = await pairing.send(bot.platform, bot.id, bot.selfId, id, text => live.sendPrivateMessage(id, text))
        return { ok: true, ...ticket }
      }
      if (action !== undefined && action !== 'issue') return fail('未知的验证方式')
      return { ok: true, ...pairing.issue(bot.platform, bot.id, bot.selfId) }
    } catch (error) {
      return fail(error.message)
    }
  })
  http.route('/panel/connect', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    return connectAccount(record(await http.readBody(req)))
  })

  return connections
}
