import { oneBotAccountId } from '../../../../src/core/config/state/onebot.ts'
import { pruneBotOverridesForAdapter } from '../../../../src/core/config/bot-overrides.ts'
import { type OwnerPairing } from '../../../../src/core/bot/owner-pairing.ts'
import { discoverSatoriLogins, satoriEndpoints } from '../../../adapters/satori/src/client.ts'
import { listPersonas } from '../../../../src/persona/personas.ts'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { accountFile, readSession, writeSession } from '../../../modules/bilibili/session.ts'
import { biliQrFailureMessage, startBiliQr } from '../../../modules/bilibili/qr.ts'
import { qrSessions } from '../../../qr-sessions.ts'
import { qqScanSessions } from '../../../adapters/qq/qq-official/src/qr.ts'
import { createNotRainMeowController } from '../../../adapters/qq/onebot-v11/src/notrainmeow.ts'
import { redact } from '../../../../src/core/support/log/redact.ts'
import { sandboxAdapterId } from '../../../../src/core/bot/sandbox.ts'
import { isDeepStrictEqual } from 'node:util'
import type { createHttp } from '../../http.ts'
import type { AdapterRegistry } from '../../../../src/core/bot/adapter/registry.ts'
import type { createModules } from '../../../../src/core/module/kernel/create.ts'
import type { AurabotConfig } from '../../../../src/core/config/shape/defaults.ts'
import type { BotProfiles } from '../../../../src/core/store/bot-profiles.ts'
import { mergeFromPanel } from '../../../../src/core/config/panel.ts'
import {
  instanceSettings,
  publicPluginSettings,
} from '../../../../src/core/config/plugin-settings.ts'
import { INSTANCE_RE, instanceKey } from '../../../../src/core/module/loader.ts'
type Data = Record<string, unknown>
interface Options {
  biliScans?: ReturnType<typeof qqScanSessions>
  qqScans?: ReturnType<typeof qqScanSessions>
  notRainMeow?: ReturnType<typeof createNotRainMeowController>
  pairing?: OwnerPairing
  http: ReturnType<typeof createHttp>
  mods: ReturnType<typeof createModules>
  adapterRegistry: AdapterRegistry
  botProfiles?: BotProfiles
  getConfig: () => AurabotConfig
  setConfig: (next: AurabotConfig) => unknown
  onReloadError: (error: Error) => void
}
function record(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : {}
}
const fail = (message: string) => ({ ok: false, message })
export function registerConnectionRoutes({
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
      getGithubOptions: () => getConfig().github,
      lookupNickname: (uin) => {
        const live = adapterRegistry
          .connections()
          .find((row) => row.platform === 'qq' && row.selfId === uin && row.nickname)
        if (live?.nickname) return live.nickname
        const cfg = getConfig()
        for (const id of ['adapter-onebot-notrainmeow', 'adapter-onebot']) {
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
  http.route('/panel/qq-notrainmeow/status', () => ({
    ok: true,
    status: nrm.snapshot(),
  }))
  http.route('/panel/qq-notrainmeow/init', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    const status = await nrm.start()
    return { ok: true, status }
  })
  http.route('/panel/qq-notrainmeow/cancel', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    const status = nrm.cancel()
    return { ok: true, status }
  })
  http.route('/panel/qq-notrainmeow/processes', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    try {
      const status = await nrm.refreshProcesses()
      return { ok: true, status }
    } catch (error) {
      return fail(error instanceof Error ? error.message : '读取 QQ 进程失败')
    }
  })
  http.route('/panel/qq-notrainmeow/launch-qq', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    try {
      const { result, status } = await nrm.launchQq()
      return { ok: result.ok, message: result.message || '', status }
    } catch (error) {
      return fail(error instanceof Error ? error.message : '启动 QQ 失败')
    }
  })
  http.route('/panel/qq-notrainmeow/reset-token', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    try {
      const { url, token, status } = await nrm.resetWebuiToken()
      return { ok: true, webuiUrl: url, webuiToken: token, status }
    } catch (error) {
      return fail(error instanceof Error ? error.message : '重置 WebUI token 失败')
    }
  })
  http.route('/panel/qq-notrainmeow/inject', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    const { pid, requestId } = record(await http.readBody(req))
    const numericPid = Number(pid)
    if (!Number.isFinite(numericPid) || numericPid <= 0) return fail('无效的 QQ 进程 PID')
    try {
      const injected = await nrm.inject(numericPid)
      const connected = (await connectAccount({
        adapterId: 'adapter-onebot-notrainmeow',
        platform: 'qq',
        phase: 'connect',
        newAccount: true,
        revise: true,
        requestId,
        settings: {
          selfId: injected.uin,
        },
      })) as { ok?: boolean; message?: string; instance?: string }
      if (!connected.ok) return fail(connected.message || '接入机器人失败')
      return {
        ok: true,
        instance: connected.instance,
        uin: injected.uin,
        nickname: injected.nickname,
        wsUrl: injected.wsUrl,
        status: nrm.snapshot(),
      }
    } catch (error) {
      return fail(error instanceof Error ? error.message : '注入 QQ 进程失败')
    }
  })
  const scanRoutes = [
    {
      path: '/panel/qq-official/scan',
      adapterId: 'adapter-qq-official',
      platform: 'qq',
      scans: qqScans,
    },
    {
      path: '/panel/bilibili/scan',
      adapterId: 'adapter-bilibili',
      platform: 'bilibili',
      scans: biliScans,
    },
  ]
  for (const { path, adapterId, platform, scans } of scanRoutes)
    http.route(path, async (req) => {
      if (req.method !== 'POST') return fail('请使用 POST')
      const { action, ticket, requestId } = await http.readBody(req)
      if (action === 'start') {
        const onConnected = (scanTicket: string) =>
          connectAccount({
            adapterId,
            platform,
            phase: 'connect',
            newAccount: true,
            revise: true,
            requestId,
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
    const { instance } = record(await http.readBody(req))
    if (typeof instance !== 'string') return fail('机器人实例无效')
    const [id, suffix, extra] = instance.split('@')
    const adapter = mods.adapterCatalog.list().find((row) => row.id === id)
    if (!adapter || extra !== undefined || (suffix !== undefined && !INSTANCE_RE.test(suffix)))
      return fail('找不到适配器实例')
    const cfg = getConfig()
    const old = record(cfg.ext[id])
    const rows = Array.isArray(old.instances) ? old.instances.map(record) : []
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
    const botIds = new Set([
      instance,
      oneBotAccountId(instance, priorBots),
      ...connections()
        .filter((row) => row.instance === instance)
        .map((row) => row.id),
    ])
    const platforms = new Set(
      connections()
        .filter((row) => row.instance === instance)
        .map((row) => row.platform),
    )
    const removedScope = (scope: { botId?: string; platform: string }) =>
      scope.botId &&
      botIds.has(scope.botId) &&
      (scope.botId === instance || platforms.has(scope.platform))
    const bots = { ...cfg.chatModels?.bots }
    const pendingBots = { ...cfg.chatModels?.pendingBots }
    delete pendingBots[instance]
    for (const key of Object.keys(bots)) {
      if (!key.startsWith('[')) continue
      try {
        const [platform, botId] = JSON.parse(key)
        if (removedScope({ platform, botId })) delete bots[key]
      } catch {}
    }
    const botOverrides = pruneBotOverridesForAdapter(cfg.botOverrides, {
      adapterInstance: instance,
      matchesScope: removedScope,
    })
    setConfig({
      ...cfg,
      modules,
      botOverrides,
      chatModels: { ...cfg.chatModels, bots, pendingBots },
      ext: { ...cfg.ext, [id]: settings },
      ...(cfg.persona && {
        persona: {
          ...cfg.persona,
          bindings: (cfg.persona.bindings || []).filter((row) => !removedScope(row)),
        },
      }),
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
      owners: cfg.owners.filter((owner) => !removedScope(owner)),
      // 移除连接时去掉它自己的档案绑定；别的连接绑到它那份档案的保留，档案数据还在。
      profileBindings: (cfg.profileBindings || []).filter((row) => !removedScope(row)),
    })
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
    const { instance, platform, botId, ownerId, selfId } = record(await http.readBody(req))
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
      return { ok: true, ...pairing.issue(bot.platform, bot.id, bot.selfId) }
    } catch (error) {
      return fail(error.message)
    }
  })
  http.route('/panel/connect', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    return connectAccount(record(await http.readBody(req)))
  })
  async function connectAccount(body: Data) {
    const { adapterId, platform } = body
    if (body.instance !== undefined && typeof body.instance !== 'string') return fail('实例名无效')
    let instance = typeof body.instance === 'string' ? body.instance : ''
    const adapter = await mods.adapterCatalog.resolve(adapterId)
    if (!adapter) return fail('请选择已安装的平台适配器')
    if (
      typeof platform !== 'string' ||
      !/^[a-z][\w.-]{0,63}$/.test(platform) ||
      !adapter.platforms.includes(platform)
    )
      return fail('平台与适配器不匹配')
    const requestId = body.requestId
    if (
      requestId !== undefined &&
      (typeof requestId !== 'string' || !/^[a-f0-9]{32}$/i.test(requestId))
    )
      return fail('无效的接入请求')
    if (
      body.phase !== undefined &&
      (body.newAccount !== true ||
        !requestId ||
        !['connect', 'persona'].includes(String(body.phase)))
    )
      return fail('接入步骤无效')
    let setupModel: { provider: string; model: string } | undefined
    if (body.setupModel !== undefined) {
      const { provider, model } = record(body.setupModel)
      if (
        body.newAccount !== true ||
        typeof provider !== 'string' ||
        typeof model !== 'string' ||
        Boolean(provider) !== Boolean(model) ||
        [provider, model].some((v) => v.length > 512 || /[\p{Cc}]/u.test(v))
      )
        return fail('所选模型无效')
      setupModel = { provider, model }
    }
    if (body.newAccount === true) {
      if (adapter.id === sandboxAdapterId) return fail('请在聊天沙盒的插件设置中管理本地机器人')
      if (
        body.ownerIds !== undefined &&
        (!Array.isArray(body.ownerIds) || body.ownerIds.length > 0)
      )
        return fail('请在机器人上线后通过私聊绑定主人')
      if (
        body.phase !== 'connect' &&
        (typeof body.persona !== 'string' ||
          !listPersonas().some((card) => card.id === body.persona))
      )
        return fail('请选择可用的角色卡')
    }
    if (instance && (!adapter.reusable || !INSTANCE_RE.test(instance)))
      return fail('此适配器不支持该实例名')
    const cfg = getConfig()
    const id = adapter.id
    if (
      body.settings !== undefined &&
      (body.settings === null || typeof body.settings !== 'object' || Array.isArray(body.settings))
    )
      return fail('适配器配置应为对象')
    const input = { ...record(body.settings) }
    let sessionCookie: string | undefined
    if (
      id === 'adapter-bilibili' &&
      (Object.hasOwn(input, 'cookie') || Object.hasOwn(input, 'selfId'))
    )
      return fail('请通过扫码设置哔哩哔哩登录账号')
    if (
      body.phase !== 'persona' &&
      body.newAccount === true &&
      (id === 'adapter-onebot' || id === 'adapter-onebot-notrainmeow') &&
      !body.scanTicket &&
      !/^\d+$/.test(String(input.selfId || '').trim())
    )
      return fail('请填写用于核对网关的机器人 QQ 号')
    const keys = new Set(adapter.fields.map((f) => f.key))
    if (Object.keys(input).some((key) => !keys.has(key))) return fail('含有适配器未声明的配置项')
    if (keys.has('platform')) input.platform = platform
    const old = record(cfg.ext[id])
    const rows = Array.isArray(old.instances) ? old.instances.map(record) : []
    const baseTaken =
      !cfg.modules[id]?.baseDisabled &&
      (adapterRegistry.connections().some((r) => r.instance === id) ||
        adapter.fields.some((f) => Object.hasOwn(old, f.key)) ||
        cfg.modules[id]?.enabled === true)
    let revising = false
    if (body.newAccount === true && typeof requestId === 'string') {
      const prior = rows.find(
        (row) => row.creationId === requestId || row.id === 'bot-' + requestId,
      )
      const replay =
        cfg.modules[id]?.baseCreationId === requestId && !cfg.modules[id]?.baseDisabled
          ? id
          : prior
            ? instanceKey(id, String(prior.id))
            : ''
      if (body.phase === 'persona' && replay && body.instanceKey === replay) {
        const savedPlatform = record(prior?.config || old).platform
        if (savedPlatform && savedPlatform !== platform) return fail('接入平台已改变')
        const botId = oneBotAccountId(replay, cfg.modules[id]?.legacyOneBotInstances)
        const bindings = cfg.persona.bindings.filter(
          (b) => !(b.platform === platform && b.botId === botId && !b.type),
        )
        bindings.push({ platform, botId, persona: String(body.persona) })
        if (!isDeepStrictEqual(bindings, cfg.persona.bindings))
          setConfig({ ...cfg, persona: { ...cfg.persona, bindings } })
        return { ok: true, instance: replay, platform }
      }
      if (body.phase === 'persona') return fail('接入会话已改变，请返回连接参数重新确认')
      if (replay && !body.revise) return { ok: true, instance: replay, platform }
      if (replay) {
        if (
          body.revise &&
          cfg.owners.some(
            (owner) =>
              owner.platform === platform &&
              owner.botId === oneBotAccountId(replay, cfg.modules[id]?.legacyOneBotInstances),
          )
        ) {
          return fail('此实例已经绑定主人，请到机器人页面管理已绑定的账号')
        }
        revising = true
        instance = replay === id ? '' : String(prior.id)
      }
    }
    if (body.scanTicket !== undefined) {
      const route = scanRoutes.find(
        (route) => route.adapterId === id && route.platform === platform,
      )
      if (
        !route ||
        body.newAccount !== true ||
        typeof requestId !== 'string' ||
        typeof body.scanTicket !== 'string'
      )
        return fail('扫码会话与适配器不匹配')
      const credential = route.scans.credentials(body.scanTicket, requestId)
      if (!credential) return fail('扫码授权尚未完成或已过期，请返回重新扫码')
      if (id === 'adapter-bilibili' && 'appId' in credential) {
        input.selfId = credential.appId
        sessionCookie = credential.clientSecret
      } else Object.assign(input, credential)
    }
    if (id === 'adapter-bilibili' && body.newAccount === true) {
      if (!body.scanTicket) return fail('请使用哔哩哔哩手机端扫码接入账号')
      const uid = String(input.selfId)
      if (
        ((!revising || instance) && !cfg.modules[id]?.baseDisabled && String(old.selfId) === uid) ||
        rows.some((row) => row.id !== instance && String(record(row.config).selfId) === uid)
      )
        return fail('这个 UID 已有机器人实例')
    }
    if (id === 'adapter-qq-official' && body.newAccount === true) {
      const appId = String(input.appId || '').trim()
      if (!/^\d{1,40}$/.test(appId)) return fail('请填写数字格式的机器人 AppID')
      input.appId = appId
      if (
        revising &&
        instance &&
        String(record(rows.find((r) => r.id === instance)?.config).appId) !== appId
      )
        return fail('更换机器人 AppID 请另行添加账号')
      if (!revising) {
        if (
          (!cfg.modules[id]?.baseDisabled && String(old.appId) === appId) ||
          rows.some((r) => String(record(r.config).appId) === appId)
        )
          return fail('这个 AppID 已有机器人实例，请在机器人账号中管理')
        instance = appId
      }
    }
    if (body.newAccount === true && !revising && (baseTaken || rows.length > 0)) {
      if (!adapter.reusable) return fail('此适配器只支持一个账号')
      if (!instance) instance = 'bot-' + (requestId || randomUUID().slice(0, 8))
    }
    if (
      body.newAccount === true &&
      !revising &&
      instance &&
      rows.some((row) => row.id === instance)
    )
      return fail('实例名已被使用')
    const row = rows.find((r) => (r.id ?? r.name) === instance)
    const changes = {
      ...row,
      ...(requestId && body.newAccount === true && { creationId: requestId }),
      id: instance,
      enabled: true,
      config: { ...record(row?.config), ...input },
    }
    const settings = instance
      ? {
          instances: row ? rows.map((r) => (r === row ? changes : r)) : [...rows, changes],
        }
      : input
    const moduleSwitch = {
      enabled: true,
      ...(instance && id === 'adapter-qq-official' && !old.appId && { baseDisabled: true }),
      ...(!instance && {
        baseDisabled: false,
        baseEnabled: true,
        ...(typeof requestId === 'string' && { baseCreationId: requestId }),
      }),
    }
    const patch = { modules: { [id]: moduleSwitch }, ext: { [id]: settings } }
    const next = mergeFromPanel(cfg, patch, new Map(mods.fields).set(id, adapter.fields))
    const result = adapter.validate(instanceSettings(next.ext[id], adapter.fields, instance))
    if (result && !result.ok) return fail(result.error || '适配器配置无效')
    try {
      next.ext[id] = adapter.normalize(old, next.ext[id])
    } catch (error) {
      return fail(error instanceof Error ? error.message : '适配器配置无效')
    }
    const key = instance ? instanceKey(id, instance) : id
    if (body.newAccount === true) {
      next.setupGuideDismissed = true
      if (setupModel) {
        if (setupModel.model) next.chatModels.pendingBots[key] = setupModel
        else delete next.chatModels.pendingBots[key]
      }
      next.modules[id].instanceBotIds = [
        ...new Set([...(cfg.modules[id]?.instanceBotIds || []), key]),
      ]
      const botId = oneBotAccountId(key, cfg.modules[id]?.legacyOneBotInstances)
      if (body.phase !== 'connect') {
        const bindings = (cfg.persona.bindings || []).filter(
          (b) => !(b.platform === platform && b.botId === botId && !b.type),
        )
        next.persona = {
          ...next.persona,
          bindings: [...bindings, { platform, botId, persona: String(body.persona) }],
        }
      }
    }
    const file = sessionCookie && accountFile(String(input.selfId))
    const previousCookie = file && readSession(file)
    if (file) writeSession(file, sessionCookie)
    try {
      if (!isDeepStrictEqual(cfg, next)) setConfig(next)
      else if (file || connections().some((row) => row.instance === key && row.status === 'error'))
        void mods.reload(key).catch(onReloadError)
    } catch (error) {
      if (file) {
        if (previousCookie) writeSession(file, previousCookie)
        else rmSync(file, { force: true })
      }
      throw error
    }
    if (typeof body.scanTicket === 'string' && body.phase !== 'connect')
      scanRoutes.find((route) => route.adapterId === id)?.scans.cancel(body.scanTicket)
    const bot = connections().find(
      (b) => b.instance === key && (!b.platform || b.platform === platform),
    )
    return {
      ok: true,
      state: bot?.status || 'waiting',
      instance: key,
      platform,
    }
  }
  return connections
}
