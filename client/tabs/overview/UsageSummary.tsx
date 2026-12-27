import React from '../../core/ui/react.ts'
import { useEffect, useState } from '../../core/ui/react.ts'
import { DateRange } from './date-range.ts'
import { panelGet, CACHE_TTL } from '../../core/api/api.ts'
import { Btn, Card, Pending, RetryNotice, Seg, FlowNumber, ValueSwap } from '../../core/ui/ui.ts'
import { DailyColumns, UsageBreakdown, dayKeys } from './UsageCharts.tsx'
import { pluginSettingsTab, internalFeatures, pluginTab } from '../../core/nav.ts'
import { fmtUsageTokens } from '../../core/ui/format.ts'
import styles from './usage.css'

const choices = [
  ['today', '今日'],
  ['yesterday', '昨日'],
  ['7', '近 7 天'],
  ['custom', '自定义'],
]
const reportDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const today = () => reportDate.format(new Date())

function ChatContextUsage({ sample }) {
  const number = (n: number) => <FlowNumber value={n} />
  const tokens = (n: number) => <FlowNumber value={fmtUsageTokens(n)} />
  const time =
    sample &&
    new Date(sample.at).toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  return (
    <section className="ab-usage-context" aria-label="最近一次聊天请求">
      <header>
        <strong>最近一次聊天请求</strong>
        {sample && <time dateTime={new Date(sample.at).toISOString()}>{time}</time>}
      </header>
      {sample ? (
        <>
          <dl>
            <div>
              <dt>已注册工具</dt>
              <dd>{number(sample.registered)}</dd>
            </div>
            <div>
              <dt>本次提供工具</dt>
              <dd>{number(sample.available)}</dd>
            </div>
            <div>
              <dt>工具占输入</dt>
              <dd><FlowNumber value={sample.toolShare == null ? '—' : (sample.toolShare * 100).toFixed(1) + '%'} /></dd>
            </div>
            <div>
              <dt>工具定义</dt>
              <dd>{tokens(sample.toolTokens)}</dd>
            </div>
            <div>
              <dt>系统提示词</dt>
              <dd>{tokens(sample.systemTokens)}</dd>
            </div>
            <div>
              <dt>聊天记录</dt>
              <dd>{tokens(sample.messageTokens)}</dd>
            </div>
            {sample.eligible != null && (
              <>
                <div>
                  <dt>符合条件</dt>
                  <dd>{number(sample.eligible)}</dd>
                </div>
                <div>
                  <dt>常驻工具</dt>
                  <dd>{number(sample.resident)}</dd>
                </div>
                <div>
                  <dt>按需工具</dt>
                  <dd>{number(sample.deferred)}</dd>
                </div>
                <div>
                  <dt>按需已加载</dt>
                  <dd>{number(sample.loaded)}</dd>
                </div>
                <div>
                  <dt>概览 Token</dt>
                  <dd>{tokens(sample.summaryTokens)}</dd>
                </div>
                <div>
                  <dt>{sample.savedTokens < 0 ? '多用' : '节省'} Token</dt>
                  <dd>{tokens(Math.abs(sample.savedTokens))}</dd>
                </div>
              </>
            )}
          </dl>
          <small className="ab-muted">
            工具仅统计 AuraBot 已声明或已识别的工具。输入约 {tokens(sample.inputTokens)}{' '}
            Token，含本轮消息及其他工具定义，按文本估算。
            {sample.eligible != null &&
              '本次提供包含加载入口。节省量按同一请求全量提供工具估算，已扣除入口与概览，不含后续请求。'}
          </small>
        </>
      ) : (
        <small className="ab-muted">启动后的首次聊天请求会在这里显示。</small>
      )}
    </section>
  )
}

export function usageSources(rows, st, go) {
  const modules = new Map<string, any>((st.modules || []).map((m) => [m.id, m]))
  return rows.map((row) => {
    const id = row.moduleId || row.key
    const mod = modules.get(id)
    const tab = pluginTab(id)
    const known = typeof tab === 'string' && (mod || !tab.startsWith('ext:'))
    const open =
      known && !internalFeatures.has(id)
        ? () => go(pluginSettingsTab(id, mod?.kind, st))
        : undefined
    return { ...row, label: id === 'chat' ? '聊天' : mod?.name || (id === 'purpose' ? '主动私聊' : row.key), open }
  })
}

export function UsageSummary({ st, go }) {
  const [range, setRange] = useState('today'),
    [from, setFrom] = useState(today),
    [to, setTo] = useState(today)
  const [custom, setCustom] = useState(null),
    [failure, setFailure] = useState(null),
    [revision, refresh] = useState(0)

  const query = range === 'custom' ? new URLSearchParams({ range, from, to }).toString() : 'range=7'
  const [snapshot, setSnapshot] = useState(null)
  useEffect(() => {
    if (range === 'custom') return
    const tick = () => {
      if (document.visibilityState === 'visible') refresh(n => n + 1)
    }
    const timer = setInterval(tick, CACHE_TTL)
    return () => clearInterval(timer)
  }, [range])
  const day = today()
  const earliestDate = new Date(day + 'T00:00:00Z')
  earliestDate.setUTCDate(earliestDate.getUTCDate() - 89)
  const earliest = earliestDate.toISOString().slice(0, 10)
  const invalid = range === 'custom' && (!from || !to || from > to || from < earliest || to > day)
  useEffect(() => {
    if (invalid) return
    setFailure(null)
    if (query === 'range=7' && snapshot?.day === day && snapshot.revision === revision &&
        Date.now() - snapshot.at < CACHE_TTL) return
    let live = true
    const registry = new Set<AbortController>()
    panelGet('/usage?' + query, { timeout: 12000, registry }).then(value => {
      if (!live) return
      if (!value?.ok || !value.current || !value.ranges) {
        setFailure({ query, day, message: value?.reason || value?.message || '读取用量失败' })
        return
      }
      const record = { day, query, revision, at: Date.now(), value }
      if (query === 'range=7') setSnapshot(record)
      else setCustom(record)
    })
    return () => {
      live = false
      registry.forEach(controller => controller.abort())
    }
  }, [query, day, revision, invalid])

  const report = snapshot?.day === day ? snapshot.value : null
  const value = range === 'custom' ? (custom?.day === day && custom.query === query ? custom.value : null) : report
  const current = range === 'custom' || range === '7' ? value?.current : value?.ranges?.[range]
  const error = failure?.day === day && failure.query === query && failure.message

  const week = React.useMemo(() => dayKeys(earliest, day).slice(-7), [day])
  const yesterday = week.at(-2) || day
  const keys =
    range === 'custom'
      ? invalid
        ? []
        : dayKeys(from, to)
      : week
  const selected = new Set<string>(range === 'today' ? [day] : range === 'yesterday' ? [yesterday] : keys)
  const byDay = value?.current?.byDay
  const hasUsage = report?.current?.totalTokens > 0
  if (report && !hasUsage && !report.ranges.all?.totalTokens && !error && !value?.writeFailed && range !== 'custom') return null
  return (
    <>
      <style>{styles}</style>
      <section className="usage-details">
        <Card
          title="用量明细与历史趋势"
          className="ab-usage"
          right={
            <Btn small onClick={() => refresh((n) => n + 1)}>
              刷新
            </Btn>
          }
        >
          <div className="ab-usage-summary-row">
            <div>
              <Seg sliding value={range} onChange={setRange}
                options={choices.map(([value, label]) => ({ value, label }))} />
              {current && !invalid && <p>合计 <ValueSwap title={current.totalTokens?.toLocaleString()}
                value={fmtUsageTokens(current.totalTokens ?? 0)} /> Token</p>}
            </div>
          </div>
          {range === 'custom' && (
            <DateRange
              from={from}
              to={to}
              min={earliest}
              max={day}
              onChange={(a, b) => {
                setFrom(a)
                setTo(b)
              }}
            />
          )}
          {invalid ? (
            <p role="alert">请填写有效的起止日期。</p>
          ) : current ? (
            <div className="ab-usage-body">
              {current.totalTokens > 0 ? (
                <UsageBreakdown
                  totals={current}
                  rows={usageSources(current.byModule || [], st, go)}
                  chatParts={current.chatParts}
                  hitRate={current.cacheHitRate == null ? '—' : (current.cacheHitRate * 100).toFixed(1) + '%'}
                />
              ) : <p className="ab-muted">所选时段还没有用量记录。</p>}
              {byDay?.some(row => row.totalTokens > 0) ? (
                <DailyColumns keys={keys} byDay={byDay} selected={selected} today={day} />
              ) : null}
              {value.writeFailed && <p role="alert">部分用量未能写入本地数据库。</p>}
              <small className="ab-muted">按北京时间统计最近 90 天。输入包含缓存读写。</small>
            </div>
          ) : (
            !error && <Pending label="正在读取用量" />
          )}
          {!invalid && error && <RetryNotice message={error} retry={() => refresh(n => n + 1)} />}
          {value && <ChatContextUsage sample={value.latestContext} />}
        </Card>
      </section>
    </>
  )
}
