import { PageEdits, usePageEdit } from '../../../../client/core/ui/page-edits.ts'
import React from '../../../../client/core/ui/react.ts'
import { AreaControl, FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { askDialog, confirmAction, askText } from '../../../../client/core/ui/dialog.ts'
import { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { bustCache, get } from '../../../../client/core/api/api.ts'
import { MemoryAccounts, PersonBot, usePersonApi } from './person-api.ts'
import { timeAgo } from '../../../../client/core/ui/format.ts'
import {
  PERSON_FIELDS,
  PersonFace,
  gistLevel,
  gistSource,
  memoryDate,
  memoryEnded,
  personName,
} from '../../../../client/core/memory.ts'
import { Btn, Card, Empty, Row, Seg, Select, cx } from '../../../../client/core/ui/ui.ts'
import { InsightCard } from './MemoryCards.tsx'

function BotPersonaMemory({ toast, children = null, page = 'wall' }) {
  const edits = React.useContext(PageEdits)
  const [bots, setBots] = useState([])
  const [key, setKey] = useState('')
  useEffect(() => {
    get('/memory/bots').then((r) => {
      if (r.ok) setBots(r.bots)
    })
  }, [])
  const visible = key ? bots.filter(b => b.key === key) : bots
  return (
    <>
      {bots.length > 0 && (
        <Card>
          <Row label="查看机器人档案" hint={!key && bots.length > 1 && page === 'entries' ? '选择具体机器人可新增、导入和整理记忆。' : undefined}>
            <Select
              value={key}
              onChange={async value => { if (!edits || await edits.confirmLeave()) setKey(value) }}
              options={[
                { value: '', label: '全部机器人' },
                ...bots.map((b) => ({ value: b.key, label: b.platform + ' · ' + b.botId })),
              ]}
            />
          </Row>
        </Card>
      )}
      {(bots.length ? visible : [undefined]).map(bot => (
        <PersonBot.Provider key={bot?.key || 'default'} value={bot}>
          {!key && bots.length > 1 && <h3>{bot.platform} · {bot.botId}</h3>}
          <MemoryAccounts.Provider value={{ bots, current: bot?.key || '', overview: !key && bots.length > 1 }}>
            {children || <PersonaMemory toast={toast} page={page} />}
          </MemoryAccounts.Provider>
        </PersonBot.Provider>
      ))}
    </>
  )
}

function PersonaMemory({ toast, page }) {
  const { post } = usePersonApi()
  const openCardsDir = async () => {
    const r = await post('/persona/cards/open', {})
    toast(r.message || (r.ok ? '已打开人物卡目录' : '打开失败'), r.ok ? 'ok' : 'err')
  }
  return (
    <div className="ab-pm">
      <div
        className="ab-pm-head ab-flex"
        style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
      >
        <Btn small kind="ghost" onClick={openCardsDir}>
          打开人物卡目录
        </Btn>
      </div>
      {page === 'wall' ? (
        <PersonaWall toast={toast} />
      ) : page === 'chats' ? (
        <PersonaChats toast={toast} />
      ) : (
        <PersonaTimeline toast={toast} />
      )}
      <MemoryPlatforms />
    </div>
  )
}

function MemoryPlatforms() {
  const { get } = usePersonApi()
  const [list, setList] = useState(null)
  const [error, setError] = useState('')
  const load = async () => {
    try {
      const r = await get('/memory/platforms')
      if (!r.ok) throw new Error(r.message || '来源统计没读出来')
      setList(r.list || [])
      setError('')
    } catch (e) {
      setError(e.message)
    }
  }
  useEffect(() => {
    load()
  }, [])
  const names = { qq: 'QQ', douyin: '抖音', bili: 'B站', heybox: '小黑盒', unknown: '来源未知' }
  return (
    <Card
      title="来源平台"
      desc="统计目前可用的记录，已忘和停记内容不计；多来源梗概在每个来源各计一次。"
      right={
        <Btn small kind="ghost" onClick={load}>
          刷新
        </Btn>
      }
    >
      {error ? (
        <div className="ab-note err">{error}</div>
      ) : list === null ? (
        <div className="ab-muted">读取中…</div>
      ) : !list.length ? (
        <div className="ab-muted">还没有记录</div>
      ) : (
        <div className="ab-pm-platforms">
          <table className="ab-table num">
            <thead>
              <tr>
                {['平台', '原话', '梗概 / 印象', '看过的内容'].map((x) => (
                  <th key={x} scope="col">
                    {x}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.platform}>
                  <td>{names[p.platform] || p.platform}</td>
                  <td>{p.episodes}</td>
                  <td>{p.gists}</td>
                  <td>{p.seen}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

function RelatedMemories({ m }) {
  const { get } = usePersonApi()
  const [open, setOpen] = useState(false)
  const [list, setList] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    if (!open)
      return () => {
        alive = false
      }
    setList(null)
    setError('')
    get(
      '/memory/related?id=' +
        encodeURIComponent(m.id) +
        '&kind=' +
        encodeURIComponent(m.kind || ''),
    )
      .then((r) => {
        if (!alive) return
        if (!r.ok) setError(r.message || '相关记忆没读出来')
        else setList(r.list || [])
      })
      .catch((e) => {
        if (alive) setError(e.message)
      })
    return () => {
      alive = false
    }
  }, [open, m.id, m.text, m.related, m.at])
  return (
    <div className="ab-pm-related">
      {!open && (m.relatedItems || []).length ? (
        <div className="ab-muted">
          {m.relatedItems.map((r) => (
            <div key={r.id}>
              {'相关：' + r.text + (r.validityText ? '（' + r.validityText + '）' : '')}
            </div>
          ))}
        </div>
      ) : null}
      <Button variant="plain"
        type="button"
        className="ab-pm-link"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? '收起相关记忆' : '看看相关记忆'}
      </Button>
      {open ? (
        <div aria-live="polite">
          {error ? (
            <div className="ab-note err">{error}</div>
          ) : list === null ? (
            '查找中…'
          ) : !list.length ? (
            <div className="ab-muted">暂时没有相关的记忆</div>
          ) : (
            list.map((it) => (
              <article key={it.id}>
                <div className="text">{it.displayText || it.text}</div>
                <div className="ab-muted">
                  {[
                    it.reason,
                    memoryDate(it.saidAt || it.at),
                    it.chatId ? gistSource(it.chatId) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </article>
            ))
          )}
        </div>
      ) : null}
    </div>
  )
}

function PersonaWall({ toast }) {
  const edits = React.useContext(PageEdits)
  const select = async id => { if (!edits || await edits.confirmLeave()) setSelected(id) }
  const { getCached } = usePersonApi()
  const [list, setList] = useState(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('')
  const [tag, setTag] = useState('')
  const [status, setStatus] = useState('')
  const [selected, setSelected] = useState('')
  const load = async () => {
    const r = await getCached('/persona/overview')
    if (!r.ok) {
      setError(r.message || '人物列表没读出来')
      return
    }
    setError('')
    setList(r.list || [])
    setSelected((cur) =>
      (r.list || []).some((p) => p.qq === cur)
        ? cur
        : (window.innerWidth > 760 && r.list?.[0]?.qq) || '',
    )
  }
  useEffect(() => {
    load()
  }, [])
  if (error) return <div className="ab-note err">{error}</div>
  if (list === null) return <Empty icon="⏳" text="加载中…" />
  if (!list.length)
    return (
      <Card title="还没有人物记忆">
        <Empty icon="🌱" text="聊过一段时间后，ta记住的人会慢慢出现在这里。" />
      </Card>
    )
  const q = query.trim().toLowerCase()
  const groups = [
    ...new Map<string, string>(
      list.flatMap((p: any) => (p.groups || []).map((g) => [g.id, g.name])),
    ).entries(),
  ].sort((a, b) => a[1].localeCompare(b[1]))
  const tags = [...new Set<string>(list.flatMap((p: any) => p.tags || []))].sort((a, b) => {
    const rank = (x) => (x === '喜欢' ? 0 : x === '讨厌' ? 1 : 2)
    return rank(a) - rank(b) || a.localeCompare(b)
  })
  const visible = list.filter(
    (p) =>
      (!q ||
        [p.qq, p.name, p.alias, p.style, p.persona, p.handle, p.text, ...(p.tags || [])].some((v) =>
          String(v || '')
            .toLowerCase()
            .includes(q),
        )) &&
      (!group || (p.groups || []).some((g) => g.id === group)) &&
      (!tag || (p.tags || []).includes(tag)) &&
      (!status ||
        (status === 'owner'
          ? p.isOwner
          : status === 'active'
            ? p.lastActive >= Date.now() - 7 * 86400_000
            : status === 'relations'
              ? p.hasRelations
              : p.hasInsights)),
  )
  return (
    <div className={cx('ab-pm-split', selected && 'open')}>
      <div className="ab-pm-list">
        <div
          className="ab-pm-search"
          style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minWidth: 0 }}
        >
          <FieldControl
            className="ab-input"
            style={{ flex: '1 1 140px', minWidth: 0 }}
            placeholder={`在 ${list.length} 个人里找`}
            aria-label="搜索人物"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {[
            [group, setGroup, '所有群', groups],
            [tag, setTag, '所有标签', tags.map((x) => [x, x])],
            [
              status,
              setStatus,
              '所有状态',
              [
                ['owner', '主人'],
                ['active', '最近 7 天活跃'],
                ['relations', '有人物关系'],
                ['insights', '有相处经验'],
              ],
            ],
          ].map(([value, set, label, options]) => (
            <Select
              key={label}
              ariaLabel={label}
              value={value}
              onChange={set}
              options={[
                { value: '', label },
                ...options.map(([v, text]) => ({ value: v, label: text })),
              ]}
            />
          ))}
        </div>
        <div className="ab-pm-rows">
          {visible.length ? (
            visible.map((p) => (
              <Button variant="plain"
                key={p.qq}
                type="button"
                className={cx('ab-pm-row', p.qq === selected && 'on')}
                onClick={() => select(p.qq)}
              >
                <PersonFace p={p} />
                <span className="who">
                  <span className="name">
                    <span>{personName(p)}</span>
                    {p.isOwner ? <span className="ab-pm-own">主人</span> : null}
                    <span
                      className={cx(
                        'ab-aff-pill',
                        (p.affinity ?? 60) < 0 && 'neg',
                        (p.affinity ?? 60) >= 75 && 'high',
                      )}
                    >
                      {`${p.affinity ?? 60} · ${p.affinityLabel || '友善'}`}
                    </span>
                  </span>
                  <span className="line" style={{ display: 'block' }}>
                    {p.persona || p.style || p.text || `记得 ${p.notes} 件事`}
                  </span>
                  {p.platforms?.length || p.tags?.length ? (
                    <span className="line" style={{ display: 'block' }}>
                      {[...(p.platforms || []), ...(p.tags || [])].join(' · ')}
                    </span>
                  ) : null}
                </span>
              </Button>
            ))
          ) : (
            <Empty text="没找到这个人" />
          )}
        </div>
      </div>
      {selected ? (
        <PersonaDetail
          key={selected}
          qq={selected}
          toast={toast}
          back={() => select('')}
          onChanged={load}
        />
      ) : (
        <div className="ab-pm-detail">
          <Empty text="选一个人看看" />
        </div>
      )}
    </div>
  )
}

function PersonMemoryReset({ qq, toast, onDone = undefined }) {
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

function PersonaDetail({ qq, toast, back, onChanged }) {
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
  const affinityPct = Math.max(0, Math.min(100, ((affinityScore + 100) / 200) * 100))
  const affinityEvents = [...(p.affinityEvents || [])].reverse()
  const traits = [
    ['birthday', '生日'],
    ['style', '说话方式'],
    ['persona', '性格'],
    ['handle', '怎么相处'],
  ]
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
      <Card
        title="好感度"
        desc="范围 -100 ~ 100（默认 60；0 以下为讨厌；-100~-90 与 90~100 呈非均匀逼近，极难抵达）。每条横向记录代表一次变化。"
        right={
          <span
            className={cx('ab-aff-pill', affinityScore < 0 && 'neg', affinityScore >= 75 && 'high')}
          >
            {`${affinityScore} · ${p.affinityLabel || '友善'}`}
          </span>
        }
      >
        <div className="ab-aff-bar" aria-label={`好感度 ${affinityScore}`}>
          <div className="ab-aff-zone-neg" />
          <div className="ab-aff-tick" style={{ left: '5%' }} title="-90" />
          <div className="ab-aff-tick mid" style={{ left: '50%' }} title="0" />
          <div className="ab-aff-tick" style={{ left: '95%' }} title="90" />
          <div
            className={cx('ab-aff-marker', affinityScore < 0 && 'neg')}
            style={{ left: `${affinityPct}%` }}
          />
        </div>
        <div className="ab-aff-scale">
          <span>-100</span>
          <span>-90</span>
          <span>0（分界）</span>
          <span>90</span>
          <span>100</span>
        </div>
        <div className="ab-flex" style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          <FieldControl
            className="ab-input sm"
            type="number"
            min={-100}
            max={100}
            step={1}
            aria-label="好感度数值"
            value={affScore}
            disabled={Boolean(p.noMemory && !p.isOwner)}
            onChange={(e) => setAffScore(e.target.value)}
          />
          <FieldControl
            className="ab-input"
            style={{ flex: '1 1 160px', minWidth: 0 }}
            placeholder="调整原因（可选）"
            aria-label="好感度调整原因"
            value={affReason}
            disabled={Boolean(p.noMemory && !p.isOwner)}
            onChange={(e) => setAffReason(e.target.value)}
          />
        </div>
        {affinityEvents.length ? (
          <div className="ab-aff-events" style={{ marginTop: 12 }}>
            {affinityEvents.slice(0, 30).map((ev, idx) => {
              const positive = Number(ev.delta) > 0
              const negative = Number(ev.delta) < 0
              const deltaText = positive ? `+${ev.delta}` : String(ev.delta)
              return (
                <div
                  key={`${ev.at}-${idx}`}
                  className={cx('ab-aff-strip', positive && 'pos', negative && 'neg')}
                >
                  <span className="ab-aff-delta">{deltaText}</span>
                  <span className="ab-aff-range">{`${ev.from} → ${ev.to}`}</span>
                  <span className="ab-aff-reason">{ev.reason || '互动变化'}</span>
                  <span className="ab-aff-time">{ev.at ? timeAgo(ev.at) : ''}</span>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="ab-muted ab-small" style={{ marginTop: 10 }}>
            还没有好感度变化记录（默认初始 60）。
          </div>
        )}
      </Card>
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
      {editing ? (
        <Card title="编辑印象">
          <div className="ab-pm-form">
            {PERSON_FIELDS.map(([key, label]) => (
              <label key={key} className={key === 'text' ? 'full' : ''}>
                {label}
                <AreaControl
                  className="ab-textarea"
                  rows={key === 'text' ? 3 : 2}
                  value={form[key]}
                  onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
          <div className="ab-pm-trait" style={{ marginTop: 10 }}>
            <div className="k">标签（最多 8 个，每个 8 字）</div>
            <div className="ab-flex" style={{ flexWrap: 'wrap', gap: 6 }}>
              {form.tags.map((t) => (
                <Btn
                  key={t}
                  small
                  onClick={() => setForm({ ...form, tags: form.tags.filter((x) => x !== t) })}
                >
                  {t + ' ×'}
                </Btn>
              ))}
              {['喜欢', '讨厌']
                .filter((t) => !(p.isOwner && t === '讨厌'))
                .map((t) => (
                  <Btn
                    key={t}
                    small
                    onClick={() => {
                      const rest = form.tags.filter((x) => x !== '喜欢' && x !== '讨厌')
                      if (!form.tags.includes(t) && rest.length >= 8)
                        return toast('标签已满', 'err')
                      setForm({
                        ...form,
                        tags: form.tags.includes(t)
                          ? form.tags.filter((x) => x !== t)
                          : [...rest, t],
                      })
                    }}
                  >
                    {t}
                  </Btn>
                ))}
              <FieldControl
                className="ab-input sm"
                style={{ minWidth: 0, maxWidth: '100%' }}
                value={tagInput}
                placeholder="新标签"
                maxLength={16}
                onChange={(e) => setTagInput(e.target.value)}
              />
              <Btn
                small
                onClick={() => {
                  const t = tagInput.trim()
                  if (
                    !t ||
                    [...t].length > 8 ||
                    form.tags.includes(t) ||
                    form.tags.length >= 8 ||
                    (p.isOwner && t === '讨厌')
                  )
                    return toast('标签重复、过长或已满', 'err')
                  setForm({
                    ...form,
                    tags: [
                      ...form.tags.filter(
                        (x) => !(['喜欢', '讨厌'].includes(t) && ['喜欢', '讨厌'].includes(x)),
                      ),
                      t,
                    ],
                  })
                  setTagInput('')
                }}
              >
                添加
              </Btn>
            </div>
          </div>
        </Card>
      ) : (
        <div className="ab-pm-traits">
          {traits.map(([key, label]) => (
            <div key={key} className="ab-pm-trait">
              <div className="k">{label}</div>
              <div className={cx('v', !p[key] && 'empty')}>{p[key] || '还不了解'}</div>
            </div>
          ))}
        </div>
      )}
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

function PersonaFact({ m, tiers = [], toast, onChanged, onDeleted, onEdited, onRestored }) {
  const { post } = usePersonApi()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(m.text || '')
  const [tierValue, setTierValue] = useState(m.tier)
  useEffect(() => {
    setText(m.text || '')
    setTierValue(m.tier)
  }, [m.text, m.tier])
  const save = async () => {
    if (!text.trim()) throw Error('事实内容不能为空')
    const r = await post('/memory/update', {
      id: m.id,
      text: text.trim(),
      ...(tierValue !== m.tier && tierValue !== undefined ? { tier: tierValue } : {}),
    })
    toast(r.ok ? '改好了' : r.message, r.ok ? 'ok' : 'err')
    if (!r.ok) return
    setEditing(false)
    if (onEdited) onEdited(m.id, text.trim())
    else await onChanged()
    return true
  }
  usePageEdit(editing && (text !== (m.text || '') || tierValue !== m.tier), {
    label: '事实记忆', save,
    discard() { setText(m.text || ''); setTierValue(m.tier); setEditing(false) },
  })
  const remove = async () => {
    if (!(await confirmAction('删除这条？'))) return
    const r = await post('/memory/delete', { id: m.id })
    toast(r.ok ? '删掉了' : r.message, r.ok ? 'ok' : 'err')
    if (r.ok) {
      if (onDeleted) onDeleted(m.id)
      else await onChanged()
    }
  }
  const restore = async () => {
    const r = await post('/memory/restore', { id: m.id })
    toast(r.ok ? '恢复了' : r.message, r.ok ? 'ok' : 'err')
    if (!r.ok) return
    if (onRestored) onRestored(m.id)
    else await onChanged()
  }
  const tierLabel =
    m.tierLabel ||
    { 4: '短暂', 1: '琐碎', 5: '小事', 2: '一般', 3: '重要', 0: '永久', core: '永久' }[m.tier] ||
    ''
  const tier =
    tierLabel + (m.tierDays !== null && m.tierDays !== undefined ? ` · ${m.tierDays}天` : '')
  const status = { hearsay: '听说', guess: '可能' }[m.status]
  return (
    <div className={cx('ab-pm-fact', memoryEnded(m) && 'old')}>
      <span
        className={cx('ab-pm-dot', m.tier !== undefined && m.tier !== 'core' && 't' + m.tier)}
        aria-hidden="true"
      />
      <div className="main">
        {editing ? (
          <div>
            <AreaControl
              className="ab-textarea"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                minHeight: 60,
                fontFamily: 'inherit',
              }}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="ab-flex" style={{ marginTop: 6 }}>
              {m.tier !== 'core' ? (
                <Select
                  ariaLabel="事实档位"
                  value={String(tierValue ?? '')}
                  options={[
                    ...(m.tier === undefined ? [{ value: '', label: '沿用原有遗忘方式' }] : []),
                    ...tiers.map((t) => ({
                      value: String(t.id),
                      label: t.label + (t.days === null ? '' : ' · ' + t.days + '天'),
                    })),
                  ]}
                  onChange={(value) => setTierValue(value === '' ? undefined : Number(value))}
                />
              ) : null}
              <Btn
                small
                kind="ghost"
                onClick={() => {
                  setText(m.text || '')
                  setTierValue(m.tier)
                  setEditing(false)
                }}
              >
                取消
              </Btn>
            </div>
          </div>
        ) : (
          <div className="text">{m.displayText || m.text}</div>
        )}
        {!editing ? (
          <div className="sub">
            <span>{m.validityText || memoryDate(m.saidAt || m.at)}</span>
            {Number.isFinite(m.strength) && (
              <span
                className="ab-muted ab-small"
                title="重要度表示基础权重，强度随时间衰减，提及相关内容时会恢复。"
              >
                基础重要度 {Math.round((m.importance ?? 0.5) * 100)}% · 当前强度{' '}
                {Math.round(m.strength * 100)}%
              </span>
            )}
            {tier ? <span className="ab-pm-tag">{tier}</span> : null}
            {status ? <span className="ab-pm-tag warn">{status}</span> : null}
            {memoryEnded(m) && m.supersededText ? (
              <span>{'现在是：' + m.supersededText}</span>
            ) : null}
          </div>
        ) : null}
        {!editing ? <RelatedMemories m={m} /> : null}
      </div>
      {!editing ? (
        <div className="ab-pm-acts">
          {memoryEnded(m) ? (
            <Button variant="plain" type="button" className="ab-pm-link" onClick={restore}>
              恢复
            </Button>
          ) : (
            <Button variant="plain" type="button" className="ab-pm-link" onClick={() => setEditing(true)}>
              改
            </Button>
          )}
          <Button variant="plain" type="button" className="ab-pm-link danger" onClick={remove}>
            删
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function GistLine({ list, toast, onChanged, onDeleted, showFrom = false }) {
  const { post } = usePersonApi()
  const remove = async (g) => {
    if (!(await confirmAction('删除这条' + gistLevel(g) + '？'))) return
    const r = await post(g.kind === 'seen' ? '/memory/delete' : '/memory/gists/delete', {
      id: g.id,
    })
    toast(r.message, r.ok ? 'ok' : 'err')
    if (r.ok) {
      if (onDeleted) onDeleted(g.id)
      else await onChanged()
    }
  }
  let day = ''
  return (
    <div className="ab-pm-tl">
      {list.flatMap((g) => {
        const when = memoryDate(g.saidAt || g.at).split(' ')[0]
        const head =
          when !== day ? (
            <div key={'d' + g.id} className="ab-pm-tl-day">
              {when}
            </div>
          ) : null
        day = when
        return [
          head,
          <div key={g.id} className={cx('ab-pm-tl-item', Number(g.level) >= 2 && 'feel')}>
            <div className="main">
              <div className="text">{g.displayText || g.text}</div>
              <div className="from">
                {[
                  g.kind === 'seen' ? '看过的内容' : '',
                  ...(g.platforms || []),
                  showFrom && g.chatId ? gistSource(g.chatId) : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
              <RelatedMemories m={g} />
            </div>
            <div className="ab-pm-acts">
              <Button variant="plain" type="button" className="ab-pm-link danger" onClick={() => remove(g)}>
                删
              </Button>
            </div>
          </div>,
        ]
      })}
    </div>
  )
}

function PersonaChats({ toast }) {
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

function PersonaChatCard({ chat, toast, onChanged }) {
  const { post } = usePersonApi()
  const fields = [
    ['vibe', '气氛'],
    ['topics', '常聊什么'],
    ['impression', '印象'],
  ]
  const blank = () => Object.fromEntries(fields.map(([key]) => [key, chat[key] || '']))
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState(blank)
  useEffect(() => {
    setForm(blank())
  }, [chat.vibe, chat.topics, chat.impression])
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
  const fieldsChanged = editing && fields.some(([key]) => form[key] !== (chat[key] || ''))
  usePageEdit(policyChanged || fieldsChanged, {
    label: '群印象',
    save: () => save({ ...(fieldsChanged ? form : {}), ...(policyChanged ? { autoUpdate: policy } : {}) }),
    discard() { setPolicy(chat.autoUpdate ?? null); setForm(blank()); setEditing(false) },
  })
  const topics = String(chat.topics || '')
    .split(/[、，,；;\s]+/)
    .filter(Boolean)
  const name = chat.name || '群 ' + chat.chatId.slice(6)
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
      <div className="name">{name}</div>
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

function PersonaTimeline({ toast }) {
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

function RecallLog() {
  const { getCached } = usePersonApi()
  const [list, setList] = useState(null)
  const load = () => getCached('/memory/recalls?limit=10').then((r) => setList(r.list || []))
  useEffect(() => {
    load()
  }, [])
  return (
    <Card
      title="最近想起了什么"
      desc="每次回复前ta会按对方说的话翻记忆。这里能看到最近几次想起了哪几条、是因为哪几个词想起来的；想不起来的那次也会列出来。"
      right={
        <Btn
          small
          kind="ghost"
          onClick={() => {
            bustCache()
            load()
          }}
        >
          刷新
        </Btn>
      }
    >
      {!list ? (
        <Empty icon="⏳" text="加载中…" />
      ) : list.length === 0 ? (
        <Empty icon="🫧" text="还没有记录（重启后从头记）。" />
      ) : (
        <div className="ab-list">
          {list.slice(0, 10).map((r, i) => (
            <div key={i} className="ab-li">
              <div className="meta">
                {timeAgo(r.at)}
                <br />
                <span className="ab-small">
                  {String(r.where || '')
                    .replace(/^private:/, '私聊 ')
                    .replace(/^group:/, '群 ')}
                </span>
              </div>
              <div className="body">
                <div className="ab-muted ab-small">
                  {'「' + r.query.slice(0, 60) + (r.query.length > 60 ? '…' : '') + '」'}
                </div>
                {r.hits.length ? (
                  r.hits.map((x) => (
                    <div key={x.id} style={{ marginTop: 3 }}>
                      {'· ' + x.text}
                      <span className="ab-muted ab-small">
                        {'  ← ' + (x.why.join('、') || '—') + ' · ' + x.score}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="ab-muted" style={{ marginTop: 3 }}>
                    这次什么都没想起来
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

function AssocPreview({ toast }) {
  const { get } = usePersonApi()
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState(null)
  const run = async () => {
    const text = q.trim()
    if (!text) {
      toast('先输入一句话', 'err')
      return
    }
    setBusy(true)
    try {
      const r = await get('/memory/assoc/preview?q=' + encodeURIComponent(text))
      if (!r.ok) {
        toast(r.message || '预览失败', 'err')
        setData(null)
        return
      }
      setData(r)
    } catch (e) {
      toast('预览失败：' + e.message, 'err')
    } finally {
      setBusy(false)
    }
  }
  const hopTag = (n) => (n ? (n === 1 ? '第 1 跳' : `第 ${n} 跳`) : '直接命中')
  return (
    <Card title="联想预览" desc="看看「A→B→C」实际会带出什么。这里只预览，不会把记忆算作被想起过。">
      <div className="ab-flex" style={{ gap: 8 }}>
        <FieldControl
          className="ab-input"
          style={{ flex: 1 }}
          placeholder="比如：睡不好、考试、做饭"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') run()
          }}
        />
        <Btn kind="primary" small disabled={busy} onClick={run}>
          {busy ? '查询中…' : '预览'}
        </Btn>
      </div>
      {data ? (
        <div style={{ marginTop: 10 }}>
          <div className="ab-note">{`${data.query}：直接命中 ${data.counts.direct} 条，1 跳 ${data.counts.hop1} 条，2 跳 ${data.counts.hop2} 条${data.counts.hop3 ? `，3 跳 ${data.counts.hop3} 条` : ''}（当前设置：${data.hops} 跳上限、最多 ${data.recall} 条）`}</div>
          {data.items.length === 0 ? (
            <Empty text="没想起相关的事" />
          ) : (
            <div>
              {data.items.map((it) => (
                <div key={it.id} className="ab-row" style={{ alignItems: 'flex-start' }}>
                  <div className="ab-label" style={{ flex: 1 }}>
                    <b>{it.text}</b>
                    <small>
                      {hopTag(it.hop) +
                        (it.hop ? `　分数 ${it.score}` : '') +
                        (it.why ? `　${it.why}` : '')}
                    </small>
                    {it.via ? (
                      <small className="ab-muted">
                        {'从「' +
                          ((data.items.find((x) => x.id === it.via) || {}).text || it.via) +
                          '」联想过来'}
                      </small>
                    ) : null}
                  </div>
                  <div className="ab-ctl">
                    <span className="ab-pm-tag">{hopTag(it.hop)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </Card>
  )
}

export {
  BotPersonaMemory,
  PersonaMemory,
  MemoryPlatforms,
  RelatedMemories,
  PersonaWall,
  PersonMemoryReset,
  PersonaDetail,
  PersonaFact,
  GistLine,
  PersonaChats,
  PersonaChatCard,
  PersonaTimeline,
  RecallLog,
  AssocPreview,
}
