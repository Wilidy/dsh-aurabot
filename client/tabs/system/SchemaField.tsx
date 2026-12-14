import { LinkInput } from '../../core/ui/LinkInput.tsx'
import { PasswordInput } from '../../core/ui/PasswordInput.tsx'
import { SchemaPath, PickerScope } from './SchemaPath.tsx'
import { post } from '../../core/api/api.ts'
import type { DynamicOptions } from '../../../src/core/config/shape/schema.ts'
import React from '../../core/ui/react.ts'
import { accountName, isAccountEnabled } from '../../core/ui/bot-account.ts'
import { RegexTools } from '../../../packages/modules/outbound-filter/web/client.ts'
import { Btn, ResetValue, Row, MultiSelect, Select, Switch } from '../../core/ui/ui.ts'
import { settingsEqual } from '../../core/ui/settings-equal.ts'
import { fieldVisible, findMissingRequiredFields, isFieldValueEmpty } from './required-fields.ts'

export { fieldVisible, findMissingRequiredFields, isFieldValueEmpty }

interface Field {
  dynamic?: DynamicOptions & { source: string }
  key: string
  type: string
  label?: string
  branches?: Field[]
  flags?: Record<string, number>
  literal?: unknown
  collapsed?: boolean
  disabled?: boolean
  required?: boolean
  role?: string
  rows?: [number, number]
  hint?: string
  placeholder?: string
  min?: number
  max?: number
  step?: number
  default?: unknown
  options?: (string | { value: string | number | boolean; label?: string; disabled?: boolean })[]
  item?: Field
  fields?: Field[]
  visibleWhen?: string
  hidden?: boolean
}
interface Props {
  siblings?: object
  field: Field
  accounts?: {
    id: string
    platform: string
    selfId?: string
    appId?: string
    nickname?: string
    enabled?: boolean
  }[]
  value: unknown
  onChange: (value: unknown) => void
  moduleId?: string
  instanceId?: string
  botScope?: string
  stepKey?: string | number | null
  saved?: boolean
  savedValue?: unknown
  onUndo?: () => void
  modifiedOverride?: boolean
  onReset?: () => void
}

function initial(field: Field): unknown {
  if (field.default !== undefined) return structuredClone(field.default)
  if (field.type === 'dict') return {}
  if (field.type === 'bitset') return 0
  if (field.type === 'constant') return field.literal
  if (field.type === 'tuple') return field.branches.map(initial)
  if (field.type === 'variant') return field.branches?.length ? initial(field.branches[0]) : ''
  if (field.item) return []
  if (field.fields) return Object.fromEntries(field.fields.map((f) => [f.key, initial(f)]))
  if (field.type === 'boolean' || field.type === 'switch') return false
  if (field.type === 'number') return field.min ?? 0
  if (field.type === 'select') {
    const option = field.options?.[0]
    return typeof option === 'string' ? option : (option?.value ?? '')
  }
  return ''
}

export function SchemaField({
  field,
  value,
  onChange,
  saved = false,
  savedValue = undefined,
  onUndo = undefined,
  accounts = [],
  moduleId,
  instanceId,
  botScope,
  stepKey,
  siblings,
  modifiedOverride = undefined,
  onReset = undefined,
}: Props) {
  const parent = React.useContext(PickerScope)
  const scope = moduleId
    ? { id: moduleId, instance: instanceId, trail: [field.key] }
    : parent && { ...parent, trail: [...parent.trail, stepKey === undefined ? field.key : stepKey] }
  const secretSource =
    field.type === 'password' || field.key === 'video.custom.headers'
      ? scope
        ? { module: scope.id, instance: scope.instance, key: field.key, botScope }
        : { path: field.key }
      : undefined
  const reset = () => (onReset ? onReset() : onChange(saved ? null : initial(field)))
  const hasSavedBaseline = savedValue !== undefined || onUndo !== undefined
  const defaultVal = field.default ?? initial(field)
  const effectiveValue = value === undefined ? defaultVal : value
  const effectiveSaved = savedValue === undefined ? defaultVal : savedValue
  const isDirty = hasSavedBaseline && !settingsEqual(effectiveValue, effectiveSaved)
  const undo =
    onUndo || (savedValue !== undefined ? () => onChange(structuredClone(savedValue)) : undefined)
  const control = (
    <ResetValue
      disabled={field.disabled}
      label={field.label || field.key}
      value={value}
      secret={secretSource && { source: secretSource, saved }}
      onEditJson={(next) => onChange(next)}
      onUndo={undo}
      dirty={isDirty}
      onReset={reset}
      modified={
        modifiedOverride !== undefined
          ? modifiedOverride
          : saved || (value !== undefined && !settingsEqual(effectiveValue, defaultVal))
      }
    >
      <FieldInput
        secretSource={secretSource}
        siblings={siblings}
        field={field}
        value={value}
        onChange={onChange}
        saved={saved}
        accounts={accounts}
      />
    </ResetValue>
  )
  const content = field.collapsed ? (
    <details className="ab-schema-fold">
      <summary>{field.label || field.key}</summary>
      {control}
    </details>
  ) : (
    control
  )
  return <PickerScope.Provider value={scope}>{content}</PickerScope.Provider>
}

function DynamicSelect({
  field,
  value,
  onChange,
  draft,
}: Props & { draft: Record<string, unknown> }) {
  const [options, setOptions] = React.useState([])
  const [loading, setLoading] = React.useState(false)
  const [message, setMessage] = React.useState('')
  const request = React.useRef(0)
  const { source, refresh, allowCustom } = field.dynamic || field.item.dynamic
  async function load() {
    const version = ++request.current
    setLoading(true)
    setMessage('')
    const result = await post('/modules/schema-options', { source, draft })
    if (request.current !== version) return
    const choices = result.ok && Array.isArray(result.options) ? result.options : []
    setOptions(choices)
    if (!result.ok) setMessage(result.message || '获取候选项失败')
    else if (!choices.length) setMessage('没有可用的候选项')
    else if (refresh) setMessage('已获取 ' + choices.length + ' 个候选项')
    setLoading(false)
  }
  React.useEffect(() => {
    if (!refresh) void load()
    return () => {
      request.current++
    }
  }, [])
  if (field.item?.dynamic) {
    const selected = Array.isArray(value) ? value : []
    return (
      <div>
        {options.map((option) => (
          <label key={option.value} style={{ display: 'block', paddingBlock: 4 }}>
            <input
              type="checkbox"
              checked={selected.includes(option.value)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...selected, option.value]
                    : selected.filter((x) => x !== option.value),
                )
              }
            />
            {option.label}
          </label>
        ))}
        {message && <small role="status">{message}</small>}
        <Btn small disabled={loading} onClick={load}>
          刷新候选项
        </Btn>
      </div>
    )
  }
  const current = value ?? field.default
  const choices =
    current != null && current !== '' && !options.some((o) => o.value === current)
      ? [{ value: current, label: String(current) }, ...options]
      : options
  return (
    <div className="ab-schema-dynamic">
      <div className="ab-flex">
        <Select
          ariaLabel={field.label || field.key}
          value={current}
          options={choices}
          onOpen={!refresh && !loading ? load : undefined}
          onChange={onChange}
          customOption={
            allowCustom ? (text) => ({ value: text, label: '使用「' + text + '」' }) : undefined
          }
        />
        {refresh && (
          <Btn small disabled={loading} onClick={load}>
            {loading ? '获取中…' : refresh}
          </Btn>
        )}
      </div>
      {message && <small role="status">{message}</small>}
    </div>
  )
}

function FieldInput({
  field,
  value,
  onChange,
  saved,
  accounts,
  siblings,
  secretSource,
}: Props & { secretSource?: object }) {
  const scope = React.useContext(PickerScope)
  const label = field.label || field.key
  let input
  if (field.item?.dynamic && field.role === 'checkbox')
    return <DynamicSelect field={field} draft={{}} value={value} onChange={onChange} />
  if (field.dynamic) {
    const draft = Object.fromEntries(
      (field.dynamic.dependencies || []).map((key) => [key, siblings?.[key]]),
    )
    return (
      <DynamicSelect
        key={JSON.stringify([field.dynamic.source, draft])}
        field={field}
        draft={draft}
        value={value}
        onChange={onChange}
      />
    )
  }
  if (secretSource) {
    const composite = field.fields || field.item
    return (
      <PasswordInput
        source={secretSource}
        saved={saved}
        value={value}
        onValue={onChange}
        className="ab-input"
        aria-label={label}
        placeholder={field.placeholder}
        required={!scope && field.required}
        multiline={field.role === 'textarea'}
        renderEditor={
          composite
            ? (current, change) => (
                <FieldInput
                  field={{ ...field, type: field.fields ? 'object' : 'array' }}
                  value={current}
                  onChange={change}
                  accounts={accounts}
                  saved={false}
                />
              )
            : undefined
        }
      />
    )
  }
  if (field.type === 'path') return <SchemaPath field={field} value={value} onChange={onChange} />
  if (field.type === 'constant') return <span>{String(field.literal)}</span>
  if (field.type === 'variant')
    return <Variant field={field} value={value} onChange={onChange} accounts={accounts} />
  if (field.type === 'tuple') {
    const tuple = Array.isArray(value) ? value : (initial(field) as unknown[])
    return (
      <div className="ab-flex">
        {field.branches.map((f, i) => (
          <SchemaField
            key={i}
            stepKey={i}
            field={f}
            accounts={accounts}
            value={tuple[i]}
            onChange={(v) => onChange(tuple.map((old, j) => (i === j ? v : old)))}
          />
        ))}
      </div>
    )
  }
  if (field.type === 'dict') {
    const pairs = Object.entries(value || {})
    return (
      <div className={field.role === 'table' ? 'ab-schema-dict-table' : 'ab-schema-list'}>
        {pairs.map(([k, v], i) => (
          <div className="ab-flex" key={k}>
            <input
              className="ab-input"
              aria-label="键"
              defaultValue={k}
              onBlur={(e) => {
                const key = e.target.value
                if (
                  !key ||
                  Object.hasOwn(Object(value), key) ||
                  ['constructor', '__proto__', 'prototype'].includes(key)
                ) {
                  e.target.value = k
                  return
                }
                onChange(Object.fromEntries(pairs.map((entry, j) => (i === j ? [key, v] : entry))))
              }}
            />
            <SchemaField
              stepKey={null}
              field={field.item}
              accounts={accounts}
              value={v}
              onChange={(next) => onChange({ ...Object(value), [k]: next })}
            />
            <Btn
              small
              onClick={() => onChange(Object.fromEntries(pairs.filter(([name]) => name !== k)))}
            >
              移除
            </Btn>
          </div>
        ))}
        <Btn
          small
          onClick={() => {
            let i = 1
            while (Object.hasOwn(Object(value), 'key' + i)) i++
            onChange({ ...Object(value), ['key' + i]: initial(field.item) })
          }}
        >
          添加属性
        </Btn>
      </div>
    )
  }
  if (field.flags || (field.item?.options && ['checkbox', 'select'].includes(field.role))) {
    const flags = field.flags
    const choices = flags
      ? Object.entries(flags).map(([label, value]) => ({ label, value }))
      : field.item.options.map((o) =>
          typeof o === 'string'
            ? { label: o, value: o }
            : { ...o, label: o.label ?? String(o.value) },
        )
    const selected = flags
      ? choices
          .filter((c) => (Number(value) & Number(c.value)) === Number(c.value))
          .map((c) => c.value)
      : Array.isArray(value)
        ? value
        : []
    const update = (list) => onChange(flags ? list.reduce((n, v) => n | Number(v), 0) : list)
    return <MultiSelect ariaLabel={label} value={selected} options={choices} onChange={update} />
  }
  if (field.item) {
    const item = field.item
    const rows = Array.isArray(value) ? value : []
    if (field.role === 'table' && !item.fields) {
      return (
        <div className="ab-schema-table">
          <table className="ab-table">
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>
                  <td>
                    <SchemaField
                      stepKey={null}
                      accounts={accounts}
                      field={item}
                      value={row}
                      onChange={(v) => onChange(rows.map((old, j) => (i === j ? v : old)))}
                    />
                  </td>
                  <td>
                    <Btn small onClick={() => onChange(rows.filter((_, j) => i !== j))}>
                      移除
                    </Btn>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Btn small onClick={() => onChange([...rows, initial(item)])}>
            添加一项
          </Btn>
        </div>
      )
    }
    if (field.role === 'table' && item.fields) {
      const columns = item.fields.filter((column) => !column.hidden)
      const renderRow = (row, index) => {
        const data = row && typeof row === 'object' ? row : {}
        const cells = columns.map((column) => {
          const update = (next) =>
            onChange(
              rows.map((value, i) => (i === index ? { ...data, [column.key]: next } : value)),
            )
          return (
            <td key={column.key}>
              {fieldVisible(column, data) && (
                <PickerScope.Provider value={{ ...scope, trail: [...(scope?.trail || []), null] }}>
                  <SchemaField
                    siblings={data}
                    accounts={accounts}
                    field={column}
                    value={data[column.key]}
                    onChange={update}
                  />
                </PickerScope.Provider>
              )}
            </td>
          )
        })
        return (
          <tr key={index}>
            {cells}
            <td>
              <Btn small onClick={() => onChange(rows.filter((_, i) => i !== index))}>
                移除
              </Btn>
            </td>
          </tr>
        )
      }
      return (
        <div className="ab-schema-table">
          <table className="ab-table">
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column.key}>{column.label || column.key}</th>
                ))}
                <th>操作</th>
              </tr>
            </thead>
            <tbody>{rows.map(renderRow)}</tbody>
          </table>
          <Btn small onClick={() => onChange([...rows, initial(item)])}>
            添加一项
          </Btn>
        </div>
      )
    }
    input = (
      <div className="ab-schema-list">
        {field.role === 'regex' && (
          <RegexTools patterns={rows} append={(rule) => onChange([...rows, rule])} />
        )}
        {rows.map((row, index) => (
          <div key={index} className="ab-schema-item">
            <SchemaField
              stepKey={null}
              accounts={accounts}
              field={{
                ...item,
                default:
                  Array.isArray(field.default) && index < field.default.length
                    ? field.default[index]
                    : item.default,
                label: (item.label || label) + ' · ' + (index + 1),
              }}
              value={row}
              onChange={(next) =>
                onChange(rows.map((previous, i) => (i === index ? next : previous)))
              }
            />
            <button
              type="button"
              className="ab-schema-remove"
              title="移除此项"
              aria-label={'移除' + label + '第 ' + (index + 1) + ' 项'}
              onClick={() => onChange(rows.filter((_, i) => i !== index))}
            >
              ×
            </button>
          </div>
        ))}
        <Btn small onClick={() => onChange([...rows, initial(item)])}>
          ＋ 添加一项
        </Btn>
      </div>
    )
  } else if (field.fields) {
    const data = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    input = (
      <div className="ab-schema-object">
        {field.fields
          .filter((s) => fieldVisible(s, data))
          .map((s) => (
            <Row key={s.key} label={s.label || s.key}>
              <SchemaField
                accounts={accounts}
                field={s}
                siblings={data}
                value={data[s.key] ?? s.default}
                onChange={(next) => onChange({ ...data, [s.key]: next })}
              />
            </Row>
          ))}
      </div>
    )
  } else if (field.type === 'switch' || field.type === 'boolean') {
    input = <Switch on={value === true} onChange={onChange} title={label} />
  } else if (field.role === 'qq-bot') {
    const rows = accounts.filter((row) => row.platform === 'qq' && isAccountEnabled(row))
    const options = rows.map((row) => ({
      value: row.id,
      label:
        accountName(row, rows) +
        (row.selfId && (!row.appId || row.nickname) ? ' · ' + (row.appId || row.selfId) : ''),
    }))
    if (value && !options.some((option) => option.value === value))
      options.push({ value: String(value), label: String(value) + '（当前不可用）' })
    input = (
      <Select
        value={value || ''}
        onChange={onChange}
        options={[{ value: '', label: '自动（唯一 QQ 账号）' }, ...options]}
      />
    )
  } else if (field.type === 'select') {
    const options = (field.options || []).map((o) =>
      typeof o === 'string' ? { value: o, label: o } : { ...o, label: o.label ?? String(o.value) },
    )
    input = (
      <Select
        ariaLabel={label}
        value={value ?? initial(field)}
        options={options}
        onChange={onChange}
      />
    )
  } else {
    const number = field.type === 'number'
    const Control = field.type === 'textarea' ? 'textarea' : 'input'
    input = (
      <Control
        data-empty={value == null || value === '' || undefined}
        className={Control === 'textarea' ? 'ab-textarea wide' : 'ab-input'}
        rows={Control === 'textarea' ? field.rows?.[0] : undefined}
        style={
          Control === 'textarea' && field.rows
            ? {
                fieldSizing: 'content',
                lineHeight: '1.5em',
                paddingBlock: '6px',
                minHeight: 'calc(' + field.rows[0] * 1.5 + 'em + 14px)',
                maxHeight: 'calc(' + field.rows[1] * 1.5 + 'em + 14px)',
                overflowY: 'auto',
                resize: 'none',
                boxSizing: 'border-box',
              }
            : undefined
        }
        aria-label={label}
        required={scope ? undefined : field.required}
        type={
          number
            ? field.role === 'slider'
              ? 'range'
              : 'number'
            : field.type === 'date' || field.role === 'datetime'
              ? 'datetime-local'
              : ['time', 'date', 'color'].includes(field.role)
                ? field.role
                : 'text'
        }
        value={
          field.type === 'date' && value && Number.isFinite(Date.parse(String(value)))
            ? localDateTime(new Date(String(value)))
            : String(value ?? '')
        }
        min={field.min}
        max={field.max}
        step={field.step}
        placeholder={field.placeholder}
        onChange={(e) =>
          onChange(
            number && e.target.value !== ''
              ? Number(e.target.value)
              : field.type === 'date' && e.target.value
                ? new Date(e.target.value).toISOString()
                : e.target.value,
          )
        }
      />
    )
    if (
      (field.type === 'text' || field.type === 'string' || field.role === 'link') &&
      !['color', 'date', 'time', 'datetime', 'secret'].includes(field.role)
    ) {
      return (
        <LinkInput value={value} label={label}>
          {input}
        </LinkInput>
      )
    }
  }
  return input
}

function localDateTime(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}

function matches(field: Field, value: unknown): boolean {
  if (field.type === 'constant') return value === field.literal
  if (field.fields)
    return (
      !!value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      field.fields.every((f) => f.type !== 'constant' || value[f.key] === f.literal)
    )
  if (field.type === 'dict') return !!value && typeof value === 'object' && !Array.isArray(value)
  if (field.item || field.type === 'tuple') return Array.isArray(value)
  if (field.type === 'boolean' || field.type === 'number') return typeof value === field.type
  return typeof value === 'string'
}
function Variant({ field, value, onChange, accounts }: Props) {
  const branches = field.branches || []
  const [chosen, setChosen] = React.useState(-1)
  const index =
    branches[chosen] && matches(branches[chosen], value)
      ? chosen
      : Math.max(
          0,
          branches.findIndex((f) => matches(f, value)),
        )
  const branch = branches[index]
  if (branches.length === 1)
    return (
      <SchemaField
        stepKey={0}
        accounts={accounts}
        field={branch}
        value={value}
        onChange={onChange}
      />
    )
  return (
    branch && (
      <div className="ab-schema-list">
        <Select
          ariaLabel={field.label || '选择类型'}
          value={index}
          options={branches.map((f, i) => ({
            value: i,
            label: f.label || String(f.literal ?? f.type),
            disabled: f.disabled,
          }))}
          onChange={(next) => {
            setChosen(next)
            onChange(initial(branches[next]))
          }}
        />
        {branch.type !== 'constant' && (
          <SchemaField
            stepKey={index}
            accounts={accounts}
            field={branch}
            value={value}
            onChange={onChange}
          />
        )}
      </div>
    )
  )
}
