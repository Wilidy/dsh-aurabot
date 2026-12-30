import { Button } from '../../openaffectui/ui/Button'
import { Surface } from '../../openaffectui/ui/Surface'
import { EmptyState } from '../../affectui/EmptyState.tsx'
import { SquishSwitch } from '../../react-bits/SquishSwitch'
import type { ReactNode } from 'react'
import React, { useState, useEffect, useRef } from './react.ts'
import { AreaControl } from '../../openaffectui/ui/FieldControl.tsx'
import { AutoHeight } from './AutoHeight.tsx'
import { useDisclosure } from './Disclosure.tsx'
import { CSS } from './base-styles.ts'

export const cx = (...a) => a.filter(Boolean).join(' ')
export const RowCaption = React.createContext(undefined)

export function useStyle() {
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

export function Switch({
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

export function Row({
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

function FoldSection({ title, icon, defaultOpen, summary = null, right, children }) {
  const { open, body, mounted, change } = useDisclosure(defaultOpen)
  const id = React.useId()
  return <>
    <div className="ab-fold-heading">
      <h3>
        <Button variant="plain" type="button" className="ab-fold-trigger"
          aria-expanded={open} aria-controls={id} onClick={() => change(!open, body.current)}>
          {icon || null}
          <span>{title}</span>
          {summary ? <small>{summary}</small> : null}
          <i aria-hidden />
        </Button>
      </h3>
      {right || null}
    </div>
    <div className="ab-fold-body" id={id} ref={body} aria-hidden={!open} inert={!open}>
      <div className="ab-fold-clip">{mounted && <AutoHeight>{children}</AutoHeight>}</div>
    </div>
  </>
}

export function Card({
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
  const content = <>
    {desc ? <p className="ab-desc">{desc}</p> : null}
    {children}
  </>
  return (
    <Surface className={cx('ab-card', className)}>
      {collapsible && title ? (
        <FoldSection title={title} icon={icon} right={right} defaultOpen={defaultOpen}>
          {content}
        </FoldSection>
      ) : <>
        {title ? (
          <div className="ab-flex" style={{ marginBottom: desc ? 0 : 10 }}>
            <h3>{icon || null}{title}</h3>
            <div className="ab-spacer" />
            {right || null}
          </div>
        ) : null}
        {content}
      </>}
    </Surface>
  )
}

export function Btn({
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

export function Range({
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

export function Empty({ icon, text }: { icon?: ReactNode; text: ReactNode }) {
  return <EmptyState className="ab-empty" icon={icon} title={text} />
}

export function ListArea({ value, onChange, placeholder, numbers, linesOnly = false }) {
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

export function Fold({ title, summary = null, icon, children, defaultOpen = true, right = null }) {
  return (
    <div className="ab-card">
      <FoldSection title={title} icon={icon} summary={summary} right={right} defaultOpen={defaultOpen}>
        <div style={{ marginTop: 12 }}>{children}</div>
      </FoldSection>
    </div>
  )
}

export function usePersisted(key, initial, override?: typeof initial) {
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
