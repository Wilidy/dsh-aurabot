import { Button } from '../../openaffectui/ui/Button'
import React, { useState, useEffect, useRef } from './react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { hoverRowEvents } from './panel-motion.ts'
import { cx, RowCaption } from './ControlLayout.tsx'

export let nextSelectId = 0

export interface Choice<T> {
  disabled?: boolean
  value: T
  label: string
  optionLabel?: string
  desc?: string
  group?: string
}

export function useAnchoredPopover(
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

export function Select<T>({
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

export function MultiSelect<T>({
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

export function Choices({ value, options, onChange }) {
  return <Select value={value} options={options} onChange={onChange} />
}
