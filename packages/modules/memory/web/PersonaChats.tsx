import { usePageEdit } from '../../../../client/core/ui/page-edits.ts'
import React from '../../../../client/core/ui/react.ts'
import { AreaControl, FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { askDialog } from '../../../../client/core/ui/dialog.ts'
import { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { usePersonApi } from './person-api.ts'
import { timeAgo } from '../../../../client/core/ui/format.ts'
import { gistSource, memoryDate } from '../../../../client/core/memory.ts'
import { Btn, Card, Empty, Row, Seg, Select, cx } from '../../../../client/core/ui/ui.ts'
import { InsightCard } from './MemoryCards.tsx'
import { GistLine } from './PersonaFacts.tsx'

export function PersonaChats({ toast }) {
  const { getCached } = usePersonApi()
  const [list, setList] = useState(null)
  const [error, setError] = useState('')
  const load = async () => {
    const r = await getCached('/memory/chats')
    if (!r.ok) {
      setError(r.message || '群印象没读出来')
      return
    }
    setError('')
    setList(r.list || [])
  }
  useEffect(() => {
    load()
  }, [])
  if (error) return <div className="ab-note err">{error}</div>
  if (list === null) return <Empty icon="⏳" text="加载中…" />
  if (!list.length)
    return (
      <Card title="还没有群印象">
        <Empty text="ta在群里待一阵子，就会形成自己的印象。" />
      </Card>
    )
  return (
    <div className="ab-pm-groups">
      {list.map((chat) => (
        <PersonaChatCard key={chat.chatId} chat={chat} toast={toast} onChanged={load} />
      ))}
    </div>
  )
}

export function PersonaChatCard({ chat, toast, onChanged }) {
  const { post } = usePersonApi()
  const fields = [
    ['vibe', '气氛'],
    ['topics', '常聊什么'],
    ['impression', '印象'],
  ]
  const blank = () => ({
    ...Object.fromEntries(fields.map(([key]) => [key, chat[key] || ''])),
    affinity: chat.affinity ?? 0,
    shareTopics: !!chat.shareTopics,
  })
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState(blank)
  useEffect(() => {
    setForm(blank())
  }, [chat.vibe, chat.topics, chat.impression, chat.affinity, chat.shareTopics])
  const save = async (values) => {
    const r = await post('/memory/chats/save', { chatId: chat.chatId, ...values })
    toast(r.message, r.ok ? 'ok' : 'err')
    if (r.ok) {
      setEditing(false)
      await onChanged()
    }
    return !!r.ok
  }
  const [policy, setPolicy] = useState(chat.autoUpdate ?? null)
  useEffect(() => setPolicy(chat.autoUpdate ?? null), [chat.autoUpdate])
  const policyChanged = policy !== (chat.autoUpdate ?? null)
  const fieldsChanged =
    editing &&
    (fields.some(([key]) => form[key] !== (chat[key] || '')) ||
      form.affinity !== (chat.affinity ?? 0) ||
      form.shareTopics !== !!chat.shareTopics)
  usePageEdit(policyChanged || fieldsChanged, {
    label: '群印象',
    save: () => save({ ...(fieldsChanged ? form : {}), ...(policyChanged ? { autoUpdate: policy } : {}) }),
    discard() { setPolicy(chat.autoUpdate ?? null); setForm(blank()); setEditing(false) },
  })
  const topics = String(chat.topics || '')
    .split(/[、，,；;\s]+/)
    .filter(Boolean)
  const name = chat.name || chat.channelId || chat.chatId
  if (editing)
    return (
      <div className="ab-pm-group">
        <div className="name">{name}</div>
        <div className="ab-pm-form">
          {fields.map(([key, label]) => (
            <label key={key} className="full">
              {label}
              <AreaControl
                className="ab-textarea"
                rows={2}
                value={form[key]}
                onChange={(e) => setForm({ ...form, [key]: e.target.value })}
              />
            </label>
          ))}
          <label className="full">
            群好感度 · {form.affinity}
            <FieldControl
              type="range"
              min="-100"
              max="100"
              value={form.affinity}
              onChange={(e) => setForm({ ...form, affinity: Number(e.target.value) })}
            />
          </label>
          <label className="full">
            <FieldControl
              type="checkbox"
              checked={form.shareTopics}
              onChange={(e) => setForm({ ...form, shareTopics: e.target.checked })}
            />
            与同人格下也开启此项的授权群共享近一小时话题摘要，含其他平台。原话和人物档案不共享。
          </label>
        </div>
        <div className="ab-flex">
          <Btn
            small
            kind="ghost"
            onClick={() => {
              setForm(blank())
              setEditing(false)
            }}
          >
            取消
          </Btn>
        </div>
      </div>
    )
  return (
    <div className="ab-pm-group">
      <div className="name">
        {name} <small className="ab-muted">好感度 {chat.affinity ?? 0}</small>
      </div>
      <Row
        label="自动整理群印象"
        hint={chat.globalAutoUpdate === false ? '全局记忆或群印象已关闭' : '关闭后保留现有内容，仍可手动编辑'}
      >
        <Seg
          value={policy == null ? 'inherit' : policy ? 'on' : 'off'}
          options={[
            { value: 'inherit', label: '跟随全局' },
            { value: 'on', label: '开启' },
            { value: 'off', label: '关闭' },
          ]}
          onChange={value => setPolicy(value === 'inherit' ? null : value === 'on')}
        />
      </Row>
      <div className={cx('vibe', !chat.vibe && 'empty')}>{chat.vibe || '还说不上来是什么气氛'}</div>
      {topics.length ? (
        <div className="chips">
          {topics.slice(0, 8).map((t) => (
            <span key={t} className="ab-pm-chip">
              {t}
            </span>
          ))}
        </div>
      ) : null}
      {!!chat.glimpses?.length && (
        <section className="ab-pm-glimpses">
          <strong>短期话题见闻</strong>
          {chat.glimpses.map(g => (
            <div key={g.at + g.kind}>
              <span className="ab-pm-chip">{g.kind === 'friend' ? '相处' : '话题'}</span>
              <span>{g.text}</span>
              <small>{timeAgo(g.at)}</small>
            </div>
          ))}
        </section>
      )}
      {chat.impression ? <div className="note">{chat.impression}</div> : null}
      <details className="ab-small">
        <summary>{`相处经验 ${(chat.insights || []).length} 条`}</summary>
        <div style={{ marginTop: 8 }}>
          <InsightCard
            p={{ key: chat.chatId, list: chat.insights || [] }}
            style={chat.styles || []}
            toast={toast}
            onSaved={onChanged}
          />
        </div>
      </details>
      <div className="foot">
        <span>{memoryDate(chat.updatedAt) + ' 更新'}</span>
        <span>
          <Button variant="plain" type="button" className="ab-pm-link" onClick={() => setEditing(true)}>
            编辑
          </Button>
          <Button variant="plain"
            type="button"
            className="ab-pm-link danger"
            onClick={async () => {
              const r = await askDialog({
                title: '清空群印象',
                message: '将清空本群的气氛、话题、印象、相处经验和说话习惯。聊天记录、个人印象和其他记忆会保留。',
                check: chat.autoUpdate === false ? undefined : '同时关闭自动整理群印象',
                defaultChecked: false,
                accept: '清空',
              })
              if (r.action === 'accept')
                return save({ clearAll: true, ...(r.checked ? { autoUpdate: false } : {}) })
            }}
          >
            清空
          </Button>
        </span>
      </div>
    </div>
  )
}

export function PersonaTimeline({ toast }) {
  const { getCached } = usePersonApi()
  const [list, setList] = useState(null)
  const [error, setError] = useState('')
  const [chat, setChat] = useState('')
  const [level, setLevel] = useState('')
  const [kind, setKind] = useState('')
  const [platform, setPlatform] = useState('')
  const [hasMore, setHasMore] = useState(false)
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(false)
  const [facets, setFacets] = useState({ chats: [], platforms: [] })
  const load = async (append = false) => {
    const offset = append && list ? list.length : 0
    const p = new URLSearchParams({ limit: '50', offset: String(offset) })
    if (chat) p.set('chatId', chat)
    if (level) p.set('level', level)
    if (kind) p.set('kind', kind)
    if (platform) p.set('platform', platform)
    const r = await getCached('/memory/timeline?' + p.toString())
    if (!r.ok) {
      setError(r.message || '时间轴没读出来')
      return
    }
    setError('')
    const next = r.list || []
    setList((prev) => (append ? [...(prev || []), ...next] : next))
    setHasMore(Boolean(r.hasMore))
    setTotal(Number(r.total) || 0)
    if (r.facets) setFacets({ chats: r.facets.chats || [], platforms: r.facets.platforms || [] })
  }
  const loadMore = async () => {
    if (busy || !hasMore) return
    setBusy(true)
    try {
      await load(true)
    } finally {
      setBusy(false)
    }
  }
  const removeGist = (id) => {
    const nextLoaded = Math.max(0, (list || []).length - 1)
    const nextTotal = Math.max(0, total - 1)
    setList((prev) => (prev || []).filter((g) => g.id !== id))
    setTotal(nextTotal)
    setHasMore(nextTotal > nextLoaded)
  }
  useEffect(() => {
    load(false)
  }, [chat, level, kind, platform])
  if (error) return <div className="ab-note err">{error}</div>
  if (list === null) return <Empty icon="⏳" text="加载中…" />
  const chats = facets.chats.length
    ? facets.chats
    : [...new Set(list.map((g) => g.chatId).filter(Boolean))]
  const platforms = facets.platforms.length
    ? facets.platforms
    : [...new Set(list.flatMap((g) => g.platforms || []))].sort()
  return (
    <Card title="时间轴" desc="聊过的梗概和看过的内容，都能在这里翻一翻。">
      <div className="ab-pm-filters ab-timeline-filters">
        <Select
          ariaLabel="筛选经历类型"
          value={kind}
          options={[
            { value: '', label: '全部经历' },
            { value: 'gist', label: '聊天的梗概' },
            { value: 'seen', label: '看过的内容' },
          ]}
          onChange={(value) => {
            setKind(value)
            setLevel('')
          }}
        />
        <Select
          ariaLabel="筛选平台"
          value={platform}
          options={[
            { value: '', label: '全部平台' },
            ...platforms.map((id) => ({ value: id, label: id })),
          ]}
          onChange={setPlatform}
        />
        <Select
          ariaLabel="筛选聊天"
          value={chat}
          options={[
            { value: '', label: '全部聊天' },
            ...chats.map((id) => ({ value: id, label: gistSource(id) })),
          ]}
          onChange={setChat}
        />
        <Select
          ariaLabel="筛选层级"
          value={level}
          disabled={kind === 'seen'}
          options={[
            { value: '', label: '全部' },
            { value: '1', label: '梗概' },
            { value: '2', label: '印象' },
          ]}
          onChange={setLevel}
        />
      </div>
      {list.length ? (
        <GistLine
          list={list}
          toast={toast}
          onChanged={() => load(false)}
          onDeleted={removeGist}
          showFrom={!chat}
        />
      ) : (
        <Empty
          text={total ? '没有符合条件的记录。' : '还没有压缩过的记忆，流水到期后会慢慢出现。'}
        />
      )}
      {hasMore ? (
        <div className="ab-flex" style={{ marginTop: 8 }}>
          <Btn small kind="ghost" disabled={busy} onClick={loadMore}>
            {busy ? '加载中…' : `加载更多（已显示 ${list.length}/${total}）`}
          </Btn>
        </div>
      ) : null}
    </Card>
  )
}
