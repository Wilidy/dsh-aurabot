import {
  publicPluginSettings,
  restorePluginSettings,
  type PluginFields,
} from './plugin-settings.ts'
import { imageOrigin } from './shape/imagegen.ts'
import { publicBotOverrides, restoreBotOverrides } from './bot-overrides.ts'
import { maskPools, restorePoolKeys } from './state/key-pool.ts'
import type { RawPools } from './state/key-pool.ts'
import { normalize } from './state/normalize.ts'
import { allSecrets, getAt, parentOf } from './state/secrets.ts'
import { deepMerge, isObj } from './state/shared.ts'
import type { AurabotConfig, ImageFallback } from './shape/defaults.ts'
import type { RawConfig } from './state/shared.ts'

export function publicConfig(cfg, schemas: PluginFields = new Map()) {
  const c = structuredClone(cfg)
  maskPools(c.voice?.keyPools)

  if (c.memory?.vector && cfg?.memory?.vector?.mode) c.memory.vector.mode = cfg.memory.vector.mode
  c.ext = publicPluginSettings(c.ext || {}, schemas)
  c.botOverrides = publicBotOverrides(c.botOverrides, schemas)
  delete c.ownerAuthorization

  for (const path of allSecrets()) {
    const p = parentOf(c, path, false)
    if (!p) continue
    const k = path.at(-1)
    p[`${k}Set`] = Boolean(p[k])
    p[k] = ''
  }
  for (const e of c.imageGen.fallbacks || []) {
    e.apiKeySet = Boolean(e.apiKey)
    e.apiKey = ''
  }
  return c
}

export function mergeFromPanel(
  current: AurabotConfig,
  incoming: RawConfig | null | undefined,
  schemas: PluginFields = new Map(),
): AurabotConfig {
  const next = deepMerge<AurabotConfig>(current, incoming || {})
  restorePluginSettings(next.ext, current.ext, incoming?.ext, schemas)
  restoreBotOverrides(next, current, incoming?.botOverrides, schemas)
  const incomingVoice = isObj(incoming?.voice) ? incoming.voice : ({} as RawConfig)
  if (incomingVoice.keyPools) {
    next.voice.keyPools = { ...next.voice.keyPools }
    restorePoolKeys(
      next.voice.keyPools,
      current.voice?.keyPools,
      incomingVoice.keyPools as RawPools,
    )
  }

  const incomingVector =
    isObj(incoming?.memory) && isObj(incoming.memory.vector)
      ? incoming.memory.vector
      : ({} as RawConfig)
  const incomingMode = incomingVector.mode
  const keepMode =
    incomingMode === 'local' || incomingMode === 'remote'
      ? incomingMode
      : current?.memory?.vector?.modeExplicit === true
        ? current.memory.vector.mode
        : ''
  if (next.memory?.vector && keepMode) next.memory.vector.mode = keepMode

  const incomingEfforts = incoming?.chatEfforts
  next.chatEfforts =
    incomingEfforts && typeof incomingEfforts === 'object' && Object.keys(incomingEfforts).length
      ? (incomingEfforts as AurabotConfig['chatEfforts'])
      : current.chatEfforts
  for (const path of allSecrets()) {
    const v = getAt(incoming || {}, path)
    const p = parentOf(next, path, v !== undefined)
    if (!p) continue
    const k = path.at(-1)
    if (v === null) p[k] = ''
    else if (v === undefined || v === '') p[k] = getAt(current, path) ?? ''
    delete p[`${k}Set`]
    delete p[`${k}Hint`]
  }
  if (
    isObj(incoming?.imageGen) &&
    !incoming.imageGen.apiKey &&
    imageOrigin(next.imageGen) !== imageOrigin(current.imageGen)
  )
    next.imageGen.apiKey = ''
  if (isObj(incoming?.imageGen) && Array.isArray(incoming.imageGen.fallbacks)) {
    const old = new Map((current.imageGen?.fallbacks || []).map((e) => [e.id, e]))
    next.imageGen.fallbacks = (
      incoming.imageGen.fallbacks as Array<Partial<ImageFallback> | null>
    ).map((e) => ({
      id: e?.id ?? '',
      provider: e?.provider ?? '',
      baseUrl: e?.baseUrl ?? '',
      model: e?.model ?? '',
      apiKey:
        e?.apiKey === null
          ? ''
          : e?.apiKey ||
            (old.has(e?.id ?? '') && imageOrigin(old.get(e.id)) === imageOrigin(e)
              ? old.get(e.id)?.apiKey
              : '') ||
            '',
    }))
  }

  next.bridge.token = current.bridge?.token || ''
  const incomingGroup = isObj(incoming?.group) ? incoming.group : ({} as RawConfig)
  if (isObj(incoming?.chatRooms)) next.chatRooms = incoming.chatRooms as AurabotConfig['chatRooms']
  if (incomingGroup.overrides)
    next.group.overrides = incomingGroup.overrides as AurabotConfig['group']['overrides']

  const incomingChatModels = isObj(incoming?.chatModels) ? incoming.chatModels : ({} as RawConfig)
  if (isObj(incomingChatModels.bots))
    next.chatModels.bots = incomingChatModels.bots as AurabotConfig['chatModels']['bots']
  if (incomingChatModels.privates)
    next.chatModels.privates =
      incomingChatModels.privates as AurabotConfig['chatModels']['privates']
  if (incomingChatModels.groups)
    next.chatModels.groups = incomingChatModels.groups as AurabotConfig['chatModels']['groups']
  if (isObj(incoming?.allow)) next.allow = { ...current.allow, ...incoming.allow }
  if (Array.isArray(incoming?.owners)) next.owners = incoming.owners as AurabotConfig['owners']
  if (isObj(incoming?.commands)) next.commands = incoming.commands as AurabotConfig['commands']
  if (isObj(incoming?.pluginFilters))
    next.pluginFilters = incoming.pluginFilters as AurabotConfig['pluginFilters']
  return normalize(next)
}
