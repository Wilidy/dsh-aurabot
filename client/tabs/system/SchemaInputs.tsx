import { LinkInput } from '../../core/ui/LinkInput.tsx'
import { PickerScope } from './SchemaPath.tsx'
import { post } from '../../core/api/api.ts'
import React from '../../core/ui/react.ts'
import { accountName, isAccountEnabled } from '../../core/ui/bot-account.ts'
import { Btn, Select, Switch } from '../../core/ui/ui.ts'
import { type Props, initial } from './schema-values.ts'

export function DynamicSelect({
  field,
  value,
  onChange,
  draft,
}: Props & { draft: Record<string, unknown> }) {
  const [options, setOptions] = React.useState([])
  const [loading, setLoading] = React.useState(false)
  const [message, setMessage] = React.useState('')
  const request = React.useRef(0)
  const scope = React.useContext(PickerScope)
  const { source, refresh, allowCustom } = field.dynamic || field.item.dynamic
  async function load() {
    const version = ++request.current
    setLoading(true)
    setMessage('')
    const result = await post('/modules/schema-options', {
      source, draft, moduleId: scope?.id, instance: scope?.instance,
    })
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
  }, [scope?.id, scope?.instance])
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
          placeholder={field.placeholder || (field.dynamic?.source === 'aurabot.onlineBots' ? '请选择机器人' : undefined)}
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

export function ScalarInput({ field, value, onChange, accounts }: Props) {
  const scope = React.useContext(PickerScope)
  const label = field.label || field.key
  let input
  if (field.type === 'switch' || field.type === 'boolean') {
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
    const [minRows, maxRows] = field.rows ?? [3, 8]
    const Control = field.type === 'textarea' || field.role === 'textarea' ? 'textarea' : 'input'
    input = (
      <Control
        data-empty={value == null || value === '' || undefined}
        className={Control === 'textarea' ? 'ab-textarea wide' : 'ab-input'}
        rows={Control === 'textarea' ? minRows : undefined}
        style={
          Control === 'textarea'
            ? {
                fieldSizing: 'content',
                lineHeight: '1.5em',
                paddingBlock: '6px',
                minHeight: 'calc(' + minRows * 1.5 + 'em + 14px)',
                maxHeight: 'calc(' + maxRows * 1.5 + 'em + 14px)',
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
      Control === 'input' && (field.type === 'text' || field.type === 'string' || field.role === 'link') &&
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
