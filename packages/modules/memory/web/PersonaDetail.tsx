import { usePageEdit } from '../../../../client/core/ui/page-edits.ts'
import React from '../../../../client/core/ui/react.ts'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { askDialog, confirmAction, askText } from '../../../../client/core/ui/dialog.ts'
import { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { usePersonApi } from './person-api.ts'
import {
  PERSON_FIELDS, PersonFace, gistSource, memoryDate, memoryEnded, personName,
} from '../../../../client/core/memory.ts'
import { Btn, Card, Empty, Row, cx } from '../../../../client/core/ui/ui.ts'
import { InsightCard } from './MemoryCards.tsx'
import { PersonaFact, GistLine } from './PersonaFacts.tsx'
import { PersonaAffinity, PersonaEditor } from './PersonaEditor.tsx'

export function PersonMemoryReset({ qq, toast, onDone = undefined }) {
  const { post } = usePersonApi()
  const [busy, setBusy] = useState(false)
  const reset = async () => {
    if (
      busy ||
      !(await confirmAction(
        `清理 ${qq} 的记忆并重开私聊？\n相关记忆会被删除，清理前的消息将退出机器人上下文。旧会话仍可在聊天平台和 DSH 中查看，权限设置会保留。`,
      ))
    )
      return
    setBusy(true)
    try {
      const result = await post('/persona/person/reset', { qq })
      toast(result.message || (result.ok ? '记忆已清理' : '清理失败'), result.ok ? 'ok' : 'err')
      if (result.ok) await onDone?.()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Btn small kind="danger" disabled={busy} onClick={reset}>
      清理记忆并重开私聊
    </Btn>
  )
}

export function PersonaDetail({ qq, toast, back, onChanged }) {
  const { post, getCached } = usePersonApi()
  const [data, setData] = useState(null)
  const [form, setForm] = useState(null)
  const [editing, setEditing] = useState(false)
  const [relationEdit, setRelationEdit] = useState(null)
  const [tagInput, setTagInput] = useState('')
  const [affScore, setAffScore] = useState('60')
  const [affReason, setAffReason] = useState('')
  const [error, setError] = useState('')
  const [notesBusy, setNotesBusy] = useState(false)
  const load = async (keepForm = false, notesLimit = 20) => {
    const n = Math.min(100, Math.max(20, Math.trunc(Number(notesLimit) || 20)))
    const r = await getCached('/persona/person?qq=' + encodeURIComponent(qq) + '&notesLimit=' + n)
    if (!r.ok) {
      setError(r.message || '人物详情没读出来')
      return
    }
    setError('')
    setData(r)
    if (!keepForm)
      setForm({
        ...Object.fromEntries(PERSON_FIELDS.map(([key]) => [key, r.person[key] || ''])),
        tags: r.person.tags || [],
      })
    if (!keepForm) setAffScore(String(r.person.affinity ?? 60))
  }
  const loadMoreNotes = async () => {
    if (notesBusy) return
    const shown = (data.notes || []).length
    if (shown >= (data.notesTotal || 0)) return
    setNotesBusy(true)
    try {
      const r = await getCached(
        '/persona/person/notes?qq=' + encodeURIComponent(qq) + '&limit=20&offset=' + shown,
      )
      if (!r.ok) return toast(r.message || '加载失败', 'err')
      setData((prev) =>
        prev ? { ...prev, notes: [...(prev.notes || []), ...(r.list || [])] } : prev,
      )
    } finally {
      setNotesBusy(false)
    }
  }
  const removeNote = (id) => {
    const gone = (data.notes || []).find((m) => m.id === id)
    const ended = gone ? memoryEnded(gone) : false
    setData((prev) =>
      prev
        ? {
            ...prev,
            notes: (prev.notes || []).filter((m) => m.id !== id),
            notesTotal: Math.max(0, (prev.notesTotal || 1) - 1),
            notesLive: Math.max(0, (prev.notesLive || 0) - (ended ? 0 : 1)),
            notesOld: Math.max(0, (prev.notesOld || 0) - (ended ? 1 : 0)),
          }
        : prev,
    )
  }
  const removeGist = (id) =>
    setData((prev) =>
      prev ? { ...prev, gists: (prev.gists || []).filter((g) => g.id !== id) } : prev,
    )
  const editNote = (id, text) =>
    setData((prev) =>
      prev
        ? {
            ...prev,
            notes: (prev.notes || []).map((m) =>
              m.id === id ? { ...m, text, displayText: text } : m,
            ),
          }
        : prev,
    )
  const restoreNote = (id) =>
    setData((prev) =>
      prev
        ? {
            ...prev,
            notes: (prev.notes || []).map((m) =>
              m.id === id
                ? { ...m, invalidAt: undefined, validUntil: undefined, validityText: '' }
                : m,
            ),
            notesLive: (prev.notesLive || 0) + 1,
            notesOld: Math.max(0, (prev.notesOld || 0) - 1),
          }
        : prev,
    )
  useEffect(() => {
    load()
  }, [qq])
  const p = data?.person
  const tagsChanged = !!form && !!p && JSON.stringify(form.tags) !== JSON.stringify(p.tags || [])
  const changed = !!form && !!p && (tagsChanged || PERSON_FIELDS.some(([key]) => form[key] !== (p[key] || '')))
  const affinityChanged = !!p && (affScore !== String(p.affinity ?? 60) || !!affReason.trim())
  usePageEdit(changed || affinityChanged, {
    label: '人物档案与好感度',
    discard() {
      setForm({ ...Object.fromEntries(PERSON_FIELDS.map(([key]) => [key, p[key] || ''])), tags: p.tags || [] })
      setAffScore(String(p.affinity ?? 60))
      setAffReason('')
    },
    async save() {
      const score = Number(affScore)
      if (affinityChanged && (!affScore.trim() || !Number.isFinite(score) || score < -100 || score > 100))
        throw Error('好感度需在 -100 到 100 之间')
      if (changed) {
        const { tags, ...fields } = form
        const result = await post('/persona/person/save', { qq, ...fields, ...(tagsChanged ? { tags } : {}) })
        if (!result.ok) throw Error(result.message || '人物档案保存失败')
        setData(prev => ({ ...prev, person: { ...prev.person, ...form } }))
        setEditing(false)
      }
      if (affinityChanged) {
        const result = await post('/persona/person/affinity', { qq, score, reason: affReason.trim() || '手动调整' })
        if (!result.ok) throw Error(result.message || '好感度保存失败')
        setAffReason('')
      }
      await load(false, Math.max(20, (data.notes || []).length))
      onChanged()
      return true
    },
  })
  if (error)
    return (
      <div className="ab-pm-detail">
        <div className="ab-note err">{error}</div>
      </div>
    )
  if (!data || !form)
    return (
      <div className="ab-pm-detail">
        <Empty icon="⏳" text="加载中…" />
      </div>
    )
  const editRelation = async (r) => {
    setRelationEdit(r.id)
    const text = await askText('按「主语 关系 宾语」修改这条关系，例如：大肥鱼 是 主人的猫', r.text)
    if (text == null) {
      setRelationEdit(null)
      return
    }
    const parts = String(text).trim().split(/\s+/)
    if (parts.length < 3) {
      toast('要写成「主语 关系 宾语」', 'err')
      setRelationEdit(null)
      return
    }
    const subj = parts.shift()
    const obj = parts.pop()
    const pred = parts.join(' ')
    const res = await post('/memory/relations/save', { ...r, subj, pred, obj })
    toast(res.message || (res.ok ? '改好了' : '没改成'), res.ok ? 'ok' : 'err')
    setRelationEdit(null)
    if (res.ok) await load(true)
  }
  const rebuild = async () => {
    if (!(data.notesLive > 0)) return toast('还没有能用来重写小档案的事实', 'err')
    if (changed && !(await confirmAction('重写会放弃还没保存的修改，继续吗？'))) return
    const r = await post('/profiles/rebuild', { qq })
    toast(r.message, r.ok ? 'ok' : 'err')
    await load(!r.ok, Math.max(20, (data.notes || []).length))
  }
  const forgetPerson = async () => {
    if (
      !(await confirmAction(
        `删除关于「${personName(p)}」的全部人物记忆？画像、事实、关系、相处经验和标签都会清掉。`,
      ))
    )
      return
    if (
      !(await confirmAction(
        '再次确认：删除后无法恢复，过去的原话也会标为已忘，不会重新提炼。继续删除吗？',
      ))
    )
      return
    const r = await post('/persona/person/delete', { qq })
    toast(r.message, r.ok ? 'ok' : 'err')
    if (r.ok) {
      back()
      onChanged()
    }
  }
  const toggleNoMemory = async (enabled) => {
    let deleteExisting = false
    if (enabled) {
      const res = await askDialog({
        title: '不再记住这个人',
        message: '开启后不再留下这个人的记忆，已有记忆也不会带进聊天。',
        accept: '确认不再记住',
        check: '同时删除已有记忆',
        defaultChecked: false,
      })
      if (res.action !== 'accept') return
      deleteExisting = Boolean(res.checked)
    }
    const r = await post('/persona/person/no-memory', { qq, enabled, deleteExisting })
    toast(r.message, r.ok ? 'ok' : 'err')
    if (r.ok) {
      setEditing(false)
      await load()
      onChanged()
    }
  }
  const affinityScore = typeof p.affinity === 'number' ? p.affinity : 60
  const notes = data.notes || []
  const live = notes.filter((m) => !memoryEnded(m))
  const old = notes.filter(memoryEnded)
  return (
    <div className="ab-pm-detail">
      <div className="ab-pm-back">
        <Btn small kind="ghost" onClick={back}>
          ← 返回名单
        </Btn>
      </div>
      <div className="ab-pm-hero">
        <PersonFace p={p} big />
        <div className="body">
          <div className="ab-flex">
            <h3>{personName(p)}</h3>
            {p.isOwner ? <span className="ab-pm-own">主人</span> : null}
            <span
              className={cx(
                'ab-aff-pill',
                affinityScore < 0 && 'neg',
                affinityScore >= 75 && 'high',
              )}
            >
              {`好感度 ${affinityScore} · ${p.affinityLabel || '友善'}`}
            </span>
            <div className="ab-spacer" />
            <Btn small kind="ghost" onClick={rebuild}>
              重写
            </Btn>
            <Btn small onClick={() => setEditing(!editing)}>
              {editing ? '收起' : '编辑'}
            </Btn>
          </div>
          <div className="meta">
            {qq + ' · ' + (p.lastActive ? memoryDate(p.lastActive) + ' 来过' : '最近没来过')}
          </div>
          <p className={cx('quote', !p.text && 'empty')}>
            {p.text || 'ta对这个人还没有整体印象。'}
          </p>
          {(p.tags || []).length ? (
            <div className="ab-pm-trait">{'标签：' + p.tags.join(' · ')}</div>
          ) : null}
        </div>
      </div>
      <PersonaAffinity affinityScore={affinityScore} p={p} affScore={affScore} setAffScore={setAffScore}
        affReason={affReason} setAffReason={setAffReason} />
      <Card
        title="是否留下记忆"
        desc="讨厌 = 不爱搭理；不再记住 = 不留记忆。两者分别设置。消息仍照常进入聊天，她能看懂当下的对话。撤销后，以后的互动会恢复记忆。"
      >
        <Row
          label="不再记住"
          hint={
            p.isOwner
              ? '主人始终会被记住。'
              : p.noMemory
                ? '已停止形成人物记忆，已有记忆也不会带进聊天。'
                : '可以随时开启或撤销。'
          }
        >
          <input
            type="checkbox"
            role="switch"
            aria-label="不再记住"
            checked={Boolean(p.noMemory && !p.isOwner)}
            disabled={p.isOwner}
            onChange={(e) => toggleNoMemory(e.target.checked)}
          />
        </Row>
        {!p.isOwner ? (
          <Btn small kind="ghost" onClick={forgetPerson}>
            删除这个人
          </Btn>
        ) : null}
        <PersonMemoryReset
          qq={qq}
          toast={toast}
          onDone={() => {
            back()
            return onChanged()
          }}
        />
      </Card>
      <PersonaEditor editing={editing} form={form} setForm={setForm} p={p} toast={toast}
        tagInput={tagInput} setTagInput={setTagInput} />
      {(data.reflections || []).map((room) => (
        <Card key={room.key} title="私聊里的相处经验" desc={room.platform + ' · ' + room.botId}>
          {room.shortTerm && <p>{'刚才聊到 · ' + room.shortTerm.text}</p>}
          <InsightCard
            p={room}
            style={room.styles}
            toast={toast}
            onSaved={() => load(true, Math.max(20, (data.notes || []).length))}
          />
        </Card>
      ))}
      {(data.relations || []).length ? (
        <Card title="人物关系">
          {data.relations.map((r) => (
            <div key={r.id} className="ab-pm-fact">
              <span className="ab-pm-dot" aria-hidden="true" />
              <div className="main">
                <div className="text">{r.text}</div>
                <div className="sub">
                  <span>{memoryDate(r.at)}</span>
                  <span>{gistSource(r.chatId)}</span>
                </div>
              </div>
              <div className="ab-pm-acts">
                <Button variant="plain"
                  type="button"
                  className="ab-pm-link"
                  disabled={relationEdit === r.id}
                  onClick={() => editRelation(r)}
                >
                  {relationEdit === r.id ? '改…' : '改'}
                </Button>
                <Button variant="plain"
                  type="button"
                  className="ab-pm-link danger"
                  onClick={async () => {
                    if (!(await confirmAction('删除这条关系？'))) return
                    const res = await post('/memory/relations/delete', { id: r.id })
                    toast(res.message, res.ok ? 'ok' : 'err')
                    if (res.ok) await load(true, Math.max(20, (data.notes || []).length))
                  }}
                >
                  删
                </Button>
              </div>
            </div>
          ))}
        </Card>
      ) : null}
      <Card title={`记得的事 ${data.notesLive ?? live.length}`.trim()}>
        {live.length ? (
          live.map((m) => (
            <PersonaFact
              key={m.id}
              m={m}
              tiers={data.factTiers}
              toast={toast}
              onChanged={() => load(true)}
              onDeleted={removeNote}
              onEdited={editNote}
              onRestored={restoreNote}
            />
          ))
        ) : (
          <Empty text="还没记住关于这个人的事。" />
        )}
        {notes.length < (data.notesTotal || 0) ? (
          <div className="ab-flex" style={{ marginTop: 8 }}>
            <Btn small kind="ghost" disabled={notesBusy} onClick={loadMoreNotes}>
              {notesBusy ? '加载中…' : `加载更多（已显示 ${notes.length}/${data.notesTotal}）`}
            </Btn>
          </div>
        ) : null}
      </Card>
      {data.gists.length ? (
        <Card title="留下的感觉">
          <GistLine
            list={data.gists}
            toast={toast}
            onChanged={() => load(true)}
            onDeleted={removeGist}
          />
        </Card>
      ) : null}
      {old.length ? (
        <details className="ab-card">
          <summary className="ab-small">{`已过时的 ${data.notesOld ?? old.length} 条${old.length < (data.notesOld || 0) ? '（已显示 ' + old.length + '）' : ''}`}</summary>
          <div style={{ marginTop: 8 }}>
            {old.map((m) => (
              <PersonaFact
                key={m.id}
                m={m}
                tiers={data.factTiers}
                toast={toast}
                onChanged={() => load(true)}
                onDeleted={removeNote}
                onEdited={editNote}
                onRestored={restoreNote}
              />
            ))}
          </div>
        </details>
      ) : null}
    </div>
  )
}
