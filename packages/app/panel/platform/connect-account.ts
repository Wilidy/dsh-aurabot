import { canvasTree } from '../../../../src/core/config/state/files.ts'
import { indexTree } from '../../../../src/core/config/canvas/tree.ts'
import { oneBotAccountId } from '../../../../src/core/config/state/onebot.ts'
import { untouchedSettings } from './guide-slot.ts'
import { type OwnerPairing } from '../../../../src/core/bot/owner-pairing.ts'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { accountFile, readSession, writeSession } from '../../../modules/bilibili/session.ts'
import { qqScanSessions } from '../../../adapters/qq/qq-official/src/qr.ts'
import { createNotRainMeowController } from '../../../adapters/qq/onebot-v11/src/notrainmeow.ts'
import { oneBotAddressError } from '../../../adapters/qq/onebot-v11/src/endpoint.ts'
import { sandboxAdapterId } from '../../../../src/core/bot/sandbox.ts'
import { isDeepStrictEqual } from 'node:util'
import type { createHttp } from '../../http.ts'
import type { AdapterRegistry } from '../../../../src/core/bot/adapter/registry.ts'
import type { createModules } from '../../../../src/core/module/kernel/create.ts'
import type { AurabotConfig } from '../../../../src/core/config/shape/defaults.ts'
import type { BotProfiles } from '../../../../src/core/store/bot-profiles.ts'
import { mergeFromPanel } from '../../../../src/core/config/panel.ts'
import { instanceSettings } from '../../../../src/core/config/plugin-settings.ts'
import { INSTANCE_RE, instanceKey } from '../../../../src/core/module/loader.ts'

type Data = Record<string, unknown>
export interface Options {
  readTree?: () => ReturnType<typeof canvasTree>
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
export function record(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : {}
}
export const fail = (message: string) => ({ ok: false, message })

export function reservedSlot(tree: ReturnType<typeof canvasTree>, value: unknown, moduleId: string) {
  const { id, groupId } = record(value)
  const entry = tree.instances.find(row => row.id === id && row.moduleId === moduleId && row.groupId === groupId)
  if (!entry || !indexTree(tree).active.has(entry.id)) return
  return entry
}
export const expiredSlot = () => fail('目标配置已变更或所在分组已关闭，请返回原分组重新接入。')
export function createAccountConnector({
  readTree, mods, adapterRegistry, getConfig, setConfig, onReloadError, qqScans, biliScans, connections,
}: Pick<Options, 'readTree' | 'mods' | 'adapterRegistry' | 'getConfig' | 'setConfig' | 'onReloadError' |
  'qqScans' | 'biliScans'> & { connections: () => any[] }) {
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
        body.phase !== 'connect')
    )
      return fail('接入步骤无效')
    if (body.setupModel !== undefined) return fail('请在分组中配置模型')
    if (body.newAccount === true) {
      if (adapter.id === sandboxAdapterId) return fail('请在聊天沙盒的插件设置中管理本地机器人')
      if (
        body.ownerIds !== undefined &&
        (!Array.isArray(body.ownerIds) || body.ownerIds.length > 0)
      )
        return fail('请在机器人上线后通过私聊绑定主人')
      if (body.persona !== undefined) return fail('请在分组中配置人格')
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
      body.newAccount === true &&
      id === 'adapter-onebot' &&
      !body.scanTicket &&
      !/^\d+$/.test(String(input.selfId || '').trim())
    )
      return fail('请填写用于核对网关的机器人 QQ 号')
    const keys = new Set(adapter.fields.map((f) => f.key))
    if (id === 'adapter-onebot' && keys.has('connectionMode') &&
        body.newAccount && !input.connectionMode)
      input.connectionMode = 'external'
    if (Object.keys(input).some((key) => !keys.has(key))) return fail('含有适配器未声明的配置项')
    if (keys.has('platform')) input.platform = platform
    const old = record(cfg.ext[id])
    const rows = Array.isArray(old.instances) ? old.instances.map(record) : []
    const baseTaken =
      !cfg.modules[id]?.baseDisabled &&
      (cfg.modules[id]?.instanceBotIds?.includes(id) ||
        adapterRegistry.connections().some((r) => r.instance === id) ||
        adapter.fields.some((f) => Object.hasOwn(old, f.key)) ||
        cfg.modules[id]?.enabled === true)
    if (body.reserved !== undefined && (body.newAccount !== true || !requestId || instance)) return expiredSlot()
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
      if (body.reserved !== undefined) {
        const slot = reservedSlot(readTree(), body.reserved, id)
        if (!slot) return expiredSlot()
        const key = slot.instance ? instanceKey(id, slot.instance) : id
        if (replay && replay !== key) return expiredSlot()
        if (!replay) {
          const entry = slot.instance ? rows.find(r => r.id === slot.instance) : undefined
          const existing = slot.instance ? record(entry?.config) : old
          if (slot.enabled !== false || (slot.instance && !entry) ||
              !cfg.modules[id]?.instanceBotIds?.includes(key) ||
              cfg.adapterRanges?.[key] || cfg.adapterChat?.[key] ||
              !untouchedSettings(adapter.fields, existing) ||
              cfg.owners.some(owner => owner.botId === key)) return expiredSlot()
          instance = slot.instance
          revising = true
        }
      }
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
    if (id === 'adapter-bilibili' && body.newAccount === true && !body.scanTicket)
      return fail('请使用哔哩哔哩手机端扫码接入账号')
    if (id === 'adapter-qq-official' && body.newAccount === true) {
      const appId = String(input.appId || '').trim()
      if (!/^\d{1,40}$/.test(appId)) return fail('请填写数字格式的机器人 AppID')
      input.appId = appId
    }
    if (body.newAccount === true && !revising) {
      if (!adapter.reusable && (baseTaken || rows.length)) return fail('此适配器只支持一个账号')
      if (adapter.reusable) instance = randomUUID()
    }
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
      ...(instance && !baseTaken && { baseDisabled: true }),
      ...(!instance && {
        baseDisabled: false,
        baseEnabled: true,
        ...(typeof requestId === 'string' && { baseCreationId: requestId }),
      }),
    }
    const patch = { modules: { [id]: moduleSwitch }, ext: { [id]: settings } }
    const next = mergeFromPanel(cfg, patch, new Map(mods.fields).set(id, adapter.fields))
    const instanceConfig = instanceSettings(next.ext[id], adapter.fields, instance)
    if (id === 'adapter-onebot' && keys.has('wsUrl') && body.newAccount === true) {
      const problem = oneBotAddressError(instanceConfig)
      if (problem) return fail(problem)
    }
    const result = adapter.validate(instanceConfig)
    if (result && !result.ok) return fail(result.error || '适配器配置无效')
    try {
      next.ext[id] = adapter.normalize(old, next.ext[id])
    } catch (error) {
      return fail(error instanceof Error ? error.message : '适配器配置无效')
    }
    const key = instance ? instanceKey(id, instance) : id
    if (body.newAccount === true) {
      next.setupGuideDismissed = true
      next.modules[id].instanceBotIds = [
        ...new Set([...(cfg.modules[id]?.instanceBotIds || []), key]),
      ]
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
  return { scanRoutes, connectAccount }
}
