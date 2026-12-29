import { usePageEdit } from '../../core/ui/page-edits.ts'
import React from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { useEffect, useState } from '../../core/ui/react.ts'
import { rankNames } from '../../../src/core/config/permissions.ts'
import { get, post } from '../../core/api/api.ts'
import { Btn, Card, Pending, Row, Select } from '../../core/ui/ui.ts'

interface Entry {
  kind: 'user'
  platform: string
  botId: string
  id: string
  alias: string
  level: number | null
  name?: string
  effective?: number
  owner?: boolean
}
const pageSize = 25
const empty = (): Entry => ({
  kind: 'user',
  platform: '',
  botId: '',
  id: '',
  alias: '',
  level: null,
})

function Editor({ initial, existing, onClose, onSave }) {
  const [value, setValue] = useState(initial as Entry)
  const managed = existing && (value.owner || value.level >= 4)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (key: string, next) => setValue((current) => ({ ...current, [key]: next }))
  const field = (label: string, key: string, fixed = false) => (
    <Row label={label}>
      <FieldControl
        className="ab-input"
        aria-label={label}
        value={value[key]}
        disabled={busy || managed || (existing && fixed)}
        onChange={(e) => set(key, e.target.value)}
        data-empty={(value[key] ?? '') === '' || undefined}
      />
    </Row>
  )
  const write = async (action: string) => {
    setBusy(true)
    const result = await post('/panel/identities/edit', { ...value, action })
      .catch(error => ({ ok: false, message: error.message }))
    setBusy(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    onSave()
    return true
  }
  usePageEdit(!managed && JSON.stringify(initial) !== JSON.stringify(value), {
    label: '平台权限', save: () => write('save'),
    discard() { setValue(initial); setError('') },
  })
  return (
    <Card title={existing ? '编辑权限' : '添加权限'}>
      {field('平台', 'platform', true)}
      {field('机器人实例', 'botId', true)}
      {field('平台 ID', 'id', true)}
      {field('备注', 'alias')}
      <Row
        label="用户等级"
        hint="二级可画图、生成视频和翻唱，三级可管理表情。四级管理员拥有与主人相同的操作权限，包括本机访问和授予 1～4 级权限。机器人实例留空时，封禁覆盖此平台的所有实例。"
      >
        <Select
          ariaLabel="等级"
          value={managed ? '' : String(value.level ?? '')}
          disabled={busy || managed}
          options={[
            {
              value: '',
              label: managed ? rankNames[value.effective] + ' · ' + value.effective : '默认 · 1',
            },
            ...(value.botId ? [0, 1, 2, 3] : [0]).map((n) => ({
              value: String(n),
              label: n + ' · ' + rankNames[n],
            })),
          ]}
          onChange={(level) => set('level', level === '' ? null : Number(level))}
        />
      </Row>
      {error ? <p role="alert">{error}</p> : null}
      <div className="ab-flex">
        <Btn disabled={busy} onClick={onClose}>
          {managed ? '返回' : '取消'}
        </Btn>
        {existing && !managed ? (
          <Btn disabled={busy} onClick={() => write('remove')}>
            移除记录
          </Btn>
        ) : null}
      </div>
    </Card>
  )
}

export function IdentityDirectoryPage({ onRules = null } = {}) {
  const [q, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [revision, refresh] = useState(0)
  const [editor, setEditor] = useState(null)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const params = new URLSearchParams({
        table: 'users',
        q,
        offset: String(offset),
        limit: String(pageSize),
      })
      const result = await get('/panel/identities?' + params)
      if (!alive) return
      setError(result.ok ? '' : result.message)
      if (result.ok) setData(result)
      timer = setTimeout(poll, 3500)
    }
    setData(null)
    void poll()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q, offset, revision])
  if (editor)
    return (
      <Editor
        initial={editor.value}
        existing={editor.existing}
        onClose={() => setEditor(null)}
        onSave={() => {
          setEditor(null)
          refresh((n) => n + 1)
        }}
      />
    )
  return (
    <Card
      title="平台权限"
      desc="同一机器人在私聊和群聊共用用户等级。会话须先通过黑白名单，具体功能由分级矩阵和插件设置共同控制。"
    >
      <div className="ab-flex">
        <FieldControl
          className="ab-input"
          aria-label="搜索身份"
          placeholder="查找 ID、名称或备注"
          value={q}
          onChange={(e) => {
            setQuery(e.target.value)
            setOffset(0)
          }}
          data-empty={(q ?? '') === '' || undefined}
        />
        <Btn onClick={() => setEditor({ existing: false, value: empty() })}>添加</Btn>
      </div>
      {error ? <p role="alert">{error}</p> : null}
      {!data ? (
        <Pending label="正在读取账号" />
      ) : !data.rows.length ? (
        <p className="ab-muted">没有匹配的记录</p>
      ) : null}
      {(data?.rows ?? []).map((row: Entry) => (
        <div
          className="ab-identity-row"
          key={JSON.stringify([row.platform, row.botId, row.kind, row.id])}
        >
          <b title={row.alias || row.name || row.id}>
            {row.alias || row.name || row.id}
            {row.alias && row.name && row.alias !== row.name && <small>（{row.name}）</small>}
          </b>
          <small>{row.platform + ' · ' + (row.botId || '所有实例')}</small>
          <small>{'用户 · ' + row.id}</small>
          <div className="ab-flex">
          {row.botId && onRules && <Btn small onClick={() => onRules(row)}>权限详情</Btn>}
          <Btn small onClick={() => setEditor({ existing: true, value: row })}>
            {row.effective === 0 ? '受限用户' : rankNames[row.effective] + ' · ' + row.effective}
          </Btn>
          </div>
        </div>
      ))}
      {offset || data?.more ? (
        <div className="ab-flex">
          <Btn small disabled={!offset} onClick={() => setOffset(Math.max(0, offset - pageSize))}>
            上一页
          </Btn>
          <Btn small disabled={!data?.more} onClick={() => setOffset(offset + pageSize)}>
            下一页
          </Btn>
        </div>
      ) : null}
    </Card>
  )
}
