import { Button } from '../../openaffectui/ui/Button'
import { LinkInput } from './LinkInput.tsx'
import { PasswordInput } from './PasswordInput.tsx'
import type { ReactNode } from 'react'
import React, { useState, useEffect, useRef } from './react.ts'
import { AreaControl, FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import type { SecretField } from '../api/secret.ts'
import { editJsonDialog } from './dialog.ts'
import { getPath, pct, setPath } from './format.ts'
import { settingsEqual } from './settings-equal.ts'
import { moveMenuFocus } from './menu-focus.ts'
import { cx, RowCaption, Switch, Range, ListArea } from './ControlLayout.tsx'
import { useAnchoredPopover, Select, Choices } from './Select.tsx'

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

export function useField(draft, setDraft): any {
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
