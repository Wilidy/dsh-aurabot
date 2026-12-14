import * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import styles from './panel.css'
import { get, post } from '../../../../client/core/api/api.ts'
import { Btn, Card, Seg, Select } from '../../../../client/core/ui/ui.ts'

const api = '/database/'
const rank = ['黑名单', '普通成员', '二级成员', '控制台成员', '管理员', '拥有者']
const asText = (value) =>
  value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)

interface Account {
  platform: string
  id: string
}
interface IdentityGroup {
  id: string | number
  name: string
  accounts: Account[]
}
interface TableData {
  table: string
  fields: Record<string, string>
  primary: string[]
  rows: Record<string, unknown>[]
  more: boolean
}
interface CellEdit {
  key: string
  column: string
  value: string
}

export function DatabasePage({ toast }: { toast(message: string, kind?: string): void }) {
  const [view, setView] = useState('tables')
  const identities = view === 'identities'
  const [selectedTable, setTable] = useState('user'),
    [filter, setFilter] = useState(''),
    [page, setPage] = useState(0)
  const table = identities ? 'user' : selectedTable
  const saving = useRef(false),
    cancelBlur = useRef(false)
  const [tables, setTables] = useState<string[]>([]),
    [groups, setGroups] = useState<IdentityGroup[]>([]),
    [data, setData] = useState<TableData | null>(null)
  const [columns, setColumns] = useState<Record<string, string>>({})
  const [catalogError, setCatalogError] = useState('')
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [revision, refresh] = useState(0),
    [edit, setEdit] = useState<CellEdit | null>(null),
    [error, setError] = useState('')
  const [group, setGroup] = useState(''),
    [label, setLabel] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    const timer = setTimeout(
      () =>
        setQuery(
          new URLSearchParams([
            ['q', filter.trim()],
            ...Object.entries(columns).map(([key, value]) => ['field.' + key, String(value)]),
          ]).toString(),
        ),
      150,
    )
    return () => clearTimeout(timer)
  }, [filter, columns])
  const selected = groups.find((g) => String(g.id) === group)
  useEffect(() => {
    let active = true
    setCatalogError('')
    get(api + 'tables').then((r) => {
      if (!active) return
      if (!r.ok) return setCatalogError(r.message)
      setTables(r.tables)
      setGroups(r.groups)
    })
    return () => {
      active = false
    }
  }, [revision])
  useEffect(() => {
    let active = true
    setError('')
    setLoading(true)
    const q = new URLSearchParams(query)
    q.set('table', table)
    q.set('offset', String(page * 30))
    get(api + 'rows?' + q).then((r) => {
      if (!active) return
      setLoading(false)
      if (!r.ok) {
        setData(null)
        setError(r.message)
      } else setData({ ...r, table })
    })
    return () => {
      active = false
    }
  }, [table, page, query, revision])
  useEffect(() => setEdit(null), [table, page, query, view])
  async function write(route, payload) {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    try {
      const result = await post(api + route, payload)
      if (!result.ok) throw Error(result.message)
      refresh((n) => n + 1)
      return true
    } catch (e) {
      toast(e.message, 'err')
      return false
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  function cell(row, key, column) {
    const type = data.fields[column],
      value = row[column]
    const identity = table === 'user' || table === 'channel'
    const authority = identity && column === 'auth'
    const editable =
      !identities &&
      !data.primary.includes(column) &&
      !(identity && column === 'seen') &&
      !(table === 'user' && ['channelId', 'channelNicknames'].includes(column))
    const editing = editable && edit?.key === key && edit?.column === column
    const display = authority
      ? value + ' · ' + rank[value]
      : identity && column === 'seen' && value
        ? new Date(value).toLocaleString()
        : asText(value) || '—'
    if (!editing)
      return editable ? (
        <button
          type="button"
          className="ab-db-cell"
          disabled={busy}
          title={'编辑 ' + column}
          onClick={() => {
            cancelBlur.current = false
            setEdit({ key, column, value: asText(value) })
          }}
        >
          {display}
        </button>
      ) : (
        display
      )
    async function save(raw) {
      const finish = () =>
        setEdit((current) => (current?.key === key && current?.column === column ? null : current))
      if (raw === asText(value)) {
        finish()
        return
      }
      try {
        let next = raw
        if (type === 'json' || type === 'boolean') next = JSON.parse(raw)
        if (['integer', 'unsigned', 'double', 'float'].includes(type)) {
          next = Number(raw)
          if (!raw.trim() || !Number.isFinite(next)) throw Error()
        }
        if (
          await write('edit', {
            table,
            key: JSON.parse(key),
            patch: { [column]: next },
          })
        )
          finish()
      } catch {
        toast('字段值格式不正确', 'err')
      }
    }
    if (authority)
      return (
        <div
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setEdit(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setEdit(null)
          }}
        >
          <Select
            autoFocus
            ariaLabel={'编辑 ' + column}
            width="100%"
            value={edit.value}
            options={rank.slice(0, table === 'user' && !row.botId ? 1 : 6).map((name, i) => ({
              value: String(i),
              label: i + ' · ' + name,
            }))}
            onChange={(value) => void save(value)}
          />
        </div>
      )
    const editor = {
      autoFocus: true,
      'aria-busy': busy,
      title: 'Enter 保存，Esc 取消',
      className: 'ab-db-cell-input',
      'aria-label': '编辑 ' + column,
      value: edit.value,
      'data-empty': !edit.value || undefined,
      onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          cancelBlur.current = true
          setEdit(null)
        }
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          void save(edit.value)
        }
      },
    }
    return (
      <input
        {...editor}
        onChange={(e) => setEdit({ ...edit, value: e.target.value })}
        onBlur={(e) => {
          if (!saving.current && !cancelBlur.current) void save(e.target.value)
        }}
      />
    )
  }
  const choose = (t) => {
    setTable(t)
    setPage(0)
    setFilter('')
    setColumns({})
    setQuery('')
  }
  return (
    <div className="ab-grid ab-database">
      <style>{styles}</style>
      <p
        role="status"
        className={
          'ab-note ' +
          (error || catalogError
            ? 'err'
            : loading || !tables.length
              ? 'warn ab-service-testing'
              : 'ab-service-ready')
        }
      >
        {error || catalogError
          ? '插件已启用，但服务未就绪。' + (catalogError || error)
          : loading || !tables.length
            ? '插件已启用，正在读取数据表…'
            : '插件已启用，服务已经就绪。'}
        {(error || catalogError) && (
          <Btn small onClick={() => refresh((n) => n + 1)}>
            重试
          </Btn>
        )}
      </p>
      <Seg
        value={view}
        options={[
          { value: 'tables', label: '数据表' },
          { value: 'identities', label: '跨平台身份关联' },
        ]}
        onChange={(v) => {
          if (v !== view) {
            choose(selectedTable)
            setEdit(null)
            setView(v)
          }
        }}
      />
      {identities && (
        <Card
          title="跨平台身份关联"
          desc="选择身份分组，再在下方选择要关联的账号。每个账号保留自己的权限。"
        >
          <div className="ab-db-toolbar">
            <Select
              ariaLabel="身份分组"
              value={group}
              onChange={(id) => {
                setGroup(id)
                setLabel('')
              }}
              options={[
                { value: '', label: '选择身份分组' },
                ...groups.map((g) => ({ value: String(g.id), label: g.name })),
              ]}
            />
            <input
              className="ab-input"
              aria-label="分组名称"
              placeholder="分组名称"
              value={label}
              data-empty={!label || undefined}
              onChange={(e) => setLabel(e.target.value)}
            />
            <Btn
              small
              disabled={busy || !label.trim()}
              onClick={async () => {
                if (await write('groups', { action: 'create', name: label })) setLabel('')
              }}
            >
              新建
            </Btn>
            {selected && (
              <Btn
                small
                disabled={busy || !label.trim()}
                onClick={() =>
                  write('groups', {
                    action: 'rename',
                    groupId: selected.id,
                    name: label,
                  })
                }
              >
                重命名
              </Btn>
            )}
          </div>
          {selected?.accounts.map((a) => (
            <div key={JSON.stringify(a)} className="ab-flex">
              <span>{a.platform + ' · ' + a.id}</span>
              <Btn
                small
                disabled={busy}
                onClick={() =>
                  write('groups', {
                    action: 'unlink',
                    groupId: selected.id,
                    ...a,
                  })
                }
              >
                解除关联
              </Btn>
            </div>
          ))}
        </Card>
      )}
      <div className={identities ? 'ab-db-accounts' : 'ab-db-workspace'}>
        {!identities && (
          <nav className="ab-db-nav" aria-label="数据表">
            <b>数据表</b>
            {tables.map((t) => (
              <button
                type="button"
                key={t}
                aria-current={table === t ? 'page' : undefined}
                onClick={() => choose(t)}
              >
                {t}
              </button>
            ))}
          </nav>
        )}
        <Card title={identities ? '可关联账号' : table}>
          <div className="ab-db-toolbar">
            <input
              className="ab-input"
              type="search"
              aria-label="筛选记录"
              placeholder="筛选当前表"
              value={filter}
              data-empty={!filter || undefined}
              onChange={(e) => {
                setFilter(e.target.value)
                setPage(0)
              }}
            />
          </div>
          {data?.table === table && (
            <div className="ab-db-table" role="region" aria-label="记录" tabIndex={0}>
              <table
                className="ab-table"
                style={{
                  minWidth:
                    (Object.keys(data.fields).length + (identities && selected ? 1 : 0)) * 8 +
                    'rem',
                }}
              >
                <thead>
                  <tr>
                    {Object.keys(data.fields).map((k) => (
                      <th key={k}>
                        {k}
                        <input
                          className="ab-input"
                          type="search"
                          aria-label={'筛选 ' + k}
                          value={columns[k] || ''}
                          data-empty={!columns[k] || undefined}
                          onChange={(e) => {
                            setColumns({ ...columns, [k]: e.target.value })
                            setPage(0)
                          }}
                        />
                      </th>
                    ))}
                    {identities && selected && <th>身份关联</th>}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row) => {
                    const key = JSON.stringify(
                      Object.fromEntries(data.primary.map((k) => [k, row[k]])),
                    )
                    return (
                      <tr key={key}>
                        {Object.keys(data.fields).map((k) => (
                          <td key={k}>{cell(row, key, k)}</td>
                        ))}
                        {identities && selected && (
                          <td>
                            <Btn
                              small
                              disabled={busy}
                              onClick={() =>
                                write('groups', {
                                  action: 'link',
                                  groupId: selected.id,
                                  platform: row.platform,
                                  id: row.id,
                                })
                              }
                            >
                              {'关联到 ' + selected.name}
                            </Btn>
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {data?.table === table && !data.rows.length && <p className="ab-muted">没有匹配的记录</p>}
          <div className="ab-db-pager">
            <Btn small disabled={!page} onClick={() => setPage(page - 1)}>
              上一页
            </Btn>
            <span>{'第 ' + (page + 1) + ' 页'}</span>
            <Btn small disabled={!data?.more} onClick={() => setPage(page + 1)}>
              下一页
            </Btn>
          </div>
        </Card>
      </div>
    </div>
  )
}
