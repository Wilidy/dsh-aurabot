import { usageAccount } from './account.ts'
import type { ChatParts } from './context.ts'
import { bindDatabaseStore } from '../../store/database-binding.ts'
import type { Database } from 'minato'
import { dataDir, ensureDir } from '../../store/index.ts'
import { beijingDayKey } from './day.ts'
import { openUsage, count } from './store.ts'
import {
  type UsageRow,
  moduleOfTool,
  moduleLabel,
  moduleOf,
  totalsOf,
  groupBy,
  breakdown,
} from './breakdown.ts'

export { type UsageRow, moduleOfTool, moduleLabel, OTHER_BACKGROUND, moduleOf } from './breakdown.ts'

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

export interface SessionCursor {
  seq: number
  at: number
  model: string
  provider: string
  last: { turn?: number; step?: number; id: string; parts?: ChatParts } | null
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
  owner?: string
  parts?: ChatParts
  seq: number
  time?: number
  type: string
  data?: SessionEventData
}

export function usageOwner(chat = '') {
  return usageAccount(chat)
}

export function resetUsage(keys: Set<string>) {
  return enqueue((store) => store.reset(keys))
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
  account?: string
  parts?: ChatParts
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
    account,
    module = '其他后台任务',
    task = '',
    chat = '',
    provider = '',
    model = '',
    usage,
    parts,
    at = Date.now(),
    id = '',
  }: RecordUsageOptions = {},
  mayReplace = false,
): Promise<UsageRow | null> {
  if (!store || !usage || !Number.isFinite(at)) return null
  const row: UsageRow = {
    account,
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
  if (parts && moduleOf(row) === '聊天') row.parts = parts
  if (task) row.task = task
  if (id) row.id = id
  await store.put(row, mayReplace)
  return row
}

export function recordUsage(options: RecordUsageOptions = {}) {
  const at = options.at ?? Date.now()
  const account = usageOwner(options.chat)
  return enqueue((store) => persistUsage(store, { ...options, at, account }, Boolean(options.id)))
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
  if (!Number.isFinite(event.time)) event = { ...event, time: Date.now() }
  const account = usageOwner(chat)
  void enqueue((store) =>
    store.transaction((tx) => fold(tx, sessionId, chat, event, target, account)),
  )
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
  account: string,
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
  if (event.type === 'tool/call') {
    c.tool = {
      module: event.owner ? moduleLabel(event.owner) : moduleOfTool(d.name),
      turn: d.turn,
    }
  }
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
      const parts = event.parts || (replaces ? c.last.parts : undefined)
      await persistUsage(
        store,
        {
          account,
          parts,
          id,
          chat,
          module,
          model: summary ? d.model || '' : c.model || target.model || '',
          provider: summary ? d.provider || '' : c.provider || target.provider || '',
          usage,
          at: c.at,
        },
        Boolean(replaces),
      )
      if (!summary) {
        c.last = { turn: d.turn, step: d.step, id, parts }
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
          ...((id === 'today' || id === 'yesterday') && breakdown(selected)),
        },
      ]
    }),
  )
  const conversation = (row: UsageRow) => Boolean(row.chat && !row.chat.startsWith('system:'))
  return {
    range,
    days: KEEP_DAYS,
    startedAt: store?.startedAt,
    firstRecordAt: days.length ? days.reduce((min, row) => Math.min(min, row.at), Infinity) : null,
    writeFailed,
    ranges,
    current: {
      ...totalsOf(rows),
      byChat: groupBy(rows.filter(conversation), (row) => row.chat),
      background: totalsOf(rows.filter((row) => !conversation(row))),
      ...breakdown(rows),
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
