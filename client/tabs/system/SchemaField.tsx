import { TargetPicker } from './TargetPicker.tsx'
import { FilterRule } from './FilterRule.tsx'
import { PasswordInput } from '../../core/ui/PasswordInput.tsx'
import { SchemaPath, PickerScope } from './SchemaPath.tsx'
import React from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { RegexTools } from '../../../packages/modules/outbound-filter/web/client.ts'
import { Btn, ResetValue, Row, MultiSelect, Select } from '../../core/ui/ui.ts'
import { settingsEqual } from '../../core/ui/settings-equal.ts'
import { fieldVisible, findMissingRequiredFields, isFieldValueEmpty } from './required-fields.ts'
import { type Props, initial, matches } from './schema-values.ts'
import { DynamicSelect, ScalarInput } from './SchemaInputs.tsx'

export { fieldVisible, findMissingRequiredFields, isFieldValueEmpty }

export function SchemaField({
  tableCell = false,
  field,
  value,
  onChange,
  saved = false,
  savedValue = undefined,
  onUndo = undefined,
  accounts = [],
  moduleId,
  instanceId,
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
        ? { module: scope.id, instance: scope.instance, key: field.key }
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
  const input = (
    <FieldInput
      secretSource={secretSource}
      siblings={siblings}
      field={field}
      value={value}
      onChange={onChange}
      saved={saved}
      accounts={accounts}
    />
  )
  const control = tableCell ? (
    field.disabled ? <fieldset disabled className="ab-schema-disabled">{input}</fieldset> : input
  ) : (
    <ResetValue
      disabled={field.disabled}
      label={field.label || field.key}
      value={value}
      jsonType={field.dynamic || field.role === 'filter-rule' ? undefined :
        field.type === 'text' && typeof (field.default ?? savedValue) === 'string' ? 'string' : field.type}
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
      {input}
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

function SchemaTable({ field, accounts, rows, onChange }: Omit<Props, 'value'> & { rows: unknown[] }) {
  const scope = React.useContext(PickerScope)
  const item = field.item
  const columns = item.fields?.filter((column) => !column.hidden)
  const label = field.label || field.key
  const fixed = field.min !== undefined && field.min === field.max
  const rowScope = scope && { ...scope, trail: [...scope.trail, null] }
  const replace = (index: number, next: unknown) =>
    onChange(rows.map((row, i) => (i === index ? next : row)))
  const [order, setOrder] = React.useState([] as number[])
  const offset = order.reduce((max, key) => Math.max(max, key + 1), 0)
  const keys = rows.map((_, index) => order[index] ?? offset + index)
  const remove = (index: number) => {
    setOrder(keys.filter((_, i) => i !== index))
    onChange(rows.filter((_, i) => i !== index))
  }
  const move = (from: number, to: number) => {
    const next = rows.slice()
    keys.splice(to, 0, ...keys.splice(from, 1))
    setOrder(keys)
    next.splice(to, 0, ...next.splice(from, 1))
    onChange(next)
  }
  return (
    <div className="ab-schema-table">
      {!fixed && (
        <Button variant="plain"
          type="button"
          className="ab-btn sm ab-schema-add"
          disabled={field.max !== undefined && rows.length >= field.max}
          onClick={() => onChange([...rows, initial(item)])}
        >
          添加行
        </Button>
      )}
      {rows.length > 0 && (
        <div className="ab-schema-scroll">
          <table
            className="ab-table"
            aria-label={label}
            style={{ minWidth: `var(--ab-table-min, ${(columns?.length ?? 1) * 140 + 100}px)` }}
          >
            <colgroup>
              {columns ? columns.map((column) => <col key={column.key} />) : <col />}
              <col className="ab-schema-actions-col" />
            </colgroup>
            {columns && (
              <thead>
                <tr>
                  {columns.map((column) => (
                    <th scope="col" key={column.key} title={column.hint}>
                      {column.label || column.key}
                    </th>
                  ))}
                  <th scope="col">操作</th>
                </tr>
              </thead>
            )}
            <tbody>
              {rows.map((row, index) => {
                const data = row && typeof row === 'object' ? row : {}
                return (
                  <tr key={keys[index]}>
                    {columns ? columns.map((column) => (
                      <td key={column.key} data-label={column.label || column.key}>
                        {fieldVisible(column, data) && (
                          <PickerScope.Provider value={rowScope}>
                            <SchemaField
                              tableCell
                              siblings={data}
                              accounts={accounts}
                              field={column}
                              value={data[column.key]}
                              onChange={(next) => replace(index, { ...data, [column.key]: next })}
                            />
                          </PickerScope.Provider>
                        )}
                      </td>
                    )) : (
                      <td>
                        <SchemaField
                          tableCell
                          stepKey={null}
                          accounts={accounts}
                          field={item}
                          value={row}
                          onChange={(next) => replace(index, next)}
                        />
                      </td>
                    )}
                    <td>
                      <div className="ab-schema-actions">
                        <Button variant="plain" type="button" title="上移" aria-label={`上移第 ${index + 1} 行`}
                          disabled={index === 0} onClick={() => move(index, index - 1)}>
                          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 14V2m-5 5 5-5 5 5" /></svg>
                        </Button>
                        <Button variant="plain" type="button" title="下移" aria-label={`下移第 ${index + 1} 行`}
                          disabled={index === rows.length - 1} onClick={() => move(index, index + 1)}>
                          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12m-5-5 5 5 5-5" /></svg>
                        </Button>
                        {!fixed && (
                          <Button variant="plain" type="button" className="ab-schema-delete" title="删除" aria-label={`删除第 ${index + 1} 行`}
                            disabled={rows.length <= (field.min ?? 0)}
                            onClick={() => remove(index)}>
                            <svg viewBox="0 0 16 16" aria-hidden="true">
                              <path d="M2 4h12M6 4V2h4v2M4 4l.6 10h6.8L12 4M7 7v4m2-4v4" />
                            </svg>
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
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
  if (field.role === 'filter-rule') return <FilterRule value={value} onChange={onChange} />
  if (field.dynamic?.source === 'aurabot.bot' || field.dynamic?.source === 'aurabot.channel')
    return <TargetPicker kind={field.dynamic.source === 'aurabot.bot' ? 'bot' : 'channel'} value={value} onChange={onChange} />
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
            <FieldControl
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
    if (field.role === 'table') {
      return <SchemaTable field={field} accounts={accounts} rows={rows} onChange={onChange} />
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
            <Button variant="plain"
              type="button"
              className="ab-schema-remove"
              title="移除此项"
              aria-label={'移除' + label + '第 ' + (index + 1) + ' 项'}
              onClick={() => onChange(rows.filter((_, i) => i !== index))}
            >
              ×
            </Button>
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
  } else {
    return <ScalarInput field={field} value={value} onChange={onChange} accounts={accounts} />
  }
  return input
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
