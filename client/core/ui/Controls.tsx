import { Button } from '../../openaffectui/ui/Button'
import { Segmented } from '../../openaffectui/ui/Segmented'
import { SegmentedControl } from '../../affectui/SegmentedControl.tsx'
import { stretchSelection } from '../../react-bits/RubberSegment.ts'
import type { ReactNode } from 'react'
import React, { useState, useEffect, useRef } from './react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { CSS } from './base-styles.ts'
import { get } from '../api/api.ts'
import { Card } from './ControlLayout.tsx'
import { playMotion } from './interaction.ts'
import { type Choice, Select } from './Select.tsx'

export function FaceMapCard({ sources = [] }) {
  const [selected, setSelected] = useState('')
  const current = sources.find((row) => row.route === selected) || sources[0]
  const source = current?.route
  const [data, setData] = useState(null)
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('all')
  const [copied, setCopied] = useState('')
  useEffect(() => {
    let alive = true
    setData(null)
    if (!source) return
    get(source)
      .then((r) => {
        if (alive && r && r.ok !== false) setData(r)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [source])
  if (!source) return null
  const faces = data ? data.faces || [] : []
  const emojis = data ? data.emojis || [] : []
  const all = [
    ...faces.map((x) => ({
      image: x.image,
      kind: 'face',
      name: String(x.name),
      id: String(x.id),
      label: String(x.name),
    })),
    ...emojis.map((x) => ({
      kind: 'emoji',
      name: String(x.name),
      id: String(x.id),
      label: x.char + ' ' + x.name,
    })),
  ]
  const key = String(q || '')
    .trim()
    .toLowerCase()
  const rows = all.filter(
    (x) =>
      (kind === 'all' || x.kind === kind) &&
      (!key ||
        x.name.toLowerCase().includes(key) ||
        x.id.includes(key) ||
        x.label.toLowerCase().includes(key)),
  )
  const copy = (x) => {
    try {
      navigator.clipboard.writeText(x.id)
    } catch (e) {}
    setCopied(x.id)
    setTimeout(() => setCopied(''), 1200)
  }
  return (
    <Card
      title={'消息回应表情编号' + (all.length ? '（' + all.length + ' 条）' : '')}
      desc={'来自 ' + current.platform + ' · ' + current.label + '。点一行复制表情编号。'}
      right={
        sources.length > 1 ? (
          <Select
            value={source}
            options={sources.map((x) => ({ value: x.route, label: x.label }))}
            onChange={setSelected}
          />
        ) : null
      }
    >
      <div
        style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}
      >
        <Seg
          value={kind}
          options={[
            { value: 'all', label: '全部' },
            { value: 'face', label: '平台表情 ' + faces.length },
            { value: 'emoji', label: 'emoji ' + emojis.length },
          ]}
          onChange={setKind}
        />
        <FieldControl
          className="ab-input sm"
          placeholder="搜名字或编号"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ width: 180 }}
          data-empty={(q ?? '') === '' || undefined}
        />
        {copied ? (
          <span className="ab-small" style={{ color: 'var(--ab-ok)' }}>
            {'已复制 ' + copied}
          </span>
        ) : null}
      </div>
      {data === null ? (
        <div className="ab-muted ab-small">正在读表情目录…</div>
      ) : rows.length === 0 ? (
        <div className="ab-muted ab-small">没有匹配的</div>
      ) : (
        <div className="ab-face-map">
          {rows.map((x) => (
            <Button variant="plain"
              key={x.kind + x.id}
              type="button"
              title={x.name + ' · 复制 ' + x.id}
              onClick={() => copy(x)}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8,
                alignItems: 'center',
                font: 'inherit',
                fontSize: 12,
                padding: '4px 8px',
                borderRadius: 6,
                border: '1px solid rgba(127,127,127,.22)',
                background: 'rgba(127,127,127,.06)',
                color: 'inherit',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                {x.kind === 'face' && x.image ? (
                  <img
                    src={x.image}
                    alt=""
                    width={18}
                    height={18}
                    loading="lazy"
                    style={{ flex: '0 0 auto', width: 18, height: 18, objectFit: 'contain' }}
                    onError={(e) => {
                      e.currentTarget.style.visibility = 'hidden'
                    }}
                  />
                ) : null}
                <span
                  style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {x.kind === 'emoji' ? x.label : x.name}
                </span>
              </span>
              <span
                style={{
                  opacity: 0.75,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                {x.id}
              </span>
            </Button>
          ))}
        </div>
      )}
    </Card>
  )
}

export function useSegmentTrack(value: unknown, enabled = true, optionsKey?: number | string) {
  const track = useRef(null)
  React.useLayoutEffect(() => {
    const node: HTMLElement = track.current
    if (!node) return
    const selected = node.querySelector<HTMLElement>('button[aria-pressed=true],button[aria-selected=true]')
    if (!enabled || !selected) {
      node.removeAttribute('data-measured')
      return
    }
    let previous = ''
    const measure = () => {
      const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = selected
      if (!w || !h) {
        previous = ''
        node.removeAttribute('data-measured')
        return
      }
      const bounds = [x, y, w, h].join(',')
      if (bounds === previous) return
      previous = bounds
      if (node.hasAttribute("data-measured")) stretchSelection(node, x, y, w, h)
      node.style.setProperty('--segment-x', x + 'px')
      node.style.setProperty('--segment-y', y + 'px')
      node.style.setProperty('--segment-width', w + 'px')
      node.style.setProperty('--segment-height', h + 'px')
      node.setAttribute('data-measured', '')
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    for (const child of node.children) observer.observe(child)
    return () => observer.disconnect()
  }, [value, enabled, optionsKey])
  return track
}

export function Seg<T>({
  sliding = true,
  value,
  options,
  onChange,
  disabled,
  tabs,
  cards,
}: {
  value: T
  options: Choice<T>[]
  onChange: (value: T) => void
  disabled?: boolean
  sliding?: boolean
  tabs?: { label: string; id?: string; panel?: string }
  cards?: (option: Choice<T>, index: number) => ReactNode
}) {
  const panelId = tabs?.panel ?? (tabs?.id ? tabs.id + '-panel-' + value : '')
  const previousTab = useRef(value)
  React.useLayoutEffect(() => {
    const changed = previousTab.current !== value
    previousTab.current = value
    if (!panelId || !changed || typeof document === 'undefined' || document.hidden) return
    const area = document.getElementById?.(panelId)
    if (!area || area.hidden || area.ownerDocument?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    // Only soften the new content. Keep the selected pill, heading, and scroller in place.
    const enter = playMotion(area, [{ opacity: 0.84 }, { opacity: 1 }], {
      duration: 190, easing: 'cubic-bezier(.2,.8,.25,1)',
    })
    return () => enter?.cancel()
  }, [panelId, value])
  const usePill = sliding && !cards && options.length > 1 && options.length <= 6
  const track = useSegmentTrack(value, !usePill && sliding, options.map(o => o.value).join('\n'))
  if (usePill) {
    return <SegmentedControl kind={tabs ? 'tabs' : 'radio'} disabled={disabled} aria-label={tabs?.label}
      value={String(options.findIndex(o => o.value === value))}
      options={options.map((o, index) => ({
        value: String(index), label: o.label, disabled: o.disabled, ariaLabel: o.label,
        id: tabs?.id ? tabs.id + (tabs.panel ? '-' : '-tab-') + o.value : undefined,
        controls: tabs?.panel ?? (tabs?.id ? tabs.id + '-panel-' + o.value : undefined),
      }))}
      onChange={index => onChange(options[Number(index)].value)} />
  }
  return <Segmented value={value} options={options} onChange={onChange} label={tabs?.label}
    className={(cards ? "ab-seg-cards" : "ab-seg") + (disabled ? " off" : "")}
    measured={track} sliding={sliding} tabs={tabs} disabled={disabled} renderOption={cards} />
}

export { CSS }

export {
  cx, useStyle, Switch, Row, Card, Btn, Range, Empty, ListArea, Fold, usePersisted,
} from './ControlLayout.tsx'
export { nextSelectId, Select, MultiSelect, Choices } from './Select.tsx'
export { FieldDefaults, FieldSaved, ResetValue, BoundField, useField } from './SettingsField.tsx'
