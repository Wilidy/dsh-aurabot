import { FlowNumber } from '../../core/ui/CountText.tsx'
import type { ReactNode } from 'react'
import { navIcon } from '../../core/ui/icons.ts'
import { useSegmentTrack } from '../../core/ui/ui.ts'
import React from '../../core/ui/react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'

interface ToolbarProps {
  search: ReactNode
  sort?: ReactNode
  refresh: () => void
  loading: boolean
  disabled?: boolean
  updates: number
  onUpdate: () => void
  updating?: string
  updateDisabled?: boolean
}

export function MarketToolbar({
  search,
  sort,
  refresh,
  loading,
  disabled,
  updates,
  onUpdate,
  updating,
  updateDisabled,
}: ToolbarProps) {
  return (
    <div className="ab-market-toolbar">
      <div className="ab-market-tools">
        <div className="ab-market-search">
          {navIcon('M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM16 16l6 6')}
          {search}
        </div>
        {sort}
        <Button variant="plain"
          type="button"
          className="ab-market-refresh"
          title="刷新市场"
          aria-label={loading ? '刷新中…' : '刷新市场'}
          disabled={disabled || loading}
          onClick={refresh}
        >
          {loading ? <i className="ab-spin" /> : navIcon('M20 10a8 8 0 1 0-1 7M20 4v6h-6')}
        </Button>
        <Button variant="plain" type="button" className="ab-btn primary ab-market-update"
          disabled={loading || disabled || updateDisabled || !updates}
          aria-busy={Boolean(updating)} onClick={onUpdate}>
          {updating || (updates > 0 ? <>一键更新（<FlowNumber value={updates} />）</> : '一键更新')}
        </Button>
      </div>
    </div>
  )
}

export function useFileOrder(label: string) {
  const [sort, setSort] = React.useState('updated')
  const control = <select aria-label={label + '排序'} value={sort} onChange={e => setSort(e.target.value)}>
    <option value="updated">最近更新</option>
    <option value="default">默认排序</option>
  </select>
  const timestamp = item => Date.parse(item.updatedAt || '') || 0
  return { control, order: (rows) => sort === 'updated'
    ? rows.slice().sort((a, b) => timestamp(b) - timestamp(a)) : rows }
}

export function MarketDate({ value }: { value?: string }) {
  if (!value || !Number.isFinite(Date.parse(value))) return null
  return <time dateTime={value} className="ab-market-meta" title={new Date(value).toLocaleString()}>
    最后更新于 {new Date(value).toISOString().slice(0, 10)}
  </time>
}

interface FilterProps {
  labels?: Record<string, string>
  groups: string[][]
  value: string
  onChange: (value: string) => void
}

export function MarketFilters({ groups, labels, value, onChange }: FilterProps) {
  const counts = new Map<string, number>()
  for (const group of groups) {
    for (const key of new Set(group)) {
      if (key) counts.set(key, (counts.get(key) || 0) + 1)
    }
  }
  const options = [['', groups.length] as const, ...counts]
  const track = useSegmentTrack(value, !!counts.size, options.map(([key]) => key).join('\n'))
  if (!counts.size) return null
  const label = (key: string) => {
    if (!key) return '全部'
    return labels && Object.hasOwn(labels, key) ? labels[key] : key
  }
  const name = labels ? '筛选分类' : '筛选标签'
  return (
    <div ref={track} className="ab-market-filters" role="group" aria-label={name} data-ui="segments" data-sliding>
      {options.map(([key, count]) => (
        <Button variant="plain" type="button" key={key} aria-pressed={value === key} onClick={() => onChange(key)}>
          {label(key)}
          <small><FlowNumber value={count} /></small>
        </Button>
      ))}
      <select aria-label={name} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([key, count]) => (
          <option key={key} value={key}>
            {key ? label(key) : labels ? '全部分类' : '全部标签'} ({count})
          </option>
        ))}
      </select>
    </div>
  )
}
