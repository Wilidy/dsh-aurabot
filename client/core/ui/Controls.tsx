import { Button } from '../../openaffectui/ui/Button'
import { Segmented } from '../../openaffectui/ui/Segmented'
import { Surface } from '../../openaffectui/ui/Surface'
import { EmptyState } from '../../affectui/EmptyState.tsx'
import { SegmentedControl } from '../../affectui/SegmentedControl.tsx'
import { SquishSwitch } from '../../react-bits/SquishSwitch'
import { stretchSelection } from '../../react-bits/RubberSegment.ts'
import { LinkInput } from './LinkInput.tsx'
import { PasswordInput } from './PasswordInput.tsx'
import type { ReactNode } from 'react'
import React, { useState, useEffect, useRef } from './react.ts'
import { AreaControl, FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { CSS } from './base-styles.ts'
import { get } from '../api/api.ts'
import type { SecretField } from '../api/secret.ts'
import { editJsonDialog } from './dialog.ts'
import { getPath, pct, setPath } from './format.ts'
import { settingsEqual } from './settings-equal.ts'
import { moveMenuFocus } from './menu-focus.ts'
import { hoverRowEvents } from './panel-motion.ts'

const cx = (...a) => a.filter(Boolean).join(' ')
const RowCaption = React.createContext(undefined)

function useStyle() {
  React.useLayoutEffect(() => {
    let sheet = document.getElementById('aurabot-style')
    if (!sheet) {
      sheet = document.createElement('style')
      sheet.id = 'aurabot-style'
      document.head.appendChild(sheet)
    }
    if (sheet.textContent !== CSS) sheet.textContent = CSS
  }, [CSS])
}

function Switch({
  on,
  checked,
  onChange,
  disabled,
  title,
  label,
}: {
  on?: boolean
  checked?: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
  title?: string
  label?: string
}) {
  const value = on === undefined ? checked : on
  const caption = React.useContext(RowCaption)
  return (
    <SquishSwitch className={cx("ab-switch", value && "on")} checked={!!value}
      onChange={onChange} disabled={disabled} title={title || label} label={label || title || caption} />
  )
}

function Row({
  label,
  hint,
  children,
  className = '',
  required = false,
  dirty = false,
  fieldKey = undefined,
  emptyRequired = false,
}: {
  label: ReactNode
  hint?: ReactNode
  children?: ReactNode
  className?: string
  required?: boolean
  dirty?: boolean
  fieldKey?: string
  emptyRequired?: boolean
}) {
  return (
    <div
      className={cx('ab-row', className)}
      data-field-key={fieldKey || undefined}
      data-required={required ? '' : undefined}
      data-empty-required={emptyRequired ? '' : undefined}
      data-dirty={dirty ? '' : undefined}
    >
      <div className="ab-label">
        <b>{label}</b>
        {hint ? <small>{hint}</small> : null}
      </div>
      <div className="ab-ctl">
        <RowCaption.Provider value={typeof label === 'string' ? label : undefined}>
          {children}
        </RowCaption.Provider>
      </div>
    </div>
  )
}

function FoldHeading({ title, icon, open, toggle, summary = null, right }) {
  return (
    <div className="ab-fold-heading">
      <h3>
        <Button variant="plain" type="button" className="ab-fold-trigger" aria-expanded={open} onClick={toggle}>
          {icon || null}
          <span>{title}</span>
          {summary ? <small>{summary}</small> : null}
          <i aria-hidden />
        </Button>
      </h3>
      {right || null}
    </div>
  )
}

function Card({
  title,
  desc,
  icon,
  extra = null,
  right = extra,
  children,
  className,
  collapsible,
  defaultOpen = true,
}: {
  title?: ReactNode
  desc?: ReactNode
  icon?: ReactNode
  extra?: ReactNode
  right?: ReactNode
  children?: ReactNode
  className?: string
  collapsible?: boolean
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(!collapsible || defaultOpen)
  const head = !title ? null : collapsible ? (
    <FoldHeading
      title={title}
      icon={icon}
      right={right}
      open={open}
      toggle={() => setOpen((v) => !v)}
    />
  ) : (
    <div className="ab-flex" style={{ marginBottom: desc ? 0 : 10 }}>
      <h3>
        {icon || null}
        {title}
      </h3>
      <div className="ab-spacer" />
      {right || null}
    </div>
  )
  return (
    <Surface className={cx('ab-card', className)}>
      {head}
      {desc && open ? <p className="ab-desc">{desc}</p> : null}
      {open ? children : null}
    </Surface>
  )
}

function Btn({
  kind,
  small,
  onClick,
  disabled,
  children,
  title,
  tourAction,
  trackBusy = true,
}: {
  kind?: string
  small?: boolean
  onClick?: () => void
  disabled?: boolean
  children?: ReactNode
  title?: string
  tourAction?: string
  trackBusy?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  return (
    <Button
      variant={kind === "primary" ? "primary" : "soft"}
      loading={busy}
      title={title}
      data-ui="button"
      data-tour-action={tourAction}
      className={cx('ab-btn', kind, small && 'sm')}
      disabled={disabled || busy}
      onClick={async () => {
        if (!onClick || disabled || busy || inFlight.current) return
        if (!trackBusy) return onClick()
        const pending: unknown = onClick()
        if (!pending || typeof (pending as PromiseLike<unknown>).then !== 'function') return
        inFlight.current = true
        setBusy(true)
        try {
          await pending
        } finally {
          inFlight.current = false
          setBusy(false)
        }
      }}
    >
      {children}
    </Button>
  )
}

let nextSelectId = 0

interface Choice<T> {
  disabled?: boolean
  value: T
  label: string
  optionLabel?: string
  desc?: string
  group?: string
}

function useAnchoredPopover(
  open: boolean,
  ref: { current: HTMLElement | null },
  pop: { current: HTMLElement | null },
  alignEnd: boolean,
  search?: { current: HTMLElement | null },
) {
  React.useLayoutEffect(() => {
    if (!open || !pop.current || !ref.current) return
    const trigger = ref.current
    const menu = pop.current
    menu.showPopover()
    search?.current?.focus({ preventScroll: true })
    const position = () => {
      const anchor = trigger.getBoundingClientRect()
      const gutter = 8
      const viewport = document.documentElement.clientWidth
      if (!alignEnd) menu.style.minWidth = Math.min(anchor.width, viewport - gutter * 2) + 'px'
      const width = menu.offsetWidth
      const start = alignEnd ? anchor.right - width : anchor.left
      const left = Math.max(gutter, Math.min(start, viewport - width - gutter))
      const below = innerHeight - anchor.bottom - gutter
      const above = anchor.top - gutter
      const up = below < Math.min(menu.scrollHeight, 260) && above > below
      menu.style.left = left + 'px'
      menu.style.maxHeight = Math.max(32, Math.min(320, (up ? above : below) - 4)) + 'px'
      menu.style.top = (up ? anchor.top - menu.offsetHeight - 4 : anchor.bottom + 4) + 'px'
    }
    const observer = new ResizeObserver(position)
    observer.observe(menu)
    observer.observe(trigger)
    position()
    const reposition = (e) => {
      if (!menu.contains(e.target)) position()
    }
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', position)
      menu.hidePopover()
    }
  }, [open, alignEnd])
}

function Select<T>({
  value,
  options,
  onChange,
  placeholder,
  width,
  ariaLabel: explicitLabel,
  compact = false,
  autoFocus = false,
  disabled = false,
  multipleValues,
  showIdentity = false,
  onOpen,
  customOption,
}: {
  value: T
  options: Choice<T>[]
  onChange: (value: T) => void
  placeholder?: string
  width?: string | number
  ariaLabel?: string
  multipleValues?: readonly T[]
  disabled?: boolean
  compact?: boolean
  autoFocus?: boolean
  showIdentity?: boolean
  onOpen?: () => void
  customOption?: (text: string) => Choice<T>
}) {
  const caption = React.useContext(RowCaption)
  const ariaLabel = explicitLabel || caption
  const [open, setOpen] = useState(false)
  const [act, setAct] = useState(-1)
  const ref = useRef(null)
  const pop = useRef(null)
  const listId = useRef(null)
  if (!listId.current) listId.current = 'ab-sel-list-' + ++nextSelectId
  const [query, setQuery] = useState('')
  const needle = query.trim().toLocaleLowerCase()
  const matches = (option: Choice<T>, term: string) =>
    [option.label, option.optionLabel, option.value, option.desc, option.group].some(
      (text) => text != null && String(text).toLocaleLowerCase().includes(term),
    )
  const choices = needle ? options.filter((o) => matches(o, needle)) : options
  const filtered =
    customOption && needle && !options.some((o) => String(o.value) === query.trim())
      ? [...choices, customOption(query.trim())]
      : choices
  const trigger = useRef(null)
  const search = useRef(null)
  const selected = (o: Choice<T>) =>
    multipleValues ? multipleValues.includes(o.value) : o.value === value
  const cur = options.find(selected)
  const summary =
    multipleValues &&
    options
      .filter(selected)
      .map((o) => o.label)
      .join('、')
  useEffect(() => {
    if (!open) return
    const close = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  useAnchoredPopover(open, ref, pop, false, search)
  useEffect(() => {
    if (open) pop.current?.querySelector('.act')?.scrollIntoView({ block: 'nearest' })
  }, [act, open])
  const closeMenu = () => {
    trigger.current?.focus({ preventScroll: true })
    setOpen(false)
  }
  const pick = (o) => {
    if (o.disabled) return
    onChange(o.value)
    if (!multipleValues) closeMenu()
  }
  const openAt = () => {
    setQuery('')
    setAct(cur && !cur.disabled ? options.indexOf(cur) : options.findIndex((o) => !o.disabled))
    setOpen(true)
    onOpen?.()
  }
  const onKey = (e) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape' && open) {
      e.preventDefault()
      e.stopPropagation()
      closeMenu()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) return openAt()
      const direction = e.key === 'ArrowDown' ? 1 : -1
      let index = act < 0 && direction < 0 ? 0 : act
      for (let i = 0; i < filtered.length; i++) {
        index = (index + direction + filtered.length) % filtered.length
        if (!filtered[index].disabled) {
          setAct(index)
          break
        }
      }
    } else if (e.key === 'Enter' || (!open && e.key === ' ')) {
      e.preventDefault()
      if (!open) openAt()
      else if (filtered[act]) pick(filtered[act])
    }
  }
  let lastGroup = null
  const items = []
  if (open)
    filtered.forEach((o, i) => {
      if (o.group && o.group !== lastGroup)
        items.push(
          <div key={'g' + i} className="ab-sel-group">
            {o.group}
          </div>,
        )
      lastGroup = o.group || lastGroup
      items.push(
        <div
          key={'o' + i}
          id={listId.current + '-' + i}
          role="option"
          aria-disabled={o.disabled || undefined}
          aria-selected={selected(o)}
          className={cx('ab-sel-opt', selected(o) && 'on', i === act && 'act')}
          onMouseEnter={() => setAct(i)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => pick(o)}
        >
          <span className="ck">{selected(o) ? '✓' : ''}</span>
          <span className="tx">
            <span className="ab-sel-label">{o.optionLabel || o.label}</span>
            {o.desc ? <span className="ds">{o.desc}</span> : null}
          </span>
        </div>,
      )
    })
  return (
    <div
      className={cx('ab-sel', open && 'open', compact && 'ab-sel-compact')}
      ref={ref}
      style={width ? { width, maxWidth: '100%' } : null}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
    >
      <Button variant="plain"
        type="button"
        buttonRef={trigger}
        autoFocus={autoFocus}
        disabled={disabled}
        role={open ? undefined : 'combobox'}
        tabIndex={open ? -1 : 0}
        className="ab-sel-btn"
        data-empty={
          (multipleValues ? !multipleValues.length : value == null || value === '') || undefined
        }
        onClick={() => (open ? setOpen(false) : openAt())}
        onKeyDown={onKey}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId.current : undefined}
        aria-activedescendant={open && act >= 0 ? listId.current + '-' + act : undefined}
      >
        {showIdentity && cur?.desc ? (
          <span className="ab-selected-identity">
            <b>{cur.optionLabel || cur.label}</b>
            <small>{cur.desc}</small>
          </span>
        ) : (
          <span className="v">
            {summary ||
              (cur ? cur.label : <span className="ab-muted">{placeholder || '请选择'}</span>)}
          </span>
        )}
        <svg
          className="chev"
          width={12}
          height={12}
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
        >
          <path d="M3 4.5 6 7.5 9 4.5" />
        </svg>
      </Button>
      {open && (
        <FieldControl
          elementRef={search}
          role="combobox"
          aria-label={ariaLabel || '筛选候选项'}
          aria-autocomplete="list"
          aria-controls={listId.current}
          aria-expanded={true}
          aria-activedescendant={filtered[act] ? listId.current + '-' + act : undefined}
          className="ab-sel-search"
          placeholder="输入关键词筛选"
          value={query}
          onKeyDown={onKey}
          onChange={(e) => {
            const next = e.target.value
            setQuery(next)
            const term = next.trim().toLocaleLowerCase()
            const matchesQuery = options.filter((option) => !term || matches(option, term))
            const first = matchesQuery.findIndex((option) => !option.disabled)
            setAct(first >= 0 || !customOption || !term ? first : matchesQuery.length)
          }}
        />
      )}
      {open ? (
        <div
          id={listId.current}
          ref={pop}
          popover="manual"
          className="ab-sel-pop"
          {...hoverRowEvents}
          onClick={(event) => event.preventDefault()}
          role="listbox"
          aria-multiselectable={multipleValues ? true : undefined}
          aria-label={ariaLabel}
        >
          <i className="ab-hover-track" aria-hidden="true" />
          {items.length ? items : <div className="ab-sel-group">没有匹配的选项</div>}
        </div>
      ) : null}
    </div>
  )
}

function MultiSelect<T>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  value: T[]
  disabled?: boolean
  options: Choice<T>[]
  onChange: (value: T[]) => void
  ariaLabel?: string
}) {
  return (
    <Select
      value={value[0]}
      options={options}
      multipleValues={value}
      disabled={disabled}
      ariaLabel={ariaLabel}
      onChange={(entry) =>
        onChange(value.includes(entry) ? value.filter((item) => item !== entry) : [...value, entry])
      }
    />
  )
}

function Choices({ value, options, onChange }) {
  return <Select value={value} options={options} onChange={onChange} />
}

function FaceMapCard({ sources = [] }) {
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

function Range({
  value,
  min,
  max,
  step,
  onChange,
  fmt,
  ariaLabel,
}: {
  value: number
  min: number
  max: number
  step?: number
  onChange(value: number): void
  fmt?(value: number): ReactNode
  ariaLabel?: string
}) {
  const caption = React.useContext(RowCaption)
  const current = value ?? min
  const display = fmt ? fmt(current) : current
  const ratio = max > min ? Math.max(0, Math.min(1, (current - min) / (max - min))) : 0
  return (
    <div className="ab-range">
      <input
        type="range"
        aria-label={ariaLabel || caption}
        aria-valuetext={typeof display === 'string' ? display : undefined}
        style={{ '--ab-range-fill': ratio * 100 + '%' } as React.CSSProperties}
        min={min}
        max={max}
        step={step || 1}
        value={current}
        onChange={(e) => onChange(Number(e.target.value))}
        data-empty={(value ?? min ?? '') === '' || undefined}
      />
      <span className="val">{display}</span>
    </div>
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

function Seg<T>({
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

function Empty({ icon, text }: { icon?: ReactNode; text: ReactNode }) {
  return <EmptyState className="ab-empty" icon={icon} title={text} />
}

function ListArea({ value, onChange, placeholder, numbers, linesOnly = false }) {
  const parse = (t) =>
    t
      .split(linesOnly ? /\r?\n/ : numbers ? /[\n,，;；\s]+/ : /[\n,，;；]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  const [text, setText] = useState(value.join('\n'))

  useEffect(() => {
    if (parse(text).join('\n') !== value.join('\n')) setText(value.join('\n'))
  }, [value.join('\n')])
  return (
    <AreaControl
      className="ab-textarea"
      style={{ minHeight: 60 }}
      placeholder={placeholder}
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        onChange(parse(e.target.value))
      }}
      onBlur={() => setText(parse(text).join('\n'))}
      data-empty={(text ?? '') === '' || undefined}
    />
  )
}

export const FieldDefaults = React.createContext({})
export const FieldSaved = React.createContext({})

const FieldMenuIcon = ({ kind }: { kind: 'more' | 'json' | 'undo' | 'reset' }) => {
  if (kind === 'more') {
    return (
      <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
        <circle cx="5.5" cy="12" r="1.65" />
        <circle cx="12" cy="12" r="1.65" />
        <circle cx="18.5" cy="12" r="1.65" />
      </svg>
    )
  }
  if (kind === 'json') {
    return (
      <svg
        viewBox="0 0 24 24"
        width="15"
        height="15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <polyline points="8 7 3 12 8 17" />
        <polyline points="16 7 21 12 16 17" />
        <line x1="14" y1="5" x2="10" y2="19" />
      </svg>
    )
  }
  if (kind === 'undo') {
    return (
      <svg
        viewBox="0 0 24 24"
        width="15"
        height="15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M3 10a9 9 0 1 0 3-6.7L3 6" />
        <path d="M3 3v3h3" />
      </svg>
    )
  }
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l9.6-9.6a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L13 19" />
      <path d="M22 21H7" />
      <path d="m5 11 9 9" />
    </svg>
  )
}

export function ResetValue({
  label,
  disabled = false,
  onReset,
  children,
  modified = false,
  dirty = false,
  onUndo = undefined,
  value = undefined,
  secret = undefined,
  jsonType = undefined,
  onEditJson = undefined,
}: {
  label: string
  disabled?: boolean
  onReset?: () => void
  children?: ReactNode
  modified?: boolean
  dirty?: boolean
  onUndo?: () => void
  value?: unknown
  secret?: SecretField
  jsonType?: string
  onEditJson?: (next: unknown) => void
}) {
  const [mode, setMode] = useState(null as 'hover' | 'click' | null)
  const open = Boolean(mode)
  const menuWrapRef = useRef(null as HTMLDivElement | null)
  const menuRef = useRef(null)
  useAnchoredPopover(open, menuWrapRef, menuRef, true)
  const closeTimerRef = useRef(null as ReturnType<typeof setTimeout> | null)
  const canUndo = Boolean(onUndo && dirty)
  const canReset = Boolean(onReset && modified)
  const canEdit = Boolean(onEditJson)

  const cancelClose = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }
  const openOnHover = () => {
    if (disabled) return
    cancelClose()
    setMode((prev) => prev || 'hover')
  }
  const scheduleClose = () => {
    if (mode === 'click' && menuWrapRef.current?.contains(document.activeElement)) return
    cancelClose()
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null
      setMode(null)
    }, 150)
  }
  useEffect(() => () => cancelClose(), [])

  const closeFieldMenu = () => {
    cancelClose()
    setMode(null)
    const trigger = menuWrapRef.current?.querySelector('.ab-field-more') as HTMLButtonElement | null
    trigger?.focus({ preventScroll: true })
  }
  const handleEditJson = async () => {
    closeFieldMenu()
    if (!onEditJson) return
    const res = await editJsonDialog(label, value, secret, jsonType)
    const trigger = menuWrapRef.current?.querySelector('.ab-field-more') as HTMLButtonElement | null
    trigger?.focus({ preventScroll: true })
    if (res?.ok) onEditJson(res.value)
  }

  const Container = disabled ? 'fieldset' : 'div'
  return (
    <Container
      disabled={disabled || undefined}
      className={cx('ab-setting-actions', disabled && 'ab-schema-disabled')}
      data-dirty={canUndo ? '' : undefined}
      data-modified={modified ? '' : undefined}
    >
      {children}
      <div
        ref={menuWrapRef}
        className="ab-field-more-wrap"
        onMouseEnter={openOnHover}
        onMouseLeave={scheduleClose}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            cancelClose()
            setMode(null)
          }
        }}
        onKeyDown={(e) => {
          if (!open) return
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            closeFieldMenu()
          } else {
            moveMenuFocus(e, menuRef.current)
          }
        }}
      >
        <Button variant="plain"
          type="button"
          className={cx('ab-field-more', open && 'is-open')}
          title="配置项操作"
          aria-label={label + ' · 更多操作'}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => {
            cancelClose()
            setMode((prev) => prev === 'click' ? null : 'click')
          }}
        >
          <FieldMenuIcon kind="more" />
        </Button>
        {open && (
          <div ref={menuRef} popover="manual" className="ab-field-menu" role="menu">
            <Button variant="plain"
              type="button"
              role="menuitem"
              className="ab-field-menu-item"
              disabled={!canEdit}
              onClick={handleEditJson}
            >
              <FieldMenuIcon kind="json" />
              <span>编辑 JSON</span>
            </Button>
            <Button variant="plain"
              type="button"
              role="menuitem"
              className="ab-field-menu-item"
              disabled={!canUndo}
              onClick={() => {
                closeFieldMenu()
                onUndo?.()
              }}
            >
              <FieldMenuIcon kind="undo" />
              <span>撤销更改</span>
            </Button>
            <Button variant="plain"
              type="button"
              role="menuitem"
              className="ab-field-menu-item"
              disabled={!canReset}
              onClick={() => {
                closeFieldMenu()
                onReset?.()
              }}
            >
              <FieldMenuIcon kind="reset" />
              <span>恢复默认值</span>
            </Button>
          </div>
        )}
      </div>
    </Container>
  )
}

export function BoundField({ path, draft, setDraft, children }) {
  const caption = React.useContext(RowCaption)
  const defaults = React.useContext(FieldDefaults)
  const saved = React.useContext(FieldSaved)
  const defaultValue = getPath(defaults, path)
  const savedValue = getPath(saved, path)
  const currentValue = getPath(draft, path)
  const hasDefault = defaultValue !== undefined
  const hasSaved = savedValue !== undefined || getPath(saved, path + 'Set') !== undefined
  const hasBaseline = hasSaved || hasDefault
  if (!hasBaseline) return children
  const reset = () =>
    setDraft(
      setPath(
        draft,
        path,
        getPath(draft, path + 'Set') === true && defaultValue === ''
          ? null
          : structuredClone(defaultValue),
      ),
    )
  const undo = () =>
    setDraft(
      setPath(
        draft,
        path,
        savedValue !== undefined
          ? structuredClone(savedValue)
          : hasDefault
            ? structuredClone(defaultValue)
            : undefined,
      ),
    )
  const effectiveCurrent = currentValue === undefined && hasDefault ? defaultValue : currentValue
  const effectiveSaved = savedValue === undefined && hasDefault ? defaultValue : savedValue
  const isDirty = hasBaseline && !settingsEqual(effectiveCurrent, effectiveSaved)
  const isModified =
    hasDefault &&
    (getPath(draft, path + 'Set') === true || !settingsEqual(effectiveCurrent, defaultValue))
  return (
    <ResetValue
      label={caption || path}
      value={currentValue}
      jsonType={defaultValue == null ? undefined : Array.isArray(defaultValue) ? 'array' : typeof defaultValue}
      secret={
        typeof getPath(draft, path + 'Set') === 'boolean'
          ? { source: { path }, saved: getPath(draft, path + 'Set') }
          : undefined
      }
      onEditJson={(next) => setDraft(setPath(draft, path, next))}
      onUndo={hasBaseline ? undo : undefined}
      dirty={isDirty}
      onReset={hasDefault ? reset : undefined}
      modified={isModified}
    >
      {children}
    </ResetValue>
  )
}

function FieldInput({ as: Input = FieldControl, path, ...props }: any) {
  const caption = React.useContext(RowCaption)
  return <Input {...props} aria-label={props['aria-label'] || caption || path} />
}

function useField(draft, setDraft): any {
  const controls = {
    sw: (path, extra) => (
      <Switch
        on={!!getPath(draft, path)}
        onChange={(v) => setDraft(setPath(draft, path, v))}
        {...(extra || {})}
      />
    ),
    text: (path, props) =>
      props?.type === 'password' ? (
        <FieldInput
          as={PasswordInput}
          path={path}
          id={props.id}
          className={cx('ab-input', props.size)}
          source={{ path }}
          saved={getPath(draft, path + 'Set')}
          value={getPath(draft, path)}
          aria-label={props['aria-label']}
          placeholder={props.placeholder}
          onValue={(v) => setDraft((current) => setPath(current, path, v))}
        />
      ) : (
        <LinkInput value={getPath(draft, path)} label={props?.['aria-label']}>
          <FieldInput
            path={path}
            aria-label={props?.['aria-label']}
            id={props?.id}
            className={cx('ab-input', props && props.size)}
            value={getPath(draft, path) ?? ''}
            placeholder={props && props.placeholder}
            type={(props && props.type) || 'text'}
            onChange={(e) => setDraft(setPath(draft, path, e.target.value))}
            data-empty={(getPath(draft, path) ?? '') === '' || undefined}
          />
        </LinkInput>
      ),
    area: (path, props) => (
      <FieldInput
        as={AreaControl}
        path={path}
        aria-label={props?.['aria-label']}
        className={cx('ab-input', props && props.size)}
        rows={(props && props.rows) || 3}
        spellCheck={false}
        style={{
          fontSize: 12,
          lineHeight: 1.5,
          resize: 'vertical',
        }}
        value={getPath(draft, path) ?? ''}
        placeholder={props && props.placeholder}
        onChange={(e) => setDraft(setPath(draft, path, e.target.value))}
        data-empty={(getPath(draft, path) ?? '') === '' || undefined}
      />
    ),
    num: (path, props) => (
      <FieldInput
        path={path}
        aria-label={props?.['aria-label']}
        className="ab-input sm"
        type="number"
        min={props && props.min}
        max={props && props.max}
        step={(props && props.step) || 1}
        value={getPath(draft, path) ?? ''}
        onChange={(e) =>
          setDraft(setPath(draft, path, e.target.value === '' ? '' : Number(e.target.value)))
        }
        data-empty={(getPath(draft, path) ?? '') === '' || undefined}
      />
    ),
    percent: (path) => (
      <Range
        min={0}
        max={100}
        value={pct(getPath(draft, path))}
        onChange={(v) => setDraft(setPath(draft, path, v / 100))}
        fmt={(v) => v + '%'}
      />
    ),
    range: (path, min, max, step, fmt) => (
      <Range
        min={min}
        max={max}
        step={step}
        value={getPath(draft, path)}
        onChange={(v) => setDraft(setPath(draft, path, v))}
        fmt={fmt}
      />
    ),
    list: (path, props) => (
      <ListArea
        value={getPath(draft, path) || []}
        placeholder={props && props.placeholder}
        numbers={props && props.numbers}
        linesOnly={props?.linesOnly}
        onChange={(v) => setDraft(setPath(draft, path, v))}
      />
    ),
    select: (path, options, props) => (
      <Select
        value={getPath(draft, path) ?? ''}
        options={options}
        onChange={(v) => setDraft(setPath(draft, path, v))}
        {...(props || {})}
      />
    ),
    choices: (path, options) => (
      <Choices
        value={getPath(draft, path)}
        options={options}
        onChange={(v) => setDraft(setPath(draft, path, v))}
      />
    ),
  }
  return Object.fromEntries(
    Object.entries(controls).map(([name, render]) => [
      name,
      (path, ...args) => (
        <BoundField path={path} draft={draft} setDraft={setDraft}>
          {Reflect.apply(render, undefined, [path, ...args])}
        </BoundField>
      ),
    ]),
  )
}

function Fold({ title, summary = null, icon, children, defaultOpen = true, right = null }) {
  const [open, setOpen] = useState(!!defaultOpen)
  return (
    <div className="ab-card">
      <FoldHeading
        title={title}
        icon={icon}
        summary={summary}
        right={right}
        open={open}
        toggle={() => setOpen((v) => !v)}
      />
      {open ? <div style={{ marginTop: 12 }}>{children}</div> : null}
    </div>
  )
}

function usePersisted(key, initial, override?: typeof initial) {
  const full = 'aurabot.pref.' + key
  const [v, setV] = useState(() => {
    if (override !== undefined) return override
    try {
      const raw = localStorage.getItem(full)
      if (raw === null) return initial
      const parsed = JSON.parse(raw)

      return typeof parsed === typeof initial ? parsed : initial
    } catch (e) {
      return initial
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(full, JSON.stringify(v))
    } catch (e) {}
  }, [v])
  return [v, setV]
}

export {
  cx,
  CSS,
  useStyle,
  Switch,
  Row,
  Card,
  Btn,
  nextSelectId,
  MultiSelect,
  Select,
  Choices,
  FaceMapCard,
  Range,
  Seg,
  Empty,
  ListArea,
  useField,
  Fold,
  usePersisted,
}
