import { hasFullAccess } from '../../src/core/config/permissions.ts'
import { canvasTree } from '../../src/core/config/state/files.ts'
import { createPluginJournal } from './runtime/journal.ts'
import { registerConnectionRoutes } from './panel/platform/connect.ts'
import { biliQrFailureMessage, startBiliQr } from '../modules/bilibili/qr.ts'
import { qrSessions } from '../qr-sessions.ts'
import { qqScanSessions } from '../adapters/qq/qq-official/src/qr.ts'
import { createNotRainMeowController } from '../adapters/qq/onebot-v11/src/notrainmeow.ts'
import { connectionRows, registerBootstrap } from './panel/system/bootstrap.ts'
import { commitGroupClone, commitNewInstance, commitScope } from '../../src/core/config/index.ts'
import { checkAllowed } from '../../src/chat/policy/rules/access.ts'
import { localMediaServices } from '../../src/local/services.ts'
import { defaultModel } from '../../src/core/llm/index.ts'
import { ownerId } from '../../src/core/config/owners.ts'
import { createDialogue } from '../../src/core/llm/session-turn.ts'
import { createMediaAccess } from '../../src/core/message/media/media.ts'
import { createBotsAccessor } from '../../src/core/bot/instance/registry.ts'
import {
  listPersonas,
  readPersona,
  currentPersonaText,
  resolvePersonaId,
  personaNow,
} from '../../src/persona/personas.ts'
import { readLook, lookReferences } from '../../src/persona/persona-look.ts'
import { createModules, API_VERSION } from '../../src/core/module/index.ts'
import { createBridge } from '../../src/core/runtime/bridge.ts'
import { BUILTINS } from '../index.ts'
import { ROOT, VERSION } from './app-info.ts'
import type { AppEnvironment } from './environment.ts'
import type { AppMessaging } from './messaging.ts'

export function createAppPlugins(
  environment: AppEnvironment,
  messaging: AppMessaging,
  overview: Parameters<typeof createBridge>[0]['overview'],
) {
  const {
    ctx, logger, log, bootId, app, getConfig, filter, onRunning, personaMemoryRuntime, setConfig,
  } = environment
  const {
    messageCounts, directory, botProfiles, pairing, botRegistry, adapterRegistry, pipeline, local,
    mutes, listModels, use, generate, engines, contextUsage, http, outbound, deliverModule,
  } = messaging

  const { send, readBody, readRaw, query } = http
  const core = {
    hub: app.hub,
    local,
    mutes,
    logger,
    bridge: null as unknown,

    bots: createBotsAccessor(botRegistry),
    canReadMedia: (bot, message) =>
      checkAllowed(getConfig(), {
        kind: message.type,
        groupId: message.channelId,
        userId: message.userId,
        platform: bot.platform,
        botId: bot.id,
      }).allowed,

    pipeline,

    adapters: {
      start: (spec, config, signal?: AbortSignal, instance?: string, scoped?: boolean) =>
        adapterRegistry.start(spec, config, signal, instance, scoped),
      list: () => adapterRegistry.list(),
      instanceOf: (platform: string, id: string) => adapterRegistry.instanceOf(platform, id),
      connections: () => adapterRegistry.connections(),
    },
    root: ROOT,

    outbound,
    ask: generate,

    listModels,
    cachedModels: () => app.modelCache,
    defaultModel: () => defaultModel(ctx, { model: {} }),
    http: { body: readBody, raw: readRaw, query, send },
    media: createMediaAccess({ root: ROOT, use, config: getConfig }),
    identity: { owner: () => String(ownerId(app.cfg) || '') },
    personas: {
      list: listPersonas,
      read: readPersona,
      current: () => currentPersonaText(app.cfg.persona.current),
      look: (sessionId) => {
        const id = resolvePersonaId((sessionId && app.hub.personaOf(sessionId)) || personaNow(app.cfg))
        const references = id ? lookReferences(id, { lazy: true }) : []
        return {
          get image() {
            return references[0]?.image || null
          },
          references,
          appearance: id ? readLook(id).appearance : '',
        }
      },
    },
    getConfig,

    modules: undefined as unknown,
    dangerGuard: undefined as unknown,
    autotelicAudit: undefined as unknown,
    autotelicAuditOn: false,
  }
  const dialogue = createDialogue({
    authority: (session) => Math.min(session.authority,
      directory.authority({ platform: session.platform, botId: session.bot.id }, session)),
    isOwner: (session) =>
      hasFullAccess(session.authority) &&
      hasFullAccess(directory.authority({ platform: session.platform, botId: session.bot.id }, session)),
    tools: (where, options) => app.mods.chatTools(where, true, options),
    generate: (prompt, turn) =>
      generate({ ...prompt, module: 'chat', turn, observeChat: contextUsage.observe }),
  })
  app.mods = createModules({
    ctx,
    core,
    deliverModule,
    chatLog: createPluginJournal(engines.journalFor),
    isRunning: () => Boolean(app.runtime),
    getConfig,
    setConfig,
    logger,
    version: VERSION,
    builtins: BUILTINS,
    readGroups: canvasTree,
    writeGroups: canvasTree,
    insertInstance(request, reusable) {
      const { config, uuid } = commitNewInstance(request, reusable)
      app.cfg = config
      return uuid
    },
    saveScope(change, revision) {
      const { config, ...result } = commitScope(change, revision)
      if (config) app.cfg = config
      return result
    },
    copyGroup(request, catalog) {
      const { config, summary } = commitGroupClone(request, catalog)
      if (config) app.cfg = config
      return summary
    },
    personaMemoryRuntime,
    initialServices: {
      filter,
      dialogue,
      'room-timeline': engines.timeline,
      'persona-speech': { speak: messaging.attention.speak, think: messaging.attention.think },
      'identity-directory': directory,
      'bot-profiles': botProfiles,
      'log-stream': logger,
      'local-scripts': local,
    },
  })
  const mediaServices = localMediaServices(local, getConfig)
  function refreshLocalServices() {
    for (const { slot, name, service } of mediaServices) {
      const active = local.active(slot)
      app.cfg.local[slot] = active
      app.mods.services.setOverride(name, active ? service : null)
    }
  }
  onRunning(() => {
    refreshLocalServices()
    const off = local.watch(refreshLocalServices)
    return () => {
      off()
      for (const { name } of mediaServices) app.mods.services.setOverride(name, null)
    }
  })
  app.bridge = createBridge({
    ctx,
    getConfig,
    setConfig,
    hub: app.hub,
    mods: app.mods,
    log: logger.child('bridge'),
    version: String(VERSION),
    apiVersion: API_VERSION,
    overview: () => overview(),
    resolveBot: (id, platform) => botRegistry.get(id, platform),
  })
  core.bridge = app.bridge
  core.modules = app.mods
  const qqScans = qqScanSessions()
  const biliScans = qrSessions(startBiliQr, biliQrFailureMessage)
  const notRainMeow = createNotRainMeowController({
    apifox: (url, init) => {
      const http = app.mods.services.get('http')?.client?.('adapter-onebot', 'adapter-onebot')
      if (!http?.apifox) throw Error('请启用 HTTP 服务后重试')
      return http.apifox(url, init)
    },
    getGithubOptions: () => getConfig().github,
    log: logger.child('notrainmeow'),
  })
  const configuredConnections = registerConnectionRoutes({
    pairing,
    http,
    mods: app.mods,
    adapterRegistry,
    botProfiles,
    getConfig,
    setConfig,
    qqScans,
    biliScans,
    notRainMeow,
    onReloadError: (error) => log.warn('重试平台连接失败', error.message),
  })
  app.mods.services.provide('bot-connections', {
    list: () => connectionRows(Boolean(app.cfg.enabled), configuredConnections()),
  })
  registerBootstrap({
    ctx,
    getConfig,
    connections: configuredConnections,
    getMessageStats: messageCounts.snapshot,
    mods: app.mods,
    coreIsReady: () => app.panelCoreReady,
    http,
    bootId,
    VERSION,
    areModulesReady: () => app.modsReady,
    adapterRegistry,
  })

  app.panelCoreReady = true

  return { core, qqScans, biliScans, notRainMeow, configuredConnections, refreshLocalServices }
}

export type AppPlugins = ReturnType<typeof createAppPlugins>
