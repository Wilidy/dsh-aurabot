import { useModelOptions } from '../../../../client/core/ui/ModelAvailability.tsx'
import { PageEdits } from '../../../../client/core/ui/page-edits.ts'
import styles from './panel.css'
import React from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { MemoryAccounts, usePersonApi } from './person-api.ts'
import { setPath, timeAgo } from '../../../../client/core/ui/format.ts'
import {
  MEMORY_PAGE_SIZE, SOURCE, memoryCapacity, memoryEnded, resizeMemoryCapacity,
} from '../../../../client/core/memory.ts'
import { ModOff, modOn } from '../../../../client/core/nav.ts'
import { Btn, Card, Empty, FieldSaved, Fold, Row, Seg, Select, useField } from '../../../../client/core/ui/ui.ts'
import { BotPersonaMemory, RecallLog } from './People.tsx'
import { MemoryImport, MemoryInherit } from './MemoryTransfer.tsx'
import { MemoryRecallSettings } from './MemoryRecallSettings.tsx'
import { StyleEditor } from './MemoryCards.tsx'
import { MemoryTuning } from './MemoryTuning.tsx'

function MemoryTab({ memoryView, setMemoryView, st, draft, setDraft, toast }) {
  const edits = React.useContext(PageEdits)
  if (!modOn(st, 'memory')) return <ModOff name="记忆" />
  const view = memoryView || 'person'
  const seg = (
    <Seg tabs={{ label: '记忆子视图', id: 'ab-memory', panel: 'ab-memory-view' }}
      value={view} onChange={async value => { if (!edits || await edits.confirmLeave()) setMemoryView(value) }} options={[
        { value: 'person', label: '人物墙' }, { value: 'chats', label: '群印象' },
        { value: 'timeline', label: '时间轴' }, { value: 'entries', label: '记忆条目' },
      ]} />
  )
  return (
    <div className="ab-memory-panel">
      <style>{styles}</style>
      <div className="ab-flex ab-memory-tabs">{seg}</div>
      <div role="tabpanel" id="ab-memory-view" aria-labelledby={'ab-memory-' + view}>
        <BotPersonaMemory toast={toast} page={view === 'person' ? 'wall' : view}>
          {view === 'entries' && (
            <MemoryPage st={st} draft={draft} setDraft={setDraft} toast={toast} />
          )}
        </BotPersonaMemory>
      </div>
    </div>
  )
}

function MemoryStyleCard({ draft, setDraft, styles, toast, loadIns }) {
  const f = useField(draft, setDraft)
  return (
    <Card
      title="说话方式"
      desc="这里记录机器人在聊天中学到的表达习惯。与特定用户或群聊有关的记录可在「人物墙」或「群印象」中查看。"
    >
      <Row
        label="使用学来的语气与相处建议"
        hint="对所有群和私聊生效。关闭后不带入回复；学习和存档继续，事实记忆不受影响。改完请保存设置。"
      >
        {f.sw('memory.adaptStyle', { title: '使用学来的语气与相处建议' })}
      </Row>
      <StyleEditor
        k="self"
        label="机器人学到的说法"
        list={styles.self || []}
        toast={toast}
        onSaved={loadIns}
      />
    </Card>
  )
}

function MemoryPage({ st, draft, setDraft, toast }) {
  const saved = React.useContext(FieldSaved) as Record<string, any>
  const extraction = useModelOptions(draft.memory?.extractionModel)
  const previous = saved?.memory?.extractionModel
  const accounts = React.useContext(MemoryAccounts)
  const { get, post } = usePersonApi()
  const f = useField(draft, setDraft)
  const [mem, setMem] = useState(null)
  const [stats, setStats] = useState(null)
  const [q, setQ] = useState('')
  const [capacityInput, setCapacityInput] = useState(null)
  const capacityBeforeEdit = useRef(null)
  const capacity = memoryCapacity(draft.memory.capacity)
  const capacityTotal = Object.values(capacity).reduce((sum, n) => sum + n, 0)
  const [adding, setAdding] = useState({ text: '', aboutName: '', importance: 0.6 })

  const [memMore, setMemMore] = useState(false)
  const [memTotal, setMemTotal] = useState(0)

  const [memLoaded, setMemLoaded] = useState(0)
  const load = (query?) =>
    get(
      '/memories?q=' + encodeURIComponent(query ?? q) + '&limit=' + MEMORY_PAGE_SIZE + '&offset=0',
    ).then((r) => {
      const items = r.items || []
      setMem(items)
      setStats(r.stats || null)
      setMemMore(!!r.hasMore)
      setMemTotal(r.total ?? items.length)
      setMemLoaded(items.length)
    })
  const loadMore = async () => {
    const r = await get(
      '/memories?q=' +
        encodeURIComponent(q) +
        '&limit=' +
        MEMORY_PAGE_SIZE +
        '&offset=' +
        memLoaded,
    )
    if (!r || r.ok === false) return
    const items = r.items || []
    setMem((cur) => [...(cur || []), ...items])
    setMemLoaded((n) => n + items.length)
    setMemMore(!!r.hasMore)
    setMemTotal(r.total ?? memTotal)
  }
  const [styles, setStyles] = useState({})
  const loadIns = () => get('/insights').then((r) => setStyles(r.styles || {}))
  const memOn = modOn(st, 'memory')
  useEffect(() => {
    if (memOn) {
      load('')
      loadIns()
    }
  }, [memOn])
  useEffect(() => {
    if (!memOn) return
    const t = setTimeout(() => load(q), 250)
    return () => clearTimeout(t)
  }, [q])
  const last = st.memory && st.memory.lastConsolidate
  if (!memOn) return <ModOff name="记忆" />
  const chatlogRow = (
    <Row
      label="聊天流水留多久"
      hint="默认保留 7 天。设为 0 时，手动整理完往日流水就清理，设为 -1 时永久保留。开启压缩后，过期流水会保留到手动整理成功。"
    >
      {f.num('memory.keepChatlogDays', { min: -1, max: 3650 })}
    </Row>
  )
  const mergeRow = (
    <Row
      label="整理时合并重复记忆"
      hint="同一个人名下说的是一件事的条目并成一条。每个人多一次模型调用，默认关"
    >
      {f.sw('memory.mergeGroups')}
    </Row>
  )

  const more = (title, items) =>
    items.length ? (
      <Card
        title={(title || '更多设置') + '（' + items.length + ' 项）'}
        collapsible
        className="ab-fold-sub"
      >
        {items}
      </Card>
    ) : null
  const records = (
      <Fold
        title="翻一翻"
        icon="🔍"
        summary={
          mem === null
            ? '加载中…'
            : q
              ? '搜「' + q + '」· ' + mem.length + ' 条'
              : '共 ' + memTotal + ' 条' + (memMore ? '（已显示 ' + mem.length + '）' : '')
        }
      >
        <FieldControl
          className="ab-input wide"
          placeholder="搜索记忆，例如：白米饭、游戏、约定…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {mem === null ? (
          <Empty icon="⏳" text="加载中…" />
        ) : mem.length === 0 ? (
          <Empty icon="📖" text={q ? '没找到相关的记忆' : '还没有记住什么。'} />
        ) : (
          <div>
            <div className="ab-list" style={{ marginTop: 8 }}>
              {mem.map((m) => (
                <MemoryRow key={m.id} m={m} onChanged={() => load()} toast={toast} />
              ))}
            </div>
            {memMore ? (
              <div className="ab-flex" style={{ marginTop: 10, justifyContent: 'center' }}>
                <Btn small onClick={loadMore}>
                  {'加载更多（已显示 ' + mem.length + ' / ' + memTotal + '）'}
                </Btn>
              </div>
            ) : null}
          </div>
        )}
      </Fold>
  )
  if (accounts.overview) return records
  return (
    <div className="ab-grid">
      {records}
      <Card
        title="记忆开关与整理"
        right={f.sw('memory.enabled')}
        desc="长期记忆来自聊天中的主动记录、印象整理、空间日记和手动添加的内容。回复前会按当前话题查找相关记忆。"
      >
        <p className="ab-muted ab-small" style={{ marginTop: 0 }}>
          记忆按机器人账号和人格隔离。切换或删除人格不会删除原记录。
        </p>
        <div className="ab-grid ab-memory-stats" style={{ marginBottom: 12 }}>
          <div className="ab-card ab-stat">
            <div className="n">{stats ? stats.count : '–'}</div>
            <div className="l">条长期记忆</div>
          </div>
          <div className="ab-card ab-stat">
            <div className="n">{stats ? stats.auto : '–'}</div>
            <div className="l">
              {'条来自聊天整理' +
                (stats && stats.outdated ? '（另有 ' + stats.outdated + ' 条已过时）' : '')}
            </div>
          </div>
          <div className="ab-card ab-stat">
            <div className="n" style={{ fontSize: 16, paddingTop: 6 }}>
              {last ? new Date(last.at).toLocaleString() : '还没整理过'}
            </div>
            <div className="l">上次整理</div>
          </div>
        </div>
        <div className="ab-preference-rows">
          <Row
            label="记忆提炼模型"
            hint="仅影响从聊天中提炼事实。选择其他服务商后，待整理的聊天内容会发给该服务商。"
            dirty={!!saved && extraction.value !== (previous?.provider && previous.model
              ? JSON.stringify([previous.provider, previous.model]) : '')}
          >
            <Select ariaLabel="记忆提炼模型" value={extraction.value} options={extraction.options}
              onChange={next => setDraft(setPath(draft, 'memory.extractionModel', extraction.resolve(next)))} />
          </Row>
          {extraction.notice}
          <Row
            label="允许模型自主整理记忆"
            hint="模型形成或修正人物、群聊印象时，可同时提炼当前会话的长期记忆。每次最多处理最近 80 条新发言，消耗一个整理批次。"
          >
            {f.sw('memory.dailyConsolidate')}
          </Row>
          <Row
            label="低频补漏"
            hint="开启自主整理后，每 15 分钟检查一次。最近一天同一会话积累至少 50 条未整理的有效发言，且距离上次整理或尝试已满 6 小时，才补一批。共用每日预算。"
          >
            {f.sw('memory.reviewFallback')}
          </Row>
          <Row
            label="手动整理"
            hint="按批处理各会话尚未整理的流水，并回顾相处经验、更新人物档案和压缩旧记忆。可能调用模型多次。"
          >
            <Btn
              small
              onClick={async () => {
                toast('正在整理，可能要一两分钟…')
                const r = await post('/memory/extract', {})
                toast(r.message)
                load()
                loadIns()
              }}
            >
              现在整理一次
            </Btn>
          </Row>
          <Row
            label="自动记忆容量（条）"
            hint="默认 3000 条，可调高到 100000；聊天提炼、经历和日记按现有比例分配。手动记忆和分档事实不受此限制，过期与压缩规则照常生效。"
          >
            <FieldControl
              className="ab-input sm"
              type="number"
              min={3000}
              max={100000}
              step={1}
              aria-label="自动记忆容量"
              value={capacityInput === null ? capacityTotal : capacityInput}
              onFocus={() => {
                capacityBeforeEdit.current = capacity
              }}
              onChange={(e) => {
                const raw = e.target.value
                setCapacityInput(raw)
                const n = Number(raw)
                if (raw !== '' && Number.isInteger(n) && n >= 3000 && n <= 100000) {
                  setDraft(
                    setPath(
                      draft,
                      'memory.capacity',
                      resizeMemoryCapacity(capacityBeforeEdit.current || capacity, n),
                    ),
                  )
                }
              }}
              onBlur={(e) => {
                const n = Number(e.target.value)
                if (
                  (e.target.value === '' || !Number.isInteger(n) || n < 3000 || n > 100000) &&
                  capacityBeforeEdit.current
                ) {
                  setDraft(setPath(draft, 'memory.capacity', capacityBeforeEdit.current))
                }
                capacityBeforeEdit.current = null
                setCapacityInput(null)
              }}
            />
          </Row>
          {chatlogRow}
          {mergeRow}
        </div>
      </Card>
      <MemoryStyleCard {...{ draft, setDraft, styles, toast, loadIns }} />
      <MemoryRecallSettings f={f} draft={draft} more={more} stats={stats} toast={toast} />
      <MemoryTuning {...{ more, stats, f, draft, toast, setDraft, post, load, q }} />
      <Fold title="手动加一条" icon="✍️" summary="你想让她一定记住的事">
        <div className="ab-flex" style={{ gap: 8, flexWrap: 'wrap' }}>
          <FieldControl
            className="ab-input"
            style={{ flex: '2 1 260px' }}
            placeholder="要ta记住的事，例如：主人不吃香菜"
            value={adding.text}
            onChange={(e) => setAdding({ ...adding, text: e.target.value })}
          />
          <FieldControl
            className="ab-input"
            style={{ flex: '1 1 120px' }}
            placeholder="关于谁（可选）"
            value={adding.aboutName}
            onChange={(e) => setAdding({ ...adding, aboutName: e.target.value })}
          />
          <Select
            value={adding.importance}
            width={120}
            onChange={(v) => setAdding({ ...adding, importance: v })}
            options={[
              { value: 0.3, label: '随口一提' },
              { value: 0.6, label: '比较重要' },
              { value: 0.9, label: '非常重要' },
            ]}
          />
          <Btn
            small
            kind="primary"
            disabled={!adding.text.trim()}
            onClick={async () => {
              const r = await post('/memory/add', adding)
              toast(r.ok ? '记住了' : r.message)
              setAdding({ text: '', aboutName: '', importance: 0.6 })
              load()
            }}
          >
            记住
          </Btn>
        </div>
      </Fold>
      <RecallLog />
      <MemoryImport toast={toast} onDone={() => load()} />
      <MemoryInherit accounts={accounts} toast={toast} onDone={() => load()} />
    </div>
  )
}

function MemoryRow({
  m,
  onChanged,
  onDeleted = undefined,
  onEdited = undefined,
  onRestored = undefined,
  toast,
}) {
  const { post } = usePersonApi()
  const [edit, setEdit] = useState(false)
  const [text, setText] = useState(m.text)

  const remove = async () => {
    const r = await post('/memory/delete', { id: m.id })
    if (!r.ok) return
    if (onDeleted) onDeleted(m.id)
    else onChanged()
  }
  const save = async () => {
    const r = await post('/memory/update', { id: m.id, text })
    if (!r.ok) {
      toast(r.message || '没改成', 'err')
      return
    }
    setEdit(false)
    toast('改好了', 'ok')
    if (onEdited) onEdited(m.id, text)
    else onChanged()
  }
  const restore = async () => {
    const r = await post('/memory/restore', { id: m.id })
    toast(r.ok ? '恢复了' : r.message, r.ok ? 'ok' : 'err')
    if (!r.ok) return
    if (onRestored) onRestored(m.id)
    else onChanged()
  }
  if (memoryEnded(m)) {
    return (
      <div className="ab-li" style={{ opacity: 0.6 }}>
        <div className="meta">
          {m.validityText || timeAgo(m.invalidAt || m.validUntil)}
          <br />
          <span className="ab-pill" style={{ padding: '0 6px', fontSize: 11 }}>
            已过时
          </span>
        </div>
        <div className="body">
          <s>{(m.aboutName ? '[' + m.aboutName + '] ' : '') + m.text}</s>
          {m.supersededText ? (
            <div className="ab-muted ab-small">{'→ 现在是：' + m.supersededText}</div>
          ) : null}
        </div>
        <Btn small kind="ghost" onClick={restore}>
          恢复
        </Btn>
        <Btn small kind="ghost" onClick={remove}>
          删掉
        </Btn>
      </div>
    )
  }
  return (
    <div className="ab-li">
      <div className="meta">
        {timeAgo(m.at)}
        <br />
        <span className="ab-pill" style={{ padding: '0 6px', fontSize: 11 }}>
          {SOURCE[m.source] || '记忆'}
        </span>
      </div>
      {edit ? (
        <FieldControl
          className="ab-input wide"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={async (e) => {
            if (e.key === 'Enter') save()
            if (e.key === 'Escape') setEdit(false)
          }}
        />
      ) : (
        <div className="body">
          {m.aboutName ? <b>{'[' + m.aboutName + '] '}</b> : null}
          {m.displayText || m.text}
          {m.validityText ? <div className="ab-muted ab-small">{m.validityText}</div> : null}
          {Number.isFinite(m.strength) && (
            <span
              className="ab-muted ab-small"
              title="重要度表示基础权重，强度随时间衰减，提及相关内容时会恢复。"
            >
              基础重要度 {Math.round((m.importance ?? 0.5) * 100)}% · 当前强度{' '}
              {Math.round(m.strength * 100)}%
            </span>
          )}
          {m.importance >= 0.8 ? <span title="很重要">{' ★'}</span> : null}
        </div>
      )}
      <Btn small kind="ghost" onClick={() => setEdit(!edit)}>
        {edit ? '取消' : '改'}
      </Btn>
      <Btn small kind="ghost" onClick={remove}>
        忘掉
      </Btn>
    </div>
  )
}

export { MemoryTab, MemoryPage, MemoryRow }

export { MemoryImport, INHERIT_OPS, MemoryInherit } from './MemoryTransfer.tsx'
