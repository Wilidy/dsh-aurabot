import { effortId } from './chat-effort.ts'

export const CHAT_MODEL_EFFORTS = ['', 'low', 'high', 'max']

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' ? v.trim() : '')

export function normalizeSelection(v, catalogEffort = false) {
  if (!isObj(v)) return null
  const provider = str(v.provider)
  const model = str(v.model)
  if (!provider || !model) return null
  const allowed = catalogEffort ? effortId(v.reasoningEffort) : CHAT_MODEL_EFFORTS.includes(v.reasoningEffort)
  const effort = allowed ? v.reasoningEffort : ''
  return { provider, model, reasoningEffort: effort }
}

const EMPTY = () => ({ provider: '', model: '', reasoningEffort: '' })

export function normalizeChatModels(raw) {
  const r = isObj(raw) ? raw : {}
  return {
    privateDefault: normalizeSelection(r.privateDefault) || EMPTY(),
    groupDefault: normalizeSelection(r.groupDefault) || EMPTY(),
  }
}

export function resolveChatModel(cfg, chat, available = null) {
  const source = chat?.kind === 'private' ? 'privateDefault'
    : chat?.kind === 'group' || chat?.kind === 'channel' ? 'groupDefault' : null
  if (!source) return null
  const choice = normalizeSelection(cfg?.chatModels?.[source])
  if (!choice || (Array.isArray(available) &&
      !available.some(m => m.provider === choice.provider && m.model === choice.model))) return null
  return { ...choice, source }
}
