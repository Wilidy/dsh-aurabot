import { useModelOptions } from '../../../../client/core/ui/ModelAvailability.tsx'
import { PageEdits } from '../../../../client/core/ui/page-edits.ts'
import styles from './panel.css'
import React from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { MemoryAccounts, usePersonApi } from './person-api.ts'
import { setPath } from '../../../../client/core/ui/format.ts'
import { memoryCapacity, resizeMemoryCapacity } from '../../../../client/core/memory.ts'
import { ModOff, modOn } from '../../../../client/core/nav.ts'
import { Btn, Card, FieldSaved, Row, Seg, Select, useField } from '../../../../client/core/ui/ui.ts'
import { BotPersonaMemory, RecallLog } from './People.tsx'
import { MemoryImport, MemoryInherit } from './MemoryTransfer.tsx'
import { MemoryRecallSettings } from './MemoryRecallSettings.tsx'
import { StyleEditor } from './MemoryCards.tsx'
import { MemoryTuning } from './MemoryTuning.tsx'
import { LongTerm } from './LongTerm.tsx'

function MemoryTab({ memoryView, setMemoryView, st, draft, setDraft, toast }) {
  const edits = React.useContext(PageEdits)
  if (!modOn(st, 'memory')) return <ModOff name="记忆" />
  const view = memoryView || 'person'
  const seg = (
    <Seg tabs={{ label: '记忆子视图', id: 'ab-memory', panel: 'ab-memory-view' }}
      value={view} onChange={async value => { if (!edits || await edits.confirmLeave()) setMemoryView(value) }} options={[
        { value: 'person', label: '人物墙' }, { value: 'chats', label: '群印象' },
        { value: 'longTerm', label: '长期记忆' },
        { value: 'timeline', label: '时间轴' }, { value: 'entries', label: '记忆设置' },
      ]} />
  )
  return (
    <div className="ab-memory-panel">
      <style>{styles}</style>
      <div className="ab-flex ab-memory-tabs">{seg}</div>
      <div role="tabpanel" id="ab-memory-view" aria-labelledby={'ab-memory-' + view}>
        <BotPersonaMemory toast={toast} page={view === 'person' ? 'wall' : view}>
          {view === 'longTerm' ? (
            <LongTerm toast={toast} personas={st.personas} />
          ) : (
            view === 'entries' && <MemoryPage st={st} draft={draft} setDraft={setDraft} toast={toast} />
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
  const [stats, setStats] = useState(null)
  const [capacityInput, setCapacityInput] = useState(null)
  const capacityBeforeEdit = useRef(null)
  const capacity = memoryCapacity(draft.memory.capacity)
  const capacityTotal = Object.values(capacity).reduce((sum, n) => sum + n, 0)
  const load = async () => {
    const result = await get('/memories?statsOnly=1')
    if (result.ok !== false) setStats(result.stats || null)
  }
  const [styles, setStyles] = useState({})
  const loadIns = () => get('/insights').then((r) => setStyles(r.styles || {}))
  const memOn = modOn(st, 'memory')
  useEffect(() => {
    if (memOn) {
      load()
      loadIns()
    }
  }, [memOn])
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
  return (
    <div className="ab-grid">
      <Card
        title="记忆开关与整理"
        right={f.sw('memory.enabled')}
        desc="在「长期记忆」里查看和编辑内容。这里设置如何提炼、整理和召回记忆。"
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
      <MemoryTuning {...{ more, stats, f, draft, toast, setDraft, post, load }} />
      <RecallLog />
      <MemoryImport toast={toast} onDone={() => load()} />
      <MemoryInherit accounts={accounts} toast={toast} onDone={() => load()} />
    </div>
  )
}

export { MemoryTab, MemoryPage }

export { MemoryImport, INHERIT_OPS, MemoryInherit } from './MemoryTransfer.tsx'
