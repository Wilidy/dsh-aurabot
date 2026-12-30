import { adapterReplies, type AdapterReplies } from './adapter-replies.ts'
import { normalizeSelection } from './chat-model.ts'
import type { ChatPolicy } from '../module/context/chat-policy.ts'

export type AdapterChat = AdapterReplies & {
  model?: NonNullable<ChatPolicy['model']>
  personaId?: string
  // Absent on old installations: an explicit binding always wins there.
  personaMode?: 'default'
  independentPolicies?: true
  timeContext?: boolean
  waitMode?: 'adaptive' | 'fixed' | 'off'
}

type Values = Record<string, any>
const object = (v: unknown): v is Values => !!v && typeof v === 'object' && !Array.isArray(v)

export function adapterChatPatch(input: unknown): AdapterChat {
  const result: AdapterChat = {}
  if (!object(input)) return result
  const model = normalizeSelection(input.model, true)
  if (model) result.model = model
  if (typeof input.personaId === 'string' && input.personaId.trim()) result.personaId = input.personaId.trim()
  if (result.personaId && input.personaMode === 'default') result.personaMode = 'default'
  if (input.independentPolicies === true) result.independentPolicies = true
  if (typeof input.timeContext === 'boolean') result.timeContext = input.timeContext
  if (['adaptive', 'fixed', 'off'].includes(input.waitMode)) result.waitMode = input.waitMode
  return { ...result, ...adapterReplies(input) }
}

export function normalizeAdapterChats(raw: unknown): Record<string, AdapterChat> {
  const result: Record<string, AdapterChat> = {}
  if (!object(raw)) return result
  for (const [key, value] of Object.entries(raw)) {
    if (!key || Object.hasOwn(Object.prototype, key) || key.split('@')[0] === 'adapter-sandbox') continue
    const patch = adapterChatPatch(value)
    if (Object.keys(patch).length) result[key] = patch
  }
  return result
}

export function adapterChatPolicy(base: ChatPolicy, patch?: AdapterChat, roomModel = false, groupPersona = false): ChatPolicy {
  if (!patch) return base
  const policy = { ...base }
  if (base.modelInstance && patch.model && !roomModel) policy.model = patch.model
  if (base.personaInstance && patch.personaId && !(patch.personaMode === 'default' && groupPersona))
    policy.personaId = patch.personaId
  policy.signature = JSON.stringify([base.signature, policy.model, policy.personaId, patch.waitMode, patch.timeContext, patch.group, patch.chat])
  return policy
}

export function adapterChatSettings<T extends Values>(cfg: T, patch?: AdapterChat): T {
  if (!patch || (!patch.waitMode && patch.timeContext === undefined && !patch.group && !patch.chat)) return cfg
  const chat = patch.chat
  const wait = { ...cfg.chat?.inputWait, ...chat?.inputWait, ...(patch.waitMode && { mode: patch.waitMode }) }
  if (wait.incompleteSec < wait.quietSec) wait.incompleteSec = wait.quietSec
  return {
    ...cfg,
    ...(patch.group && { group: { ...cfg.group, ...patch.group } }),
    ...((chat || patch.waitMode) && {
      chat: {
        ...cfg.chat, ...chat,
        ...(chat?.triggers && { triggers: { ...cfg.chat?.triggers, ...chat.triggers } }),
        ...((chat?.inputWait || patch.waitMode) && { inputWait: wait }),
      },
    }),
    ...(patch.timeContext !== undefined && {
      ext: { ...cfg.ext, chat: { ...cfg.ext?.chat, timeContext: patch.timeContext } },
    }),
  }
}
