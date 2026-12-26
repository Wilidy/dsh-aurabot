import { FlowNumber } from '../../core/ui/CountText.tsx'
import React, { useEffect, useState } from '../../core/ui/react.ts'
import { AreaControl, FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Btn, Card, Pending, Select } from '../../core/ui/ui.ts'
import { get, post } from '../../core/api/api.ts'
import { askDialog } from '../../core/ui/dialog.ts'
import { toolInputError } from '../../../src/tools/input-check.ts'
import { ToolParameters } from './Panel.tsx'
import styles from './panel.css'

function format(value) {
  return JSON.stringify(value, null, 2) ?? ''
}

function structured(field) {
  return (
    !Array.isArray(field.enum) && !['string', 'number', 'integer', 'boolean'].includes(field.type)
  )
}

function formValues(properties, args) {
  return Object.fromEntries(
    Object.entries(args).map(([name, value]) => {
      const field = properties[name]
      return [
        name,
        structured(field) || field.enum || field.type === 'boolean' ? format(value) : String(value),
      ]
    }),
  )
}

function parseFields(properties, fields) {
  return Object.fromEntries(
    Object.entries(fields).map(([key, text]: [string, string]) => {
      const field = properties[key]
      if (field.type === 'string' && !field.enum) return [key, text]
      try {
        return [key, JSON.parse(text)]
      } catch {
        throw new Error(key + (structured(field) ? ' 需要有效的 JSON。' : ' 的值无效。'))
      }
    }),
  )
}

function ArgumentField({ name, field, required, value, change }) {
  const options = field.enum || (field.type === 'boolean' ? [true, false] : null)
  const input = {
    className: 'ab-input',
    'aria-label': name,
    value: value ?? '',
    onChange: (e) => change(e.target.value),
  }
  return (
    <div className="ab-debug-arg">
      <div className="ab-flex">
        <strong>{name}</strong>
        <small className="ab-muted">
          {[field.type, required ? '必填' : '可选'].filter(Boolean).join(' · ')}
        </small>
        <div className="ab-spacer" />
        {!required && value !== undefined && (
          <Btn small kind="ghost" onClick={() => change(undefined)}>
            不传此项
          </Btn>
        )}
      </div>
      {field.description && <div className="ab-muted ab-small">{field.description}</div>}
      {options ? (
        <Select
          ariaLabel={name}
          value={value ?? ''}
          width="100%"
          placeholder="请选择"
          options={options.map((item) => ({
            value: format(item),
            label: typeof item === 'string' ? item : format(item),
          }))}
          onChange={change}
        />
      ) : structured(field) ? (
        <AreaControl
          {...input}
          rows={4}
          spellCheck={false}
          placeholder={field.type === 'array' ? '[]' : field.type === 'object' ? '{}' : 'JSON 值'}
        />
      ) : (
        <FieldControl
          {...input}
          type={field.type === 'string' ? 'text' : 'number'}
          step={field.type === 'integer' ? 1 : 'any'}
          placeholder={required ? '请输入' : '未设置时不传此项'}
        />
      )}
    </div>
  )
}

function ToolArguments({ tool, context, available, busy, setBusy }) {
  const schema = tool.parameters || tool.input || { type: 'object' }
  const properties = schema.properties || {}
  const entries = Object.entries(properties) as [string, any][]
  const defaults = () =>
    Object.fromEntries(
      entries.filter(([, f]) => f.default !== undefined).map(([k, f]) => [k, f.default]),
    )
  const [fields, setFields] = useState(() => formValues(properties, defaults()))
  const [raw, setRaw] = useState(() => format(defaults()))
  const [json, setJson] = useState(!entries.length && schema.additionalProperties !== false)
  const [error, setError] = useState('')
  const [response, setResponse] = useState(null)
  const read = () => {
    if (!json) return parseFields(properties, fields)
    let args
    try {
      args = JSON.parse(raw)
    } catch {
      throw new Error('JSON 格式有误，请检查引号、逗号和括号。')
    }
    if (!args || typeof args !== 'object' || Array.isArray(args))
      throw new Error('输入必须是 JSON 对象。')
    return args
  }
  const clear = () => {
    setResponse(null)
    setError('')
  }
  const switchMode = () => {
    setError('')
    try {
      const args = read()
      if (json) {
        if (Object.keys(args).some((key) => !Object.hasOwn(properties, key)))
          throw new Error('有自定义字段，请继续使用 JSON 模式，或移除自定义字段后切换。')
        const next = formValues(properties, args)
        if (format(parseFields(properties, next)) !== format(args))
          throw new Error('请核对字段类型后再切换。')
        setFields(next)
      } else setRaw(format(args))
      setJson(!json)
    } catch (e) {
      setError(e.message)
    }
  }
  const execute = async () => {
    if (busy || !available) return
    clear()
    let args
    try {
      args = read()
      const issue = toolInputError(args, schema)
      if (issue) throw new Error(issue)
    } catch (e) {
      setError(e.message)
      return
    }
    setBusy(true)
    try {
      const choice = await askDialog({
        title: '确认执行工具',
        message: '将执行 ' + tool.name + '。插件可能修改数据、访问外部服务或产生费用。',
        accept: '确认执行',
      })
      if (choice.action !== 'accept') return
      const start = Date.now()
      const result = await post('/modules/tool', { ...context, name: tool.name, args })
      setResponse({ ...result, elapsed: Date.now() - start })
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  const failed = response && (!response.ok || response.result?.ok === false)
  return (
    <>
      <Card
        title="输入参数"
        right={
          <div className="ab-flex">
            {!!entries.length && (
              <Btn small disabled={busy} onClick={switchMode}>
                {json ? '按字段编辑' : '编辑 JSON'}
              </Btn>
            )}
            <Btn
              small
              disabled={busy}
              onClick={() => {
                clear()
                setFields(formValues(properties, defaults()))
                setRaw(format(defaults()))
              }}
            >
              重置参数
            </Btn>
          </div>
        }
      >
        <fieldset disabled={busy} className="ab-debug-fields">
          {json ? (
            <AreaControl
              className="ab-input"
              aria-label="参数 JSON"
              rows={10}
              spellCheck={false}
              value={raw}
              onChange={(e) => {
                clear()
                setRaw(e.target.value)
              }}
            />
          ) : entries.length ? (
            entries.map(([key, field]) => (
              <ArgumentField
                key={key}
                name={key}
                field={field}
                required={schema.required?.includes(key)}
                value={Object.hasOwn(fields, key) ? fields[key] : undefined}
                change={(value) => {
                  clear()
                  const next = { ...fields, [key]: value }
                  if (value === undefined || (value === '' && field.type !== 'string'))
                    delete next[key]
                  setFields(next)
                }}
              />
            ))
          ) : (
            <span className="ab-muted">此工具无需输入参数。</span>
          )}
        </fieldset>
        {error && (
          <p className="ab-note warn" role="alert">
            {error}
          </p>
        )}
        <div className="ab-flex ab-debug-actions">
          <small className="ab-muted">框架模拟发送消息，插件自身的读写和外部请求仍可能生效。</small>
          <Btn kind="primary" disabled={busy || !available} onClick={execute}>
            执行工具
          </Btn>
        </div>
      </Card>
      {response && (
        <Card
          title={failed ? '执行失败' : '执行完成'}
          right={<small className="ab-muted"><FlowNumber value={response.elapsed} /> ms</small>}
        >
          <div role={failed ? 'alert' : 'status'}>
            {response.message ||
              (typeof response.result?.message === 'string' ? response.result.message : '')}
          </div>
          {response.result !== undefined && (
            <pre className="ab-debug-result">{format(response.result)}</pre>
          )}
          {!!response.sent?.length && (
            <>
              <strong>模拟发送的消息</strong>
              {response.sent.map((item, i) => (
                <div key={i} className="ab-debug-result">
                  {item.chatId} · {item.text || item.note}
                </div>
              ))}
            </>
          )}
        </Card>
      )}
      <details className="ab-card">
        <summary>工具定义</summary>
        <ToolParameters title="输入参数" schema={schema} />
        <ToolParameters title="输出参数" schema={tool.output} />
      </details>
    </>
  )
}

export function ToolDebug({ debugRoute, go }) {
  const [, origin, instance, name] = debugRoute
  const [catalog, setCatalog] = useState(null)
  const [as, setAs] = useState('other')
  const [kind, setKind] = useState('private')
  const [groupId, setGroupId] = useState('')
  const [account, setAccount] = useState('')
  const [busy, setBusy] = useState(false)
  const [info, setInfo] = useState(null)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let active = true
    get('/modules/tool-catalog').then((data) => {
      if (active) setCatalog(data)
    })
    return () => {
      active = false
    }
  }, [refresh])
  const declared = catalog?.tools?.find((t) => t.name === name && t.instance === instance)
  const accounts = catalog?.accounts || []
  const id = (b) => JSON.stringify([b.platform, b.botId, b.selfId])
  const selected = accounts.find((b) => id(b) === account)
  const context = {
    instance,
    as,
    kind,
    ...(selected || {}),
    ...(kind === 'group' ? { groupId: groupId.trim() } : {}),
  }
  const query = Object.entries(context)
    .map(([k, v]) => k + '=' + encodeURIComponent(String(v)))
    .join('&')
  const ready = !!declared && (!account || !!selected) && (kind !== 'group' || !!groupId.trim())
  useEffect(() => {
    if (!ready) return
    let active = true
    get('/modules/tools?' + query).then((data) => {
      if (active) setInfo({ query, data })
    })
    return () => {
      active = false
    }
  }, [ready, query, refresh])
  const result = ready && info?.query === query ? info.data : null
  const current = result?.list?.find((t) => t.name === name)
  const tool = { ...declared, ...current }
  return (
    <div className="ab-grid ab-tool-debug">
      <style>{styles}</style>
      <div className="ab-flex">
        <Btn small disabled={busy} onClick={() => go(origin)}>
          ← 返回{origin === 'manage' ? '管理功能' : '概览'}
        </Btn>
        <div className="ab-spacer" />
        <Btn
          small
          disabled={busy}
          onClick={() => {
            setInfo(null)
            setRefresh((v) => v + 1)
          }}
        >
          刷新工具
        </Btn>
      </div>
      {!catalog ? (
        <Pending label="正在读取工具" />
      ) : !declared ? (
        <p role="alert">{catalog.message || '找不到该工具，请检查插件是否已启用。'}</p>
      ) : (
        <>
          <Card title={declared.plugin + ' · ' + instance} desc={tool.description}>
            <div className="ab-debug-context">
              <div>
                机器人
                <Select
                  width="100%"
                  disabled={busy}
                  ariaLabel="机器人"
                  value={account}
                  onChange={setAccount}
                  options={[
                    { value: '', label: '默认会话' },
                    ...accounts.map((b) => ({
                      value: id(b),
                      label: [b.platform, b.selfId, b.botId].filter(Boolean).join(' · '),
                    })),
                  ]}
                />
              </div>
              <div>
                模拟身份
                <Select
                  width="100%"
                  disabled={busy}
                  ariaLabel="模拟身份"
                  value={as}
                  onChange={setAs}
                  options={[
                    { value: 'other', label: '普通用户' },
                    { value: 'owner', label: '已绑定主人' },
                  ]}
                />
              </div>
              <div>
                会话类型
                <Select
                  width="100%"
                  disabled={busy}
                  ariaLabel="会话类型"
                  value={kind}
                  onChange={setKind}
                  options={[
                    { value: 'private', label: '私聊' },
                    { value: 'group', label: '群聊' },
                  ]}
                />
              </div>
              {kind === 'group' && (
                <div>
                  群 ID
                  <FieldControl
                    className="ab-input"
                    aria-label="群 ID"
                    value={groupId}
                    onChange={(e) => setGroupId(e.target.value)}
                    disabled={busy}
                    placeholder="填写测试群 ID"
                  />
                </div>
              )}
            </div>
            {result?.target && (
              <p className="ab-muted ab-small">
                {result.target.platform} · {result.target.botId} · {result.target.id} · 实际权限{' '}
                {result.authority}
              </p>
            )}
            {!current && (
              <p className="ab-note warn" role="status">
                {!ready
                  ? account && !selected
                    ? '机器人已离线，请重新选择。'
                    : '请先填写群 ID。'
                  : !result
                    ? '正在检查工具可用性…'
                    : result.message ||
                      '此工具在当前会话不可用，请检查机器人、身份、会话类型和分组过滤器。'}
              </p>
            )}
          </Card>
          <ToolArguments
            key={query + name + format(tool.parameters || tool.input)}
            tool={tool}
            context={{ ...context, scopeKey: result?.scopeKey }}
            available={!!current}
            busy={busy}
            setBusy={setBusy}
          />
        </>
      )}
    </div>
  )
}
