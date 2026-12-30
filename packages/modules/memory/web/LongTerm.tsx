import React, { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { usePageEdit } from '../../../../client/core/ui/page-edits.ts'
import { askDialog } from '../../../../client/core/ui/dialog.ts'
import { memoryDate, SOURCE } from '../../../../client/core/memory.ts'
import { Btn, Card, Select } from '../../../../client/core/ui/ui.ts'
import { FieldControl, AreaControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { MemoryAccounts, usePersonApi } from './person-api.ts'
import { keys, labels, parseCells, pasteCells, sheetChanges, sheetRows } from './sheet.ts'
import { memoryUpgradeHint, readLongTerm } from './read-long-term.ts'
import styles from './long-term.css'

const filterOptions = Object.entries({
  all: '全部有效',
  person: '人物',
  group: '群聊与频道',
  self: '自己与通用',
  agreement: '约定',
  expired: '已过期',
  room: '会话事实',
}).map(([value, label]) => ({ value, label }))
const actions = { archive: '待归档', delete: '待遗忘', restore: '待恢复' }
const size = 40
const field = (row, name) => row.id + '/' + name

export function LongTerm({ toast, personas = [] }) {
  const { get, post } = usePersonApi()
  const accounts = React.useContext(MemoryAccounts)
  const bot = accounts?.bots?.length === 1 ? accounts.bots[0] : undefined
  const [filter, setFilter] = useState({
    kind: 'all',
    similar: '0',
    persona: '',
    q: '',
    offset: 0,
    sort: 'at',
    reverse: '0',
  })
  const [data, setData] = useState(null)
  const [rows, setRows] = useState([])
  const [detail, setDetail] = useState('')
  const [checked, check] = useState([])
  const [tag, setTag] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [refresh, reload] = useState(0)
  const history = useRef([])
  const start = useRef(null)
  const seq = useRef(0)
  const area = useRef(null)
  const inspector = useRef(null)
  const trigger = useRef(null)
  const closeDetails = () => {
    setDetail('')
    trigger.current?.focus?.()
    trigger.current = null
  }
  useEffect(() => {
    if (!detail) return
    const pane = inspector.current
    pane?.focus?.({ preventScroll: true })
    pane?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [detail])
  const room = filter.kind === 'room'
  const expired = filter.kind === 'expired'
  const changes = sheetChanges(data?.items || [], rows, room)
  const dirty = changes.length > 0
  const busy = loading || saving
  const selected = rows.find((r) => r.id === detail)
  const ids = new Set(checked)
  const locks = new Map<string, boolean>()
  if (!room)
    for (const change of changes) if (change.patch) locks.set(change.id, change.patch.locked !== false)
  const locked = (row) => locks.get(row.id) ?? row.locked
  const tiers = (data?.tiers || []).map((t) => ({
    value: t.id,
    label: t.days == null ? t.label : t.days + ' 天',
    optionLabel: t.days == null ? t.label : t.label + ' · ' + t.days + ' 天',
  }))
  const reset = (items) => {
    setRows(items)
    setDetail('')
    check([])
    setError('')
    history.current = []
    start.current = null
  }
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    const timer = setTimeout(
      async () => {
        const result = await readLongTerm(get, filter, size, () => !cancelled)
        if (cancelled) return
        setLoading(false)
        if (!result.ok) {
          setData(null)
          setRows([])
          setError(result.message || '没有读到记忆')
          return
        }
        if (filter.offset && result.total <= filter.offset) {
          setFilter((f) => ({ ...f, offset: Math.max(0, f.offset - size) }))
          return
        }
        if (result.readOnly) {
          setData({ ...result, legacy: result.items, items: [] })
          reset([])
          return
        }
        const items = sheetRows(result.items)
        setData({ ...result, items })
        reset(items)
      },
      filter.q ? 180 : 0,
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [filter, refresh])

  const save = async () => {
    if (!dirty) return true
    if (busy || !data || data.readOnly) return false
    if (changes.length > 200) {
      setError('一次最多修改 200 条')
      return false
    }
    setSaving(true)
    const result = await post('/memory/long-term/save', {
      account: data.account,
      persona: data.persona,
      kind: filter.kind,
      changes,
    })
    setSaving(false)
    if (!result.ok) {
      const message = result.moduleOff ? '改动还在当前页面，未写入。' + memoryUpgradeHint : result.message || '未保存，请重试'
      setError(message)
      toast(message, 'err')
      return false
    }
    reset(data.items)
    setLoading(true)
    reload((n) => n + 1)
    toast('已保存 ' + changes.length + ' 条记忆', 'ok')
    return true
  }
  usePageEdit(dirty, {
    label: '长期记忆（' + changes.length + ' 条）',
    save,
    discard: () => reset(data?.items || []),
  })

  const changeFilter = (value) => {
    if (!dirty && !saving) setFilter((f) => ({ ...f, offset: 0, ...value }))
  }
  const sort = (name) =>
    changeFilter({
      sort: name,
      reverse: (filter.sort === name ? filter.reverse === '0' : name !== 'importance') ? '1' : '0',
    })
  const change = (next, record = true) => {
    if (busy) return
    if (record) history.current = [...history.current.slice(-49), rows]
    setRows(next)
    setError('')
  }
  const undo = () => {
    if (busy) return
    const prev = history.current.pop()
    if (prev) {
      setRows(prev)
      check([])
      setError('')
      start.current = null
    }
  }
  const patch = (id, values, record = true) =>
    change(
      rows.map((r) => (r.id === id ? { ...r, ...values } : r)),
      record,
    )
  const batch = (values) =>
    change(rows.map((row) => (ids.has(row.id) && !row.action ? { ...row, ...values } : row)))
  const mark = async (action, targets = ids) => {
    if (
      action === 'delete' &&
      (
        await askDialog({
          title: '遗忘所选记忆',
          message: '保存后将删除所选的 ' + targets.size + ' 条记忆，无法恢复。',
          accept: '标记遗忘',
        })
      ).action !== 'accept'
    )
      return
    change(rows.flatMap((m) => (!targets.has(m.id) ? [m] : m.version ? [{ ...m, action }] : [])))
    check([])
    setDetail('')
  }
  const blank = () => ({
    id: 'new-' + ++seq.current,
    text: '',
    aboutName: '',
    importance: 60,
    tier: 0,
    groupEditable: true,
    tags: filter.kind === 'agreement' ? '约定' : '',
    locked: true,
  })
  const focus = (index, name) =>
    area.current?.querySelector('[data-cell="' + index + '-' + name + '"]')?.focus()
  const add = () => {
    change([blank(), ...rows])
    requestAnimationFrame(() => focus(0, 'text'))
  }
  const cell = (m, index, name) => ({
    'aria-label': labels[name] + '，第 ' + (index + 1) + ' 行',
    'data-cell': index + '-' + name,
    className: 'lt-input',
    value: m[name] ?? '',
    disabled: busy || !!m.action || (name === 'aboutName' && (m.scope === 'group' || m.agreement)),
    onFocus: () => {
      start.current = { key: field(m, name), recorded: false }
    },
    onDoubleClick: (e) => e.currentTarget.select(),
    onChange: (e) => {
      const key = field(m, name)
      const last = start.current
      patch(m.id, { [name]: e.target.value }, last?.key !== key || !last.recorded)
      start.current = { key, recorded: true }
    },
    onKeyDown: (e) => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Escape') {
        if (start.current?.key === field(m, name) && start.current.recorded) undo()
        e.currentTarget.blur()
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        e.currentTarget.blur()
        focus(index + 1, name)
      }
    },
    onPaste: (e) => {
      const text = e.clipboardData.getData('text/plain')
      if (!/[\t\r\n]/.test(text)) return
      e.preventDefault()
      try {
        change(pasteCells(rows, parseCells(text), index, keys.indexOf(name), room, blank))
        start.current = { key: field(m, name), recorded: true }
      } catch (e) {
        toast(e.message, 'err')
      }
    },
  })
  if (data?.readOnly) return (
    <Card title="长期记忆" desc={bot && (bot.platform + ' · ' + bot.botId)}>
      <style>{styles}</style>
      <div className="lt-grid">
        <p className="ab-note warn" role="status">当前为只读模式。{memoryUpgradeHint}</p>
        <div className="lt-tools">
          <FieldControl className="ab-input" type="search" aria-label="搜索长期记忆" placeholder="搜索记忆"
            value={filter.q} onChange={e => changeFilter({ q: e.target.value })} />
          <Btn small disabled={loading} onClick={() => reload(n => n + 1)}>重试表格接口</Btn>
        </div>
        {loading ? <div className="lt-empty">正在读取记忆…</div> : data.legacy.length ?
          data.legacy.map((m, i) => <p key={m.id || i} className="lt-legacy-row">{m.text}</p>) :
          <div className="lt-empty">没有符合条件的记忆</div>}
        <div className="lt-tools lt-footer">
          <Btn small disabled={loading || !filter.offset}
            onClick={() => setFilter(f => ({ ...f, offset: Math.max(0, f.offset - size) }))}>上一页</Btn>
          <span>共 {data.total} 条</span>
          <Btn small disabled={loading || filter.offset + size >= data.total}
            onClick={() => setFilter(f => ({ ...f, offset: f.offset + size }))}>下一页</Btn>
        </div>
      </div>
    </Card>
  )
  const columns = room ? ['text'] : keys
  return (
    <Card
      title="长期记忆"
      desc={
        bot && (
          <span className="lt-identity">
            {bot.platform} · {bot.botId}
          </span>
        )
      }
      right={
        <div className="ab-flex">
          {dirty && (
            <Btn small kind="ghost" onClick={undo} disabled={busy}>
              撤销
            </Btn>
          )}
          {!room && !expired && (
            <Btn small onClick={add} disabled={!data || busy}>
              新增记忆
            </Btn>
          )}
        </div>
      }
    >
      <style>{styles}</style>
      <div
        className="lt-grid"
        ref={area}
        onKeyDown={(e) => {
          if (
            (e.ctrlKey || e.metaKey) &&
            !e.shiftKey &&
            e.key.toLowerCase() === 'z' &&
            !e.nativeEvent.isComposing &&
            history.current.length
          ) {
            e.preventDefault()
            undo()
          }
        }}
      >
        <div className="lt-tools">
          <FieldControl
            type="search"
            className="ab-input"
            aria-label="搜索长期记忆"
            placeholder="搜索记忆、人物或标签"
            value={filter.q}
            disabled={dirty || saving}
            onChange={(e) => changeFilter({ q: e.target.value, similar: '0' })}
          />
          {!room && !!filter.q.trim() && (
            <Btn small kind={filter.similar === '1' ? 'primary' : 'ghost'}
              disabled={dirty || saving}
              title="使用当前记忆检索设置查找相近内容，最多 100 条"
              onClick={() => changeFilter({ similar: filter.similar === '1' ? '0' : '1' })}>
              {filter.similar === '1' ? '返回精确搜索' : '查找相近内容'}
            </Btn>
          )}
          {data?.personas?.length > 1 && (
            <Select
              disabled={dirty || busy}
              value={data.persona}
              options={data.personas.map((id) => ({
                value: id,
                label: (Array.isArray(personas) && personas.find((item) => item.id === id)?.name) || id,
              }))}
              onChange={(persona) => changeFilter({ persona })}
            />
          )}
          <Select
            value={filter.kind}
            options={filterOptions}
            disabled={dirty || saving}
            onChange={(kind) => changeFilter({ kind, similar: '0' })}
          />
          {!loading && !dirty && (
            <Btn small kind="ghost" onClick={() => reload((n) => n + 1)}>
              刷新
            </Btn>
          )}
        </div>
        {!!ids.size && (
          <div className="lt-tools lt-batch">
            <span>已选 {ids.size} 条</span>
            {!room && (
              <>
                <Select
                  value=""
                  placeholder="保留期限"
                  options={tiers}
                  disabled={rows.some((m) => ids.has(m.id) && m.tier === 'core')}
                  onChange={(tier) => batch({ tier })}
                />
                <Select
                  value=""
                  placeholder="重要度"
                  options={[30, 60, 90].map((n) => ({ value: String(n), label: n + '%' }))}
                  onChange={(importance) => batch({ importance: Number(importance) })}
                />
                <FieldControl
                  className="ab-input"
                  placeholder="新标签"
                  aria-label="批量添加标签"
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                />
                <Btn
                  small
                  disabled={!tag.trim()}
                  onClick={() => {
                    change(
                      rows.map((m) =>
                        ids.has(m.id) && !m.action
                          ? { ...m, tags: [m.tags, tag.trim()].filter(Boolean).join('、') }
                          : m,
                      ),
                    )
                    setTag('')
                  }}
                >
                  加标签
                </Btn>
                <Btn small onClick={() => batch({ locked: true, lockChoice: true })}>
                  锁定
                </Btn>
                <Btn small onClick={() => mark(expired ? 'restore' : 'archive')}>
                  {expired ? '恢复' : '归档'}
                </Btn>
              </>
            )}
            <Btn small kind="ghost" onClick={() => mark('delete')}>
              遗忘
            </Btn>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="lt-body">
          {loading ? (
            <div className="lt-empty">正在读取记忆…</div>
          ) : !rows.length ? (
            <div className="lt-empty">{error ? '读取失败' : '没有符合条件的记忆'}</div>
          ) : (
            <div className="lt-scroll">
              <table>
                <thead>
                  <tr>
                    <th>
                      <FieldControl
                        type="checkbox"
                        aria-label="全选本页"
                        checked={!!rows.length && ids.size === rows.length}
                        onChange={(e) => check(e.target.checked ? rows.map((m) => m.id) : [])}
                      />
                    </th>
                    {columns.map((k) => (
                      <th
                        key={k}
                        aria-sort={
                          filter.sort === k
                            ? filter.reverse === '0'
                              ? 'descending'
                              : 'ascending'
                            : undefined
                        }
                      >
                        <Btn small kind="ghost" disabled={dirty || busy} onClick={() => sort(k)}>
                          {labels[k]}
                          {filter.sort === k ? (filter.reverse === '0' ? ' ↓' : ' ↑') : ''}
                        </Btn>
                      </th>
                    ))}
                    {!room && <th>保留期限</th>}
                    <th>详情</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m, i) => (
                    <tr
                      key={m.id}
                      data-selected={ids.has(m.id) || detail === m.id || undefined}
                      data-action={m.action}
                    >
                      <td>
                        <FieldControl
                          type="checkbox"
                          aria-label={'选择第 ' + (i + 1) + ' 行'}
                          checked={ids.has(m.id)}
                          onChange={() => {
                            ids.has(m.id) ? ids.delete(m.id) : ids.add(m.id)
                            check([...ids])
                          }}
                        />
                      </td>
                      {columns.map((k) => (
                        <td key={k} data-col={k} data-label={labels[k]}>
                          {k === 'text' ? (
                            <AreaControl rows={2} title={m.text} {...cell(m, i, k)} />
                          ) : (
                            <FieldControl
                              {...cell(m, i, k)}
                              inputMode={k === 'importance' ? 'numeric' : undefined}
                              placeholder={k === 'aboutName' ? m.about || m.channel || '—' : '—'}
                            />
                          )}
                        </td>
                      ))}
                      {!room && (
                        <td data-label="保留期限" title={tiers.find((t) => t.value === m.tier)?.optionLabel}>
                          {m.tier === 'core' ? (
                            '长期印象'
                          ) : (
                            <Select
                              compact
                              ariaLabel={'保留期限，第 ' + (i + 1) + ' 行'}
                              disabled={busy || !!m.action}
                              options={tiers}
                              value={m.tier}
                              placeholder="自动"
                              onChange={(tier) => patch(m.id, { tier })}
                            />
                          )}
                        </td>
                      )}
                      <td>
                        {m.action ? (
                          <Btn kind="ghost" small onClick={() => patch(m.id, { action: undefined })}>
                            {actions[m.action]} · 撤销
                          </Btn>
                        ) : (
                          <Btn
                            kind="ghost"
                            small
                            title={detail === m.id ? '收起详情' : '查看记忆详情'}
                            onClick={() => {
                              if (detail === m.id) return closeDetails()
                              trigger.current = document.activeElement
                              setDetail(m.id)
                            }}
                          >
                            {detail === m.id ? '收起' : locked(m) ? '已锁定' : '详情'}
                          </Btn>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {selected && (
            <aside
              className="lt-details"
              ref={inspector}
              tabIndex={-1}
              aria-label="记忆详情"
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.nativeEvent.isComposing && !e.defaultPrevented) closeDetails()
              }}
            >
              <div className="lt-tools">
                <strong>
                  {selected.agreement
                    ? '工作约定'
                    : SOURCE[selected.source] || (room ? '会话事实' : '记忆详情')}
                </strong>
                <Btn small kind="ghost" onClick={closeDetails}>
                  收起详情
                </Btn>
              </div>
              <div className="lt-tools lt-meta">
                {(selected.channel || selected.about) && (
                  <span>
                    {selected.channel ? '频道 ' + selected.channel : ''}{' '}
                    {selected.about ? '用户 ' + selected.about : ''}
                  </span>
                )}
                {selected.agreement && (
                  <span>{selected.agreementScope === 'room' ? '仅原会话' : '该账号当前人格'} · 仅发起人</span>
                )}
                {selected.at && <span>记于 {memoryDate(selected.at)}</span>}
                {selected.editedAt && <span>编辑于 {memoryDate(selected.editedAt)}</span>}
                {Number.isFinite(selected.strength) && (
                  <span>强度 {Math.round(selected.strength * 100)}%</span>
                )}
              </div>
              {selected.validityText && <small className="ab-muted">{selected.validityText}</small>}
              {selected.supersededText && <small>已更新为「{selected.supersededText}」</small>}
              <AreaControl
                className="ab-textarea"
                value={selected.text}
                onChange={(e) => patch(detail, { text: e.target.value })}
                aria-label="完整记忆"
              />
              {!room && (
                <div className="lt-tools">
                  {selected.groupEditable &&
                    !selected.about &&
                    !selected.aboutName &&
                    !!data?.groups?.length && (
                      <label>
                        所属群或频道{' '}
                        <Select
                          value={selected.groupRoom || ''}
                          placeholder="未指定"
                          disabled={busy}
                          options={data.groups}
                          onChange={async (groupRoom) => {
                            if (groupRoom === selected.groupRoom) return
                            const choice = await askDialog({
                              title: '更改记忆归属',
                              message: '保存后，这条记忆将在所选群或频道内使用，并遵守该群的共享设置。',
                              accept: '更改归属',
                            })
                            if (choice.action === 'accept') patch(detail, { groupRoom, scope: 'group' })
                          }}
                        />
                      </label>
                    )}
                  {!selected.channel && !selected.groupRoom && (
                    <label>
                      人物 ID{' '}
                      <FieldControl
                        className="ab-input"
                        value={selected.about || ''}
                        onChange={(e) => patch(detail, { about: e.target.value })}
                      />
                    </label>
                  )}
                  <label>
                    有效至{' '}
                    <FieldControl
                      className="ab-input"
                      type="date"
                      value={
                        selected.validUntil
                          ? new Date(
                              selected.validUntil - new Date(selected.validUntil).getTimezoneOffset() * 60000,
                            )
                              .toISOString()
                              .slice(0, 10)
                          : ''
                      }
                      onChange={(e) =>
                        patch(detail, {
                          validUntil: e.target.value
                            ? new Date(e.target.value + 'T23:59:59').getTime()
                            : null,
                        })
                      }
                    />
                  </label>
                  <label>
                    <FieldControl
                      type="checkbox"
                      checked={!!locked(selected)}
                      disabled={selected.agreement || busy}
                      onChange={(e) =>
                        patch(detail, { locked: e.target.checked, lockChoice: e.target.checked })
                      }
                    />{' '}
                    防止自动覆盖
                  </label>
                </div>
              )}
              {selected.history?.map((h, i) => (
                <div key={i} className="ab-muted ab-small">
                  {memoryDate(h.at)} · {h.text}
                </div>
              ))}
            </aside>
          )}
        </div>
        <div className="lt-tools lt-footer">
          <span>{dirty ? '已修改 ' + changes.length + ' 条' : '共 ' + (data?.total ?? 0) + ' 条'}</span>
          <Btn
            small
            kind="ghost"
            disabled={dirty || busy || !filter.offset}
            onClick={() => changeFilter({ offset: filter.offset - size })}
          >
            上一页
          </Btn>
          <span>
            {1 + filter.offset / size} / {Math.max(1, Math.ceil((data?.total || 0) / size))}
          </span>
          <Btn
            small
            kind="ghost"
            disabled={dirty || busy || filter.offset + size >= (data?.total || 0)}
            onClick={() => changeFilter({ offset: filter.offset + size })}
          >
            下一页
          </Btn>
        </div>
      </div>
    </Card>
  )
}
