import { isHomeAccount } from '../console-view.ts'
import { API } from '../api/api.ts'
import {
  accountName,
  accountNumber,
  isAccountEnabled,
  platformLabel,
  STATUS_DOT,
  STATUS_TEXT,
} from './bot-account.ts'

export const MOOD_BOT_STORAGE_KEY = 'aurabot.mood.selectedBot'

export interface BotMoodSummary {
  affect?: { energy: number; activation: number; pressure: number; satisfaction: number; nuance?: string }
  value: number
  label: string
  reason: string
  emotions: Record<string, number>
  emotionsItems: any[]
  emotionTop: any
  emotionsAt: number
}

export interface BotMoodPeer {
  key: string
  displayName: string
  displayId: string
}

export interface BotMoodRow {
  key: string
  platform: string
  botId: string
  instanceId: string
  selfId: string
  appId: string
  displayName: string
  displayId: string
  avatar: string
  platformText: string
  status: string
  stage: string
  statusText: string
  statusDot: string
  isOnline: boolean
  isDisabled: boolean
  personaId: string
  personaName: string
  sharedPersonaPeers: BotMoodPeer[]
  mood: BotMoodSummary
  connection: any
}

export interface BotOwnerOption {
  key: string
  userId: string
  role: 4 | 5
  note: string
  label: string
  target: {
    platform: string
    botId: string
    type: 'private'
    id: string
    selfId: string
  }
}

export function botMoodKey(platform: string, botId: string): string {
  return JSON.stringify([String(platform || '').trim(), String(botId || '').trim()])
}

export function readStoredMoodBotKey(): string {
  try {
    return localStorage.getItem(MOOD_BOT_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

export function writeStoredMoodBotKey(key: string): void {
  try {
    if (key) localStorage.setItem(MOOD_BOT_STORAGE_KEY, key)
    else localStorage.removeItem(MOOD_BOT_STORAGE_KEY)
  } catch {}
}

function normalizeMoodSummary(source: any): BotMoodSummary {
  const raw = source?.affect || source
  const value = Math.max(
    0,
    Math.min(100, Number.isFinite(Number(raw?.value)) ? Math.round(Number(raw.value)) : 60),
  )
  return {
    value,
    label: String(raw?.label || '平平常常'),
    reason: String(source?.reason || ''),
    affect: source?.affect,
    emotions: raw?.emotions && typeof raw.emotions === 'object' ? raw.emotions : {},
    emotionsItems: Array.isArray(raw?.emotionsItems) ? raw.emotionsItems : [],
    emotionTop: raw?.emotionTop || null,
    emotionsAt: Number(raw?.emotionsAt ?? raw?.at) || 0,
  }
}

export function buildBotMoodRows(st: any, draft?: any, fetchedBots?: any[] | null): BotMoodRow[] {
  const cfg = st?.config || {}
  const personas: Array<{ id: string; name?: string }> = Array.isArray(st?.personas)
    ? st.personas
    : []
  const connections: any[] = (Array.isArray(st?.connections) ? st.connections : []).filter(row => row && !isHomeAccount(row))
  const moodMap = new Map<string, any>()
  for (const item of Array.isArray(st?.moodBots) ? st.moodBots : []) {
    if (!item?.platform || !item?.botId || isHomeAccount(item)) continue
    moodMap.set(botMoodKey(item.platform, item.botId), item)
  }
  for (const item of Array.isArray(fetchedBots) ? fetchedBots : []) {
    if (!item?.platform || !item?.botId || isHomeAccount(item)) continue
    moodMap.set(botMoodKey(item.platform, item.botId), item)
  }

  const ordered = new Map<string, { platform: string; botId: string; conn?: any; moodRaw?: any }>()

  for (const conn of connections) {
    const platform = String(conn.platform || '').trim()
    const botId = String(conn.id || conn.instanceId || '').trim()
    if (!platform || !botId) continue
    const key = botMoodKey(platform, botId)
    ordered.set(key, { platform, botId, conn, moodRaw: moodMap.get(key) })
  }
  for (const [key, item] of moodMap.entries()) {
    if (ordered.has(key)) continue
    ordered.set(key, { platform: item.platform, botId: item.botId, moodRaw: item })
  }
  const connList = connections
  const rows: BotMoodRow[] = [...ordered.values()].map(({ platform, botId, conn, moodRaw }) => {
    const key = botMoodKey(platform, botId)
    const pseudoRow = conn || {
      platform,
      id: botId,
      instanceId: moodRaw?.instanceId || '',
      selfId: moodRaw?.selfId || '',
      appId: moodRaw?.appId || '',
      nickname: moodRaw?.nickname || '',
      avatar: moodRaw?.avatar || '',
      status: moodRaw?.status || 'offline',
      stage: moodRaw?.stage || 'offline',
      enabled: moodRaw?.enabled !== false,
      adapterEnabled: moodRaw?.adapterEnabled !== false,
    }
    const displayName = accountName(pseudoRow, connList.length ? connList : [pseudoRow], draft || cfg)
    const displayId = String(accountNumber(pseudoRow) || (botId.startsWith('adapter-') ? '' : botId))
    const isDisabled = !isAccountEnabled(pseudoRow)
    const status = String(pseudoRow.status || (isDisabled ? 'disabled' : 'offline'))
    const stage = String(
      pseudoRow.stage || (status === 'online' ? 'connected' : isDisabled ? 'disabled' : 'offline'),
    )
    const isOnline = !isDisabled && status === 'online' && stage === 'connected'
    const statusText = isDisabled
      ? '已停用'
      : isOnline
        ? '在线'
        : STATUS_TEXT[status] || pseudoRow.reason || '离线'
    const statusDot = isDisabled ? '' : STATUS_DOT[status] || ''
    const binding = cfg.adapterChat?.[pseudoRow.instanceId || botId]?.personaId
    const personaId = binding || moodRaw?.personaId || cfg.persona?.current || ''
    const personaName =
      (personaId === moodRaw?.personaId && moodRaw?.personaName) ||
      personas.find((item) => item.id === personaId)?.name ||
      personaId ||
      '默认人格'
    return {
      key,
      platform,
      botId,
      instanceId: String(pseudoRow.instanceId || ''),
      selfId: String(pseudoRow.selfId || ''),
      appId: String(pseudoRow.appId || ''),
      displayName,
      displayId,
      avatar: String(pseudoRow.avatar || (platform === 'sandbox' && personaId
        ? API + '/persona/look/image?id=' + encodeURIComponent(personaId) + '&avatar=1'
        : '')),
      platformText: platformLabel(platform),
      status,
      stage,
      statusText,
      statusDot,
      isOnline,
      isDisabled,
      personaId,
      personaName,
      sharedPersonaPeers: [],
      mood: normalizeMoodSummary(moodRaw),
      connection: conn || null,
    }
  })

  for (const row of rows) {
    if (!row.personaId) continue
    row.sharedPersonaPeers = rows
      .filter((other) => other.key !== row.key && other.personaId === row.personaId)
      .map((other) => ({
        key: other.key,
        displayName: other.displayName,
        displayId: other.displayId,
      }))
  }

  return rows
}

export function onlineOwnersForBot(cfg: any, row: BotMoodRow): BotOwnerOption[] {
  if (!row.isOnline || !row.selfId || !row.platform || !row.botId) return []
  const matched: Array<{ userId: string; role: 4 | 5; note: string; order: number }> = []
  const seen = new Set<string>()
  const owners = Array.isArray(cfg?.owners) ? cfg.owners : []
  owners.forEach((owner: any, order: number) => {
    if (!owner || owner.platform !== row.platform) return
    if (owner.botId && owner.botId !== row.botId) return
    const userId = String(owner.userId || '').trim()
    if (!userId || seen.has(userId)) return
    seen.add(userId)
    matched.push({
      userId,
      role: owner.role === 4 ? 4 : 5,
      note: String(owner.note || '').trim(),
      order,
    })
  })
  matched.sort((a, b) => b.role - a.role || a.order - b.order)
  return matched.map((owner) => {
    const roleTag = owner.role === 5 ? '主人' : '管理员'
    const noteText = owner.note ? `${owner.note}（${owner.userId}）` : owner.userId
    return {
      key: `${row.platform}/${row.botId}/${owner.userId}`,
      userId: owner.userId,
      role: owner.role,
      note: owner.note,
      label: `${noteText} · ${roleTag}`,
      target: {
        platform: row.platform,
        botId: row.botId,
        type: 'private',
        id: owner.userId,
        selfId: row.selfId,
      },
    }
  })
}
