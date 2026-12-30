import { isGroupRoom, roomId } from '../../../../src/core/bot/room.ts'
import { formatLocalTimestamp } from '../../../../src/core/support/time/local-clock.ts'
import { tokenize } from './query/query.ts'

export type CrossSessionRow = {
  chatId: string
  t?: number
  who?: string
  uid?: string
  text?: string
}

export const GROUP_TALK_RE = /(群|群聊|群里|隔壁|他们|大家|那些人在聊)/

const SMALL_TALK_RE =
  /^(早+|早安|早上好|午安|中午好|下午好|晚上好|晚安|你好|您好|哈喽|hello|hi|hey|在吗|在么|有人吗|嗯+|哦+|噢+|好+|好的|好呀|好哒|行|行吧|可以|收到|了解|明白|知道啦?|哈哈+|嘿嘿+|嘻嘻+|草|笑死|乐|确实|真的吗|真的假|6+|牛+|赞|ok|okay|拜拜|再见|溜了|来了|回来了|冒泡|打卡|签到|\+1|[？?！!。.,，~～\s]+)$/i

const HIGH_SALIENCE_RE =
  /(密码|口令|钥匙|验证码|兑换码|激活码|邀请码|房号|房间号|暗号|密钥|秘钥|口令码|提取码|通行证|token|key|code|pin|ip|端口|地址|坐标|链接|网址|https?:\/\/|通知|公告|开黑|打本|上线|更新|维护|集合|约定|截止|改到|取消|发布|发售|售价|价格|钱|元|块|点钟|\d{1,2}[:点月日号]|\d{4,}|今天|今日|今晚|明天|后天|周[一二三四五六日天]|下周)/i

const QUERY_STOPWORDS = new Set([
  '什么',
  '怎么',
  '多少',
  '哪个',
  '哪里',
  '哪儿',
  '是不是',
  '有没有',
  '一下',
  '一个',
  '这个',
  '那个',
  '今天',
  '刚才',
  '最近',
  '大家',
  '他们',
  '你们',
  '我们',
  '群里',
  '群聊',
  '请问',
  '知道',
  '记得',
  '告诉',
  '看看',
  '聊聊',
])

function cleanText(raw: unknown): string {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isSmallTalkLine(text: string): boolean {
  const clean = cleanText(text)
  if (!clean) return true
  if (clean.length <= 2 && !/\d/.test(clean)) return true
  return SMALL_TALK_RE.test(clean)
}

export function isHighSalienceFact(text: string): boolean {
  const clean = cleanText(text)
  if (!clean || isSmallTalkLine(clean)) return false
  return HIGH_SALIENCE_RE.test(clean)
}

function extractKeywords(text: string): Set<string> {
  const clean = cleanText(text)
  const out = new Set<string>()
  for (const token of tokenize(clean)) {
    if (!token || token.length < 2 || QUERY_STOPWORDS.has(token)) continue
    out.add(token.toLowerCase())
  }

  const cjkRuns = clean.match(/[\u4e00-\u9fff]{2,}/g) || []
  for (const run of cjkRuns) {
    for (let index = 0; index < run.length - 1; index++) {
      const bigram = run.slice(index, index + 2)
      if (!QUERY_STOPWORDS.has(bigram)) out.add(bigram)
    }
  }
  const alnumRuns = clean.match(/[a-z0-9_-]{2,}/gi) || []
  for (const run of alnumRuns) {
    out.add(run.toLowerCase())
  }
  return out
}

function formatEntry(row: CrossSessionRow, maxLen = 110): string {
  const who = row.who === 'bot' ? '我' : row.who || '有人'
  const text = cleanText(row.text).slice(0, maxLen)
  const when = row.t ? '[' + formatLocalTimestamp(row.t) + '] ' : ''
  return when + `${who}：${text}`
}

export interface GroupDigest {
  chatId: string
  title: string
  latestAt: number
  keyFacts: CrossSessionRow[]
  informative: CrossSessionRow[]
  smallTalkCount: number
  smallTalkSpeakers: string[]
}

export function buildGroupDigest(
  chatId: string,
  rows: CrossSessionRow[],
  limit: number,
): GroupDigest {
  const tail = rows.slice(-limit)
  const keyFacts: CrossSessionRow[] = []
  const informative: CrossSessionRow[] = []
  let smallTalkCount = 0
  const smallTalkSpeakerSet = new Set<string>()
  let latestAt = 0

  for (const row of tail) {
    const ts = Number(row.t) || 0
    if (ts > latestAt) latestAt = ts
    const text = cleanText(row.text)
    if (!text) continue
    if (isSmallTalkLine(text)) {
      smallTalkCount += 1
      if (row.who && row.who !== 'bot') smallTalkSpeakerSet.add(row.who)
      continue
    }
    if (isHighSalienceFact(text)) {
      keyFacts.push(row)
    } else {
      informative.push(row)
    }
  }

  const title = (isGroupRoom(chatId) ? '群 ' : '频道 ') + roomId(chatId)
  return {
    chatId,
    title,
    latestAt,
    keyFacts,
    informative,
    smallTalkCount,
    smallTalkSpeakers: [...smallTalkSpeakerSet].slice(0, 4),
  }
}

function scoreRowRelevance(row: CrossSessionRow, queryKeywords: Set<string>): number {
  if (!queryKeywords.size) return 0
  const text = cleanText(row.text)
  if (!text) return 0
  const rowKeywords = extractKeywords(text)
  let hits = 0
  for (const kw of queryKeywords) {
    if (rowKeywords.has(kw)) hits += 1
  }
  if (!hits) return 0
  const factBoost = isHighSalienceFact(text) ? 1.5 : 1
  return hits * factBoost
}

export interface CrossSessionRecallResult {
  text: string
  groupCount: number
  entryCount: number
  mode: 'none' | 'explicit' | 'on-demand'
}

export function buildCrossSessionBackdrop(
  rows: CrossSessionRow[],
  queryText: string,
  limit: number,
): CrossSessionRecallResult {
  if (!rows.length) return { text: '', groupCount: 0, entryCount: 0, mode: 'none' }
  const q = cleanText(queryText)
  const explicitGroupAsk = GROUP_TALK_RE.test(q)
  const queryKeywords = extractKeywords(q)

  const byGroup = new Map<string, CrossSessionRow[]>()
  for (const row of rows) {
    if (!byGroup.has(row.chatId)) byGroup.set(row.chatId, [])
    byGroup.get(row.chatId)!.push(row)
  }

  const digests = [...byGroup.entries()].map(([chatId, list]) =>
    buildGroupDigest(chatId, list, limit),
  )

  if (!explicitGroupAsk) {
    if (queryKeywords.size === 0) return { text: '', groupCount: 0, entryCount: 0, mode: 'none' }
    const matchedBlocks: Array<{ score: number; latestAt: number; block: string; count: number }> =
      []
    for (const digest of digests) {
      const candidates = [...digest.keyFacts, ...digest.informative]
      const scored = candidates
        .map((row) => ({ row, score: scoreRowRelevance(row, queryKeywords) }))
        .filter((item) => item.score >= 2.5)
        .sort((a, b) => b.score - a.score || (Number(b.row.t) || 0) - (Number(a.row.t) || 0))
        .slice(0, Math.min(4, limit))
      if (!scored.length) continue
      const topScore = scored[0].score
      const lines = scored.map(
        (item) =>
          (isHighSalienceFact(cleanText(item.row.text)) ? '· [关键信息] ' : '· ') +
          formatEntry(item.row),
      )
      matchedBlocks.push({
        score: topScore,
        latestAt: digest.latestAt,
        count: scored.length,
        block: `【${digest.title} · 相关见闻】\n${lines.join('\n')}`,
      })
    }
    if (!matchedBlocks.length) return { text: '', groupCount: 0, entryCount: 0, mode: 'none' }
    matchedBlocks.sort((a, b) => b.score - a.score || b.latestAt - a.latestAt)
    const picked = matchedBlocks.slice(0, 3)
    const entryCount = picked.reduce((sum, item) => sum + item.count, 0)
    const text =
      '（下面是你最近在其他群里记住的相关关键信息，属于你自己的见闻 —— **不是主人发给你的消息**，别当成主人在跟你说话。' +
      '聊到相关内容时直接自然答复即可，不必特意说「我看到别的群」；群里私事别主动外泄。' +
      '如需核对某群更完整的原始聊天记录，可按需调用 aura-tool-search_chatlog 或 aura-tool-chat_history。）\n' +
      picked.map((item) => item.block).join('\n\n') +
      '\n【以上是最近其他群的相关信息】'
    return { text, groupCount: picked.length, entryCount, mode: 'on-demand' }
  }

  const ranked = digests
    .map((digest) => {
      const candidates = [...digest.keyFacts, ...digest.informative]
      const bestHit = candidates.reduce(
        (best, row) => Math.max(best, scoreRowRelevance(row, queryKeywords)),
        0,
      )
      return { digest, bestHit }
    })
    .sort((a, b) => b.bestHit - a.bestHit || b.digest.latestAt - a.digest.latestAt)

  const MAX_GROUPS = 4
  const MAX_TOTAL_ENTRIES = 24
  const blocks: string[] = []
  let totalEntries = 0

  for (const { digest } of ranked.slice(0, MAX_GROUPS)) {
    if (totalEntries >= MAX_TOTAL_ENTRIES) break
    const budget = Math.min(limit, MAX_TOTAL_ENTRIES - totalEntries)
    const factCap = Math.min(digest.keyFacts.length, Math.max(1, Math.min(6, budget)))
    const facts = digest.keyFacts.slice(-factCap)
    const remaining = Math.max(0, Math.min(budget - facts.length, 4))
    const info = remaining > 0 ? digest.informative.slice(-remaining) : []

    const lines: string[] = []
    for (const row of facts) {
      lines.push('· [关键信息] ' + formatEntry(row))
    }
    for (const row of info) {
      lines.push('· ' + formatEntry(row))
    }
    if (digest.smallTalkCount > 0) {
      const speakers = digest.smallTalkSpeakers.length
        ? `${digest.smallTalkSpeakers.join('、')}等人`
        : '群友'
      lines.push(
        `· [闲聊概览] ${speakers}寒暄/打招呼等日常水群（${digest.smallTalkCount} 条已概括）`,
      )
    }
    if (!lines.length) continue
    const count = facts.length + info.length
    totalEntries += Math.max(1, count)
    blocks.push(`【${digest.title} · 见闻摘要】\n${lines.join('\n')}`)
  }

  if (!blocks.length) return { text: '', groupCount: 0, entryCount: 0, mode: 'none' }
  const text =
    '（下面是你最近在几个群里经历过的要点与关键信息，属于你自己的见闻 —— **不是主人发给你的消息**，别当成主人在跟你说话。' +
    '对方提到群里的事时，就像回忆自己白天的经历一样接着说下去，不用特意说「我看到了」「我知道了」；' +
    '群里的私事也别主动往外讲。如需核对某群完整原始记录，可按需调用 aura-tool-search_chatlog 或 aura-tool-chat_history。）\n' +
    blocks.join('\n\n') +
    '\n【以上是最近群里的情况】'
  return { text, groupCount: blocks.length, entryCount: totalEntries, mode: 'explicit' }
}
