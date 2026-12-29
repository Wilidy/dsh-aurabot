import { DEFAULTS } from './shape/defaults.ts'
import { voiceInstanceFields } from './shape/voice-instance.ts'
import {
  publicPluginSettings,
  restorePluginSettings,
  type PluginFields,
} from './plugin-settings.ts'
import { imageOrigin } from './shape/imagegen.ts'
import { maskPools, restorePoolKeys } from './state/key-pool.ts'
import type { RawPools } from './state/key-pool.ts'
import { normalize } from './state/normalize.ts'
import { allSecrets, getAt, parentOf } from './state/secrets.ts'
import { deepMerge, isObj } from './state/shared.ts'
import type { AurabotConfig, ImageFallback } from './shape/defaults.ts'
import type { RawConfig } from './state/shared.ts'

function voiceSettingsById(items: unknown) {
  const map = new Map<unknown, RawConfig>()
  if (Array.isArray(items)) for (const row of items)
    if (isObj(row) && isObj(row.config)) map.set(row.id ?? row.name, row.config)
  return map
}

function voiceForm(config: RawConfig) {
  const result: RawConfig = {}
  for (const [name, , kind] of voiceInstanceFields) {
    const path = name.split('.')
    const target = parentOf(result, path, true)
    const key = path.at(-1)
    const value = getAt(config, path)
    if (kind === 'secret') {
      target[key] = ''
      target[key + 'Set'] = Boolean(value)
    } else target[key] = (typeof value === 'string' || typeof value === 'number') ? value : getAt(DEFAULTS.voice, path)
  }
  return result
}

function mergeVoiceForm(previous: RawConfig, form: RawConfig) {
  const result = structuredClone(previous)
  for (const [name, , kind] of voiceInstanceFields) {
    const path = name.split('.')
    const value = getAt(form, path)
    if (kind === 'secret' && value === '') continue
    if (value === null || typeof value === 'string' || typeof value === 'number')
      parentOf(result, path, true)[path.at(-1)] = value ?? ''
  }
  return result
}

export function publicConfig(cfg, schemas: PluginFields = new Map()) {
  const c = structuredClone(cfg)
  delete c.botOverrides
  delete c.runtimeProfiles
  maskPools(c.voice?.keyPools)

  if (c.memory?.vector && cfg?.memory?.vector?.mode) c.memory.vector.mode = cfg.memory.vector.mode
  c.ext = publicPluginSettings(c.ext || {}, schemas)
  const voices = cfg.ext?.voice?.instances
  if (Array.isArray(voices) && Array.isArray(c.ext.voice?.instances)) {
    const values = voiceSettingsById(voices)
    for (const row of c.ext.voice.instances) row.config = voiceForm(values.get(row.id) ?? {})
  }
  delete c.ownerAuthorization
  // Scoped permissions are managed through the owner-only policy endpoint.
  delete c.accessRules
  delete c.commandPolicies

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
  const patches = isObj(incoming?.ext) && isObj(incoming.ext.voice) ? incoming.ext.voice.instances : null
  if (Array.isArray(patches) && Array.isArray(next.ext?.voice?.instances)) {
    const previous = voiceSettingsById(current.ext?.voice?.instances)
    const forms = voiceSettingsById(patches)
    for (const row of next.ext.voice.instances)
      row.config = mergeVoiceForm(previous.get(row.id ?? row.name) ?? {}, forms.get(row.id ?? row.name) ?? {})
  }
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

  if (isObj(incoming?.allow)) next.allow = { ...current.allow, ...incoming.allow }
  if (Array.isArray(incoming?.owners)) next.owners = incoming.owners as AurabotConfig['owners']
  if (isObj(incoming?.commands)) next.commands = incoming.commands as AurabotConfig['commands']
  if (isObj(incoming?.adapterRanges)) next.adapterRanges = incoming.adapterRanges as AurabotConfig['adapterRanges']
  if (isObj(incoming?.adapterChat)) next.adapterChat = incoming.adapterChat as AurabotConfig['adapterChat']
  return normalize(next)
}
