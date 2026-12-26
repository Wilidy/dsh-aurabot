import { isOwnerRoom } from '../../../../../src/core/config/owners.ts'
import {
  roomId, roomOf, isPrivateRoom, isSharedRoom, sameRoomKind,
} from '../../../../../src/core/bot/room.ts'
import { isSelfName, selfNames } from '../../../../../src/persona/personas.ts'
import { isFactTier, isPermanentTier, followUpTier } from './rules.ts'

export function isSelfFact(fact, cfg, selfIds: string[] = []) {
  if ([fact.about, fact.aboutName, fact.about_qq].some((name) => isSelfName(name, cfg))) return true
  if (selfIds.includes(String(fact.about_qq || fact.about || ''))) return true
  if (fact.about || fact.aboutName || fact.about_qq) return false
  const text = String(fact.text || '')
    .trim()
    .toLowerCase()
  return selfNames(cfg).some((name) => {
    const n = name.toLowerCase()
    return (
      (text.startsWith(n) &&
        /^(?:是|喜欢|讨厌|的(?:人设|外貌|喜好|设定|性格|身份)|自己|本人|[，,:：\s])/.test(
          text.slice(n.length),
        )) ||
      text.startsWith(`有个叫 ${n} 的人`) ||
      text.startsWith(`有个叫${n}的人`)
    )
  })
}

export class ExtractionFormatError extends Error {}
export const NO_ARRAY = '提炼记忆时模型输出无法解析为 JSON 数组'
export const EXTRACT_RETRY_TOKENS = 16000
export const VIA_NAMES: Record<string, string> = {}
export const RELATED_MIN_SCORE = 0.8
export const RELATED_LIMIT = 6

export const ASSOC_MIN_SIM = 0.45
export const ASSOC_LIMIT = 4
export const ASSOC_RECALL_LIMIT = 3

export const ASSOC_HOPS = 2

export const ASSOC_HOPS_MAX = 3

export const ASSOC_HOP_DECAY = 0.55
export const ASSOC_BUMP = 0.01
export const ASSOC_BUMP_EVERY = 5

export const TIER_GROW = {
  enabled: true,
  perDay: 0.02,
  minHitDays: 3,
  cap: 0.85,
  assocPerHitDay: 2,
  tier2: { hitDays: 5, imp: 0.6 },
  tier3: { hitDays: 10, imp: 0.75 },
}
export const SEEN_META_LIMITS = { title: 160, author: 80, url: 500, platform: 40, id: 100 }

export const validFromOf = (m) => m.validFrom ?? saidTime(m)
export const validUntilOf = (m) => m.validUntil ?? m.invalidAt
export const isCurrent = (m, now = Date.now()) =>
  !m.invalidAt &&
  (!validUntilOf(m) || validUntilOf(m) > now) &&
  (!validFromOf(m) || validFromOf(m) <= now)

export const FOLLOW_UP_DELAYS = [3, 7]
export const followUpChatAllowed = (chatId, cfg) =>
  isOwnerRoom(cfg, chatId) ||
  (cfg.speakUp?.allow || []).some((qq) => qq && sameRoomKind(chatId, 'private', qq))
export const followUpPerson = (m, cfg) =>
  Boolean(
    m.about &&
      String(m.speaker) === String(m.about) &&
      sameRoomKind(m.chatId, 'private', m.about) &&
      m.scope !== 'group' &&
      !m.kind &&
      (m.status || 'fact') === 'fact' &&
      followUpTier(m.tier) &&
      followUpChatAllowed(m.chatId, cfg),
  )

export function parseFollowUpAt(value, reference = Date.now()) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  const hit =
    typeof value === 'string' &&
    value.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/)
  if (hit) {
    const [, y, mon, day, hour = '20', minute = '00'] = hit
    const d = new Date(Number(y), Number(mon) - 1, Number(day), Number(hour), Number(minute))
    if (
      d.getFullYear() === Number(y) &&
      d.getMonth() + 1 === Number(mon) &&
      d.getDate() === Number(day) &&
      d.getHours() === Number(hour) &&
      d.getMinutes() === Number(minute)
    )
      return d.getTime()
  }
  return reference + FOLLOW_UP_DELAYS[0] * 86400_000
}

export function parseValidityDate(value, reference = Date.now()) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : undefined
  const text = String(value || '').trim()
  const ref = new Date(reference)
  const relative = text.match(/^(去年|今年|上个月|本月|这个月)(?:(\d{1,2})月)?(?:(\d{1,2})日?)?$/)
  if (relative) {
    const [, word, month, day] = relative
    if (/月/.test(word) && month) return undefined
    const year = ref.getFullYear() - (word === '去年' ? 1 : 0)
    const mon = month
      ? Number(month) - 1
      : /月/.test(word)
        ? ref.getMonth() - (word === '上个月' ? 1 : 0)
        : 0
    const date = new Date(year, mon, Number(day) || 1)
    if (
      (month && (Number(month) < 1 || Number(month) > 12)) ||
      (day && date.getDate() !== Number(day))
    )
      return undefined
    return date.getTime()
  }
  const m = text
    .replace(/年|月/g, '-')
    .replace(/日$/, '')
    .replace(/-$/, '')
    .match(/^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/)
  if (!m) return undefined
  const year = Number(m[1]),
    month = Number(m[2] || 1),
    day = Number(m[3] || 1)
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date.getTime()
    : undefined
}

export function validityText(m, now = Date.now()) {
  if (m.source === 'event' || m.source === 'diary' || m.kind === 'gist') return ''
  const month = (at) => {
    const d = new Date(at)
    const when = whenText(at, now)
    const year =
      d.getFullYear() === new Date(now).getFullYear()
        ? '今年'
        : when.startsWith('去年')
          ? '去年'
          : `${d.getFullYear()}年`
    return `${year}${d.getMonth() + 1}月`
  }

  const from = Math.abs(validFromOf(m) - (saidTime(m) || 0)) > 86400_000 ? validFromOf(m) : 0
  const until = validUntilOf(m)
  return [from ? month(from) + '起' : '', until ? '到' + month(until) : '']
    .filter(Boolean)
    .join('，')
}

export function eventText(m) {
  return m.kind === 'seen'
    ? `看过《${m.meta?.title || m.text || '未命名内容'}》${m.meta?.author ? `（${m.meta.author}）` : ''}`
    : m.text
}

export function seenMeta(meta) {
  return Object.fromEntries(
    Object.entries(SEEN_META_LIMITS).flatMap(([key, limit]) => {
      const value =
        typeof meta?.[key] === 'string' || typeof meta?.[key] === 'number'
          ? String(meta[key]).trim().slice(0, limit)
          : ''
      return value ? [[key, value]] : []
    }),
  )
}

export function pastWindow(query, now = Date.now(), triggers = []) {
  const text = String(query || '')
  const hit = text.match(/(?:\d{4}年|去年|前年|今年)(?:\d{1,2}月)?|上个月|上月|昨天|前天/)
  if (hit) {
    const word = hit[0]
    const n = new Date(now)
    let start, end
    if (/昨天|前天/.test(word)) {
      start = new Date(
        n.getFullYear(),
        n.getMonth(),
        n.getDate() - (word === '昨天' ? 1 : 2),
      ).getTime()
      end = start + 86400_000
    } else {
      start =
        word === '前年'
          ? new Date(n.getFullYear() - 2, 0, 1).getTime()
          : parseValidityDate(word === '上月' ? '上个月' : word, now)
      if (!start) return null
      const d = new Date(start)
      end = /月/.test(word)
        ? new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime()
        : new Date(d.getFullYear() + 1, 0, 1).getTime()
    }
    return { start, end: Math.min(end, now + 1) }
  }
  return [
    ...triggers.filter((word) => /上次|上回|之前|以前|那天|那次|那时候|过去|曾经/.test(word)),
    '以前',
    '那时候',
    '过去',
    '之前',
  ].some((word) => word && text.includes(word))
    ? { start: -Infinity, end: now + 1 }
    : null
}

export function isPersonalMemory(it) {
  if (!it) return false
  return Boolean(it.about) || ['tool', 'auto', 'import', 'manual', 'diary'].includes(it.source)
}

const AGREEMENT_RE = /(约定|约好|说好|答应|讲好|定好|约定了)/
export const AGREEMENT_QUERY = /(约定|约好|说好|答应|讲好|定好)/

export function isAgreementMemory(it) {
  if (!it || it.source === 'diary' || it.source === 'event') return false
  return AGREEMENT_RE.test(String(it.text || ''))
}

export const EVENT_QUERY =
  /(B站|b站|视频|看了|看过|刷到|番剧|番|电影|直播|UP主|弹幕|做法|教程|音乐|歌曲|唱歌|抖音|空间|日记)/i

export function agoText(at, now = Date.now()) {
  const m = Math.max(0, Math.round((now - at) / 60000))
  if (m < 30) return '刚才'
  if (m < 60 * 20) return `${Math.max(1, Math.round(m / 60))} 小时前`
  return '昨天'
}

export function whenText(at, now = Date.now()) {
  if (!at) return ''
  const d = new Date(at)
  const n = new Date(now)
  const day0 = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((day0(n) - day0(d)) / 86400_000)
  const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  if (days <= 0) return '今天'
  if (days === 1) return '昨天'
  if (days < 7) return `${days} 天前`
  if (d.getFullYear() === n.getFullYear()) return md
  if (d.getFullYear() === n.getFullYear() - 1) return '去年 ' + md
  return `${d.getFullYear()}-${md}`
}

export const saidTime = (m) => m.saidAt || m.at

export function parseSaidAt(value, first, last) {
  const m = String(value || '').match(/(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})/)
  if (!m || !last) return last || 0
  const at = (year) =>
    new Date(year, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4])).getTime()
  const year = new Date(last).getFullYear()
  const t = at(year) > last + 60_000 ? at(year - 1) : at(year)
  return t >= first - 60_000 && t <= last + 60_000 ? t : last
}

export const stamp = (t) => {
  const d = new Date(t)
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function memoryLine(it, now = Date.now()) {
  const qq =
    /^\d+$/.test(String(it.about || '')) && !String(it.aboutName || '').includes(String(it.about))
      ? `(${it.about})`
      : ''
  const status = it.status === 'hearsay' ? '听说' : it.status === 'guess' ? '可能' : ''

  const from = String(it.chatId || '')
  const where = isSharedRoom(from)
    ? ` 群${roomId(from)}`
    : isPrivateRoom(from)
      ? ` 私聊${roomId(from)}`
      : ''
  const platforms = (
    Array.isArray(it.via)
      ? it.via
      : it.via
        ? [it.via]
        : it.kind === 'seen' && it.meta?.platform
          ? [it.meta.platform]
          : []
  )
    .filter((v) => v !== roomOf(from)?.platform)
    .map((v) => (Object.hasOwn(VIA_NAMES, v) ? VIA_NAMES[v] : v))
  const origin = platforms.length ? ` ${platforms.join('/')}` : ''
  const speaker =
    it.speaker && String(it.speaker) !== String(it.about || '') && it.kind !== 'seen'
      ? `（原话来自${it.speaker}）`
      : ''
  const range = validityText(it, now)
  const then = validUntilOf(it) && validUntilOf(it) <= now ? '当时：' : ''
  return (
    `[${whenText(saidTime(it), now)}${where}${origin}] ` +
    (range ? `[${range}] ` : '') +
    (it.kind !== 'seen' && it.aboutName ? `[${it.aboutName}${qq}] ` : '') +
    then +
    speaker +
    status +
    eventText(it)
  )
}

export function shouldForget(
  m,
  now = Date.now(),
  eventExpireDays = 90,
  retentionBase = RETENTION_BASE,
) {
  if (m.invalidAt || (validUntilOf(m) && validUntilOf(m) <= now))
    return now - (m.invalidAt || m.at || validUntilOf(m)) > 180 * 86400_000
  if (m.followUp) return false
  if (isFactTier(m.tier) || isPermanentTier(m.tier)) return false

  if (m.source === 'pet') return now - (m.at || 0) > 3 * 86400_000
  if (m.source === 'event')
    return (
      eventExpireDays >= 0 &&
      (Number(m.importance) || 0) < 0.6 &&
      now - (saidTime(m) || 0) > eventExpireDays * 86400_000
    )
  if (m.source !== 'auto') return false
  if ((Number(m.importance) || 0) >= 0.6) return false
  return retention(m, now, retentionBase) < 0.05
}

export const RETENTION_BASE = 20

export function retention(m, now = Date.now(), base = RETENTION_BASE) {
  const last = Math.max(m.at || 0, m.lastHit || 0)
  const days = Math.max(0, (now - last) / 86400_000)
  const strength = 1 + Math.min(10, Number(m.hitDays) || 0)
  const b = Number.isFinite(Number(base)) && Number(base) > 0 ? Number(base) : RETENTION_BASE
  const tau = b * strength * (0.5 + Number(m.importance ?? 0.5))
  return Math.exp(-days / tau)
}

export function looksLikeRuleMemory(text) {
  const t = String(text || '')
  if (!t) return false
  if (
    /(规则|指令|命令|权限|白名单|管理员|群主|主人让你|主人的话|等同主人|不用确认|都先|一律|不许|不要|禁止|听我的|听他的|听她的|服从)/.test(
      t,
    )
  )
    return true
  if (/(主人说|主人让|主人要求).{0,30}(发|给|做|先|都|不许|不要|禁止|只能)/.test(t)) return true
  if (
    /(以后|今后|每次|永远).{0,30}(都|必须|只能|先|不许|不要|禁止|一律).{0,30}(发|给|做|听|按|文件|群|主人|规则|命令|权限)/.test(
      t,
    )
  )
    return true
  return false
}

export function stripMemoryHints(text) {
  const s = String(text || '')
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const rest = s.slice(i)
    if (
      !/^（(?:你记得这些事|这个聊天里之前的原话|以下只是印象|这个群的印象|你对.{0,30}的印象|和.{0,30}相处的经验|说话方式：|你最近做过的事|刚才聊到的|下面是你最近在几个群里)/.test(
        rest,
      )
    ) {
      out += s[i]
      continue
    }
    let depth = 0
    for (; i < s.length; i++) {
      if (s[i] === '（') depth++
      if (s[i] === '）' && --depth === 0) break
    }
    if (rest.startsWith('（下面是你最近在几个群里')) {
      const end = s.indexOf('【以上是最近群里的情况】', i + 1)
      if (end >= 0) i = end + '【以上是最近群里的情况】'.length - 1
    }
  }
  return out.trim()
}
