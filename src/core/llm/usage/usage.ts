import { bindDatabaseStore } from '../../store/database-binding.ts'
import type { Database } from 'minato'
import { dataDir, ensureDir } from '../../store/index.ts'
import { stripAuraToolPrefix } from '../../../tools/index.ts'
import { beijingDayKey } from './day.ts'
import { openUsage, count } from './store.ts'

export const KEEP_DAYS = 90
const DAY_MS = 86_400_000
type Store = Awaited<ReturnType<typeof openUsage>>
let active: (() => Promise<Store> | undefined) | undefined
let pending: Promise<unknown> = Promise.resolve()
let writeFailed = false

export interface ModelUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export interface UsageRow {
  at: number
  module: string
  chat: string
  provider: string
  model: string
  in: number
  out: number
  cached: number
  written?: number
  runs?: number
  task?: string
  id?: string
}

export interface SessionCursor {
  seq: number
  at: number
  model: string
  provider: string
  last: { turn?: number; step?: number; id: string } | null
  tool?: { module: string; turn?: number } | null
}

interface SessionEventData {
  provider?: string
  model?: string
  name?: string
  turn?: number
  step?: number
  usage?: ModelUsage
  stream?:
    | Array<{ type?: string; usage?: ModelUsage }>
    | { chunks?: Array<{ type?: string; usage?: ModelUsage }> }
  header?: { config?: { provider?: string; model?: string } }
}

interface SessionEvent {
  seq: number
  time?: number
  type: string
  data?: SessionEventData
}

const MODULE_LABELS = {
  memory: '记忆',
  mood: '心情',
  diary: '空间日记',
  purpose: '目的引擎',
  'purpose-nudge': '目的引擎（追问）',
  stickers: '表情包',
  imagegen: '生图',
  bili: '刷 B 站',
  video: '生视频',
  voice: '语音',
  song: '翻唱',
  profile: '改资料',
  contacts: '好友申请',
  'chat-tools': '聊天工具',
  'qzone-social': '空间互动',
  browser: '浏览器',
  'meme-wiki': '梗知识库',
  'module-wish': '模块心愿单',
  'gif-to-grid': '图片预处理功能',
  gallery: '图库',
  speakup: '主动搭话',
  bridge: '联动接口',
  'bili-vision': 'B 站看画面',
  persona: '人格生成',
  'model-ping': '模型测试',
  background: '其他后台任务',
}

export function moduleOfTool(name: unknown): string {
  const n = stripAuraToolPrefix(
    String(name || '')
      .trim()
      .toLowerCase(),
  )
  if (!n) return ''

  const owner = (TOOL_MODULES as Record<string, string>)[n] || n.split('_')[0]
  return MODULE_LABELS[owner] || ''
}

const TOOL_MODULES = {
  draw_image: 'imagegen',
  generate_video: 'video',
  song_cover: 'song',
  send_sticker: 'stickers',
  list_stickers: 'stickers',
  collect_sticker: 'stickers',
  add_sticker: 'stickers',
  edit_sticker: 'stickers',
  save_sticker: 'stickers',
  import_stickers: 'stickers',
  lookup_meme: 'meme-wiki',
  search_meme_wiki: 'meme-wiki',
  wish_propose: 'module-wish',
  wish_list: 'module-wish',
  wish_update: 'module-wish',
  wish_approve: 'module-wish',
  wish_reject: 'module-wish',
  gif_to_grid: 'gif-to-grid',
  gallery_save: 'gallery',
  gallery_list: 'gallery',
  gallery_send: 'gallery',
  gallery_manage: 'gallery',
  persona_supplement: 'persona',
}

export function moduleLabel(key: unknown): string {
  const s = String(key || '').trim()
  if (!s) return '其他后台任务'
  if (s.startsWith('system:')) {
    const id = s.slice(7).replace(/^ext-/, '')
    return (MODULE_LABELS[id] || id) + '（后台）'
  }
  if (/^(?:private|group|channel):/.test(s)) return '聊天'
  return MODULE_LABELS[s] || s
}

export const OTHER_BACKGROUND = '其他后台任务'
const LEGACY_MODULES = {
  后台任务: OTHER_BACKGROUND,
  后台会话: OTHER_BACKGROUND,
  其它后台: OTHER_BACKGROUND,
  其他后台: OTHER_BACKGROUND,
  '旧数据（未分模块）': OTHER_BACKGROUND,
}

export function moduleOf(row: UsageRow | null | undefined): string {
  const m = String(row?.module || '').trim()
  if (!m) return OTHER_BACKGROUND
  return LEGACY_MODULES[m] || m
}

function totalsOf(rows: UsageRow[]) {
  const t = {
    runs: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    cacheHitRate: null as number | null,
  }
  for (const row of rows) {
    t.runs += count(row.runs) || 1
    t.promptTokens += count(row.in) + count(row.cached) + count(row.written)
    t.completionTokens += count(row.out)
    t.cachedTokens += count(row.cached)
    t.cacheWriteTokens += count(row.written)
  }
  t.totalTokens = t.promptTokens + t.completionTokens
  t.cacheHitRate = t.promptTokens ? t.cachedTokens / t.promptTokens : null
  return t
}
function groupBy(rows: UsageRow[], keyOf: (row: UsageRow) => string) {
  const groups = new Map<string, UsageRow[]>()
  for (const r of rows) {
    const key = keyOf(r)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  return [...groups]
    .map(([key, rs]) => ({ key, ...totalsOf(rs) }))
    .sort((a, b) => b.totalTokens - a.totalTokens || a.key.localeCompare(b.key))
}
export const drainUsage = () => pending
export function closeUsage() {
  active = undefined
  return pending
}

export function initUsage(database: () => Database | null) {
  active = bindDatabaseStore(database, async (db) => {
    const store = await openUsage(db, ensureDir(dataDir()))
    await store.prune(dayStart(beijingDayKey(Date.now())) - (KEEP_DAYS - 1) * DAY_MS)
    return store
  })
  writeFailed = false
}

function enqueue<T>(run: (store: Store) => Promise<T>) {
  const storeReady = active?.()?.catch(() => {
    writeFailed = true
    return null
  })
  const result = pending
    .then(async () => {
      const store = await storeReady
      return store ? run(store) : null
    })
    .catch(() => {
      writeFailed = true
      return null
    })
  pending = result
  return result
}

export interface RecordUsageOptions {
  module?: string
  task?: string
  chat?: string
  provider?: string
  model?: string
  usage?: ModelUsage | null
  at?: number
  id?: string
}

async function persistUsage(
  store: Pick<Store, 'put' | 'module'>,
  {
    module = '其他后台任务',
    task = '',
    chat = '',
    provider = '',
    model = '',
    usage,
    at = Date.now(),
    id = '',
  }: RecordUsageOptions = {},
): Promise<UsageRow | null> {
  if (!store || !usage || !Number.isFinite(at)) return null
  const row: UsageRow = {
    at,
    module,
    chat: String(chat || ''),
    provider: String(provider || ''),
    model: String(model || ''),
    in: count(usage.inputTokens),
    out: count(usage.outputTokens),
    cached: count(usage.cacheReadTokens),
    written: count(usage.cacheWriteTokens),
  }
  if (
    !row.in &&
    !row.out &&
    !row.cached &&
    !row.written &&
    !(id && (await store.module(id)) !== undefined)
  )
    return null
  if (task) row.task = task
  if (id) row.id = id
  await store.put(row)
  return row
}

export function recordUsage(options: RecordUsageOptions = {}) {
  const at = options.at ?? Date.now()
  return enqueue((store) => persistUsage(store, { ...options, at }))
}

export function recordRetrievalUsage(
  task: string,
  model: string,
  usage: { prompt_tokens?: number; total_tokens?: number } | null | undefined,
): void {
  const tokens = usage?.prompt_tokens ?? usage?.total_tokens
  if (count(tokens)) recordUsage({ module: '记忆', task, model, usage: { inputTokens: tokens } })
}

export function recordSessionUsage(
  sessionId: string,
  chat: string,
  event: SessionEvent | null | undefined,
  target: { model?: string; provider?: string } = {},
): void {
  if (!active || !sessionId || !event || !Number.isSafeInteger(event.seq)) return
  if (!observed.has(event.type)) return
  void enqueue((store) => store.transaction((tx) => fold(tx, sessionId, chat, event, target)))
}

const observed = new Set([
  'model/selection',
  'request/header',
  'tool/call',
  'llm/retry-started',
  'assistant/message',
  'assistant/attempt',
  'compaction/summary',
])
async function fold(
  store: Pick<Store, 'cursor' | 'save' | 'put' | 'module'>,
  sessionId: string,
  chat: string,
  event: SessionEvent,
  target: { model?: string; provider?: string },
) {
  const old = await store.cursor(sessionId)
  if (old && event.seq <= old.seq) return
  const c: SessionCursor = old || { seq: -1, at: 0, model: '', provider: '', last: null }
  c.seq = event.seq
  c.at = Number.isFinite(event.time) ? event.time : Date.now()
  const d = event.data || {}
  if (event.type === 'model/selection') {
    c.provider = d.provider || ''
    c.model = d.model || ''
  }
  if (event.type === 'request/header') {
    const cfg = d.header?.config
    if (cfg?.provider) c.provider = cfg.provider
    if (cfg?.model) c.model = cfg.model
  }
  if (event.type === 'tool/call') c.tool = { module: moduleOfTool(d.name), turn: d.turn }
  if (event.type === 'llm/retry-started' && c.last?.turn === d.turn && c.last?.step === d.step)
    c.last = null
  if (
    event.type === 'assistant/message' ||
    event.type === 'assistant/attempt' ||
    event.type === 'compaction/summary'
  ) {
    const chunks = Array.isArray(d.stream)
      ? d.stream
      : (d.stream as { chunks?: Array<{ type?: string; usage?: ModelUsage }> } | undefined)?.chunks
    const usage =
      d.usage ?? (Array.isArray(chunks) ? chunks.findLast((x) => x?.type === 'usage')?.usage : null)
    const summary = event.type === 'compaction/summary'
    if (usage) {
      const replaces = !summary && c.last && c.last.turn === d.turn && c.last?.step === d.step
      const id = replaces ? c.last.id : sessionId + ':' + event.seq
      const module = summary
        ? '对话整理'
        : (replaces ? await store.module(id) : '') ||
          (!chat.startsWith('system:') && c.tool && c.tool.turn === d.turn ? c.tool.module : '') ||
          moduleLabel(chat)
      await persistUsage(store, {
        id,
        chat,
        module,
        model: summary ? d.model || '' : c.model || target.model || '',
        provider: summary ? d.provider || '' : c.provider || target.provider || '',
        usage,
        at: c.at,
      })
      if (!summary) {
        c.last = { turn: d.turn, step: d.step, id }
        c.tool = null
      }
    }
  }

  await store.save(sessionId, c)
}

function dayStart(date: string): number {
  const at = Date.parse(date + 'T00:00:00+08:00')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(at) || beijingDayKey(at) !== date)
    throw RangeError('日期须为有效的 YYYY-MM-DD')
  return at
}
interface Query {
  now?: number
  range?: string
  from?: string
  to?: string
}
export async function usageReport({
  now = Date.now(),
  range = '7',
  from = '',
  to = '',
}: Query = {}) {
  const today = dayStart(beijingDayKey(now)),
    first = today - (KEEP_DAYS - 1) * DAY_MS
  await pending
  const store = await active?.()
  await store?.prune(first)
  const bounds: Record<string, [number, number]> = {
    today: [today, now],
    yesterday: [today - DAY_MS, today - 1],
    '7': [today - 6 * DAY_MS, now],
    '30': [today - 29 * DAY_MS, now],
    all: [first, now],
  }
  if (range === 'custom') {
    const start = dayStart(from),
      end = dayStart(to) + DAY_MS - 1
    if (end < start) throw RangeError('结束日期须大于或等于开始日期')
    bounds.custom = [Math.max(start, first), Math.min(end, now)]
  }
  if (!Object.hasOwn(bounds, range)) range = '7'
  const days = (await store?.rows(first, now)) || []
  const [start, end] = bounds[range]
  const rows = days.filter((r) => r.at >= start && r.at <= end)
  const ranges = Object.fromEntries(
    Object.entries({
      today: 'today',
      yesterday: 'yesterday',
      last7: '7',
      last30: '30',
      all: 'all',
    }).map(([key, id]) => {
      const [a, b] = bounds[id]
      const selected = days.filter((d) => d.at >= a && d.at <= b)
      return [
        key,
        {
          ...totalsOf(selected),
          ...((id === 'today' || id === 'yesterday') && { byModule: groupBy(selected, moduleOf) }),
        },
      ]
    }),
  )
  const conversation = (row: UsageRow) => Boolean(row.chat && !row.chat.startsWith('system:'))
  return {
    range,
    days: KEEP_DAYS,
    startedAt: store?.startedAt,
    firstRecordAt: (await store?.first()) ?? null,
    writeFailed,
    ranges,
    current: {
      ...totalsOf(rows),
      byChat: groupBy(rows.filter(conversation), (row) => row.chat),
      background: totalsOf(rows.filter((row) => !conversation(row))),
      byModule: groupBy(rows, moduleOf),
      byMemoryTask: groupBy(
        rows.filter((row) => moduleOf(row) === '记忆'),
        (row) => row.task || '未细分',
      ),
      byModel: groupBy(
        rows,
        (row) => [row.provider, row.model].filter(Boolean).join(' / ') || '未记录模型',
      ),

      byDay: groupBy(rows, (row) => beijingDayKey(row.at)).sort((a, b) =>
        a.key.localeCompare(b.key),
      ),
    },
  }
}
