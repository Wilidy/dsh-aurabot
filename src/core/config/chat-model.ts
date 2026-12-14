import { botAccountKey } from '../bot/account-key.ts'

export const CHAT_MODEL_EFFORTS = ['', 'low', 'high', 'max']

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' ? v.trim() : '')

export function normalizeSelection(v) {
  if (!isObj(v)) return null
  const provider = str(v.provider)
  const model = str(v.model)
  if (!provider || !model) return null
  const effort = CHAT_MODEL_EFFORTS.includes(v.reasoningEffort) ? v.reasoningEffort : ''
  return { provider, model, reasoningEffort: effort }
}

function normalizeMap(v) {
  const out: Record<string, any> = {}
  if (!isObj(v)) return out
  for (const [k, sel] of Object.entries(v)) {
    const id = String(k).replace(/\D/g, '')
    const s = normalizeSelection(sel)
    if (id && s) out[id] = s
  }
  return out
}

const EMPTY = () => ({ provider: '', model: '', reasoningEffort: '' })

export function normalizeChatModels(raw) {
  const r = isObj(raw) ? raw : {}
  const normalizeBots = (raw): Record<string, ReturnType<typeof normalizeSelection>> =>
    Object.fromEntries(
      Object.entries(isObj(raw) ? raw : {})
        .map(([id, value]) => [id, normalizeSelection(value)] as const)
        .filter(([, selection]) => selection),
    )
  const entries = Object.entries(normalizeBots(r.bots))
  return {
    privateDefault: normalizeSelection(r.privateDefault) || EMPTY(),
    groupDefault: normalizeSelection(r.groupDefault) || EMPTY(),
    bots: Object.fromEntries(entries.filter(([id]) => id.startsWith('['))),
    pendingBots: {
      ...Object.fromEntries(entries.filter(([id]) => !id.startsWith('['))),
      ...normalizeBots(r.pendingBots),
    },
    privates: normalizeMap(r.privates),
    groups: normalizeMap(r.groups),
  }
}

export function resolveChatModel(cfg, chat, available = null) {
  if (!chat) return null
  const c = normalizeChatModels(cfg?.chatModels)
  const ok = (s) =>
    Boolean(s) &&
    (!Array.isArray(available) ||
      available.some((m) => m.provider === s.provider && m.model === s.model))
  let order = []
  if (chat.kind === 'private')
    order = [
      ['private', c.privates[String(chat.userId ?? '')]],
      ['privateDefault', normalizeSelection(c.privateDefault)],
    ]
  else if (chat.kind === 'group')
    order = [
      ['group', c.groups[String(chat.groupId ?? '')]],
      ['groupDefault', normalizeSelection(c.groupDefault)],
    ]
  const account = botAccountKey({ platform: chat.platform, id: chat.botId, selfId: chat.selfId })
  if (account) order.push(['bot', c.bots[account]])
  for (const [source, sel] of order) if (ok(sel)) return { ...sel, source }
  return null
}
