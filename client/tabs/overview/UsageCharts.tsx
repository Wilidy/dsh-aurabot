import { UsageList, partRows, RoomPartList, type UsageSource } from './UsageList.tsx'
import React from '../../core/ui/react.ts'
import { PieBreakdown } from '../../core/ui/PieBreakdown.tsx'
import { FlowNumber, exactCount as exact } from '../../core/ui/CountText.tsx'
export { distribution } from '../../core/ui/distribution.ts'
import { fmtUsageTokens } from '../../core/ui/format.ts'

interface Totals {
  runs?: number
  promptTokens?: number
  completionTokens?: number
  cachedTokens?: number
  cacheWriteTokens?: number
  totalTokens?: number
}
const count = (n: unknown) => Math.max(0, Number(n) || 0)

export function usageSlices(t: Totals) {
  const cached = count(t.cachedTokens)
  const fresh = Math.max(0, count(t.promptTokens) - cached)
  const output = count(t.completionTokens)
  return [
    { key: 'cached', label: '缓存命中', value: cached },
    {
      key: 'fresh',
      label: '未命中输入',
      value: fresh,
      note: count(t.cacheWriteTokens) ? '其中写入缓存 ' + fmtUsageTokens(t.cacheWriteTokens) : '',
    },
    { key: 'output', label: '输出', value: output },
  ]
}

export function UsageBreakdown({
  totals,
  rows,
  hitRate,
  chatParts,
}: {
  chatParts?: Record<string, number>
  totals: Totals
  rows: UsageSource[]
  hitRate: string
}) {
  const slices = usageSlices(totals)
  const chat = rows.find(row => row.moduleId === 'chat')
  const sources = (calls: boolean) =>
    rows
      .map((r) => ({
        key: r.key,
        label: r.label || r.key,
        details: () => <UsageList row={r} calls={calls} />,
        value: count(calls ? r.runs : r.totalTokens),
        note: calls ? fmtUsageTokens(count(r.totalTokens)) + ' Token' : exact(count(r.runs)) + ' 次调用',
      }))
      .sort((a, b) => b.value - a.value)
  return (
    <div className="ab-usage-plots">
      <PieBreakdown
        title="Token 构成"
        footer={<>输入缓存命中率 <FlowNumber value={hitRate} /></>}
        modes={[
          { label: '全部', unit: 'Token', rows: slices },
          { label: '输入', unit: '输入 Token', rows: slices.slice(0, 2) },
        ]}
      />
      <PieBreakdown
        title="插件占比"
        footer={<><FlowNumber value={rows.length} /> 个来源 · <FlowNumber value={count(totals.runs)} /> 次调用</>}
        modes={[
          { label: '用量', unit: 'Token', rows: sources(false) },
          { label: '调用', unit: '次调用', rows: sources(true) },
        ]}
      />
      {chatParts && <ChatDetails parts={chatParts} chat={chat} />}
    </div>
  )
}

function ChatDetails({ parts, chat }: { parts: Record<string, number>; chat?: UsageSource }) {
  const rooms = chat?.details?.rooms
  const rows = partRows(parts).map(item => ({
    ...item,
    details: rooms?.some(room => room.parts?.[item.key] > 0)
      ? () => <RoomPartList rooms={rooms} part={item} />
      : undefined,
  }))
  if (!rows.length) return null
  return (
    <PieBreakdown
      title="聊天用量明细"
      modes={[{ label: '聊天', unit: 'Token', rows }]}
      footer="已计入聊天用量。输入含缓存，按请求中的文本占比估算。缺少上下文的记录归入未细分输入。"
    />
  )
}

const DAY = 86400000
export function dayKeys(from: string, to: string) {
  const keys: string[] = []
  for (
    let at = Date.parse(from + 'T00:00:00Z'), end = Date.parse(to + 'T00:00:00Z');
    at <= end && keys.length < 400;
    at += DAY
  )
    keys.push(new Date(at).toISOString().slice(0, 10))
  return keys
}

export function DailyColumns({
  keys,
  byDay,
  selected,
  today,
}: {
  keys: string[]
  byDay: Array<{ key: string; totalTokens: number }>
  selected: Set<string>
  today: string
}) {
  const values = new Map((byDay || []).map((row) => [row.key, count(row.totalTokens)]))
  const days = keys.map((key) => ({ key, value: values.get(key) || 0 }))
  const max = Math.max(0, ...days.map((d) => d.value))
  const label = (key: string) =>
    key === today ? '今天' : Number(key.slice(5, 7)) + '/' + Number(key.slice(8))

  const marks =
    days.length <= 10 ? null : new Set([0, Math.floor((days.length - 1) / 2), days.length - 1])
  return (
    <figure className="ab-usage-days" aria-label="逐日 Token 用量">
      <ol
        style={{ gridTemplateColumns: 'repeat(' + days.length + ', minmax(0, 1fr))' }}
        data-dense={days.length > 14 || undefined}
      >
        {days.map((d, i) => (
          <li
            key={d.key}
            data-on={selected.has(d.key) || undefined}
            tabIndex={0}
            aria-label={d.key + '：' + exact(d.value) + ' Tokens'}
          >
            <span className="ab-usage-bar">
              <i
                style={{
                  height: max ? Math.max(d.value ? 3 : 0, (d.value / max) * 100) + '%' : '0%',
                }}
              />
              <b className="ab-usage-tip">{fmtUsageTokens(d.value)} Token</b>
            </span>
            <small aria-hidden>{!marks || marks.has(i) ? label(d.key) : ''}</small>
          </li>
        ))}
      </ol>
      {!max ? <figcaption>这段时间还没有用量</figcaption> : null}
    </figure>
  )
}
