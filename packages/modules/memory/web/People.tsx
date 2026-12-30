import { PageEdits } from '../../../../client/core/ui/page-edits.ts'
import React from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { get } from '../../../../client/core/api/api.ts'
import { MemoryAccounts, PersonBot, usePersonApi } from './person-api.ts'
import { PersonFace, personName } from '../../../../client/core/memory.ts'
import { Btn, Card, Empty, Row, Select, cx } from '../../../../client/core/ui/ui.ts'
import { PersonaChats, PersonaTimeline } from './PersonaChats.tsx'
import { PersonaDetail } from './PersonaDetail.tsx'

function BotPersonaMemory({ toast, children = null, page = 'wall' }) {
  const edits = React.useContext(PageEdits)
  const [bots, setBots] = useState([])
  const [selected, setKey] = useState(null as string | null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [version, retry] = useState(0)
  useEffect(() => {
    let current = true
    setLoading(true)
    get('/memory/bots').then((r) => {
      if (!current) return
      if (r.ok && Array.isArray(r.bots)) {
        setBots(r.bots)
        setError('')
      } else setError(r.message || '没有读到机器人档案')
      setLoading(false)
    })
    return () => {
      current = false
    }
  }, [version])
  // A temporary unscoped sheet can lose edits or target the wrong login
  // when account discovery finishes. Resolve it before mounting any editors.
  const settings = page === 'entries'
  const scoped = settings || page === 'longTerm'
  const title = settings ? '记忆设置' : '长期记忆'
  if (scoped) {
    if (loading)
      return (
        <Card title={title}>
          <Empty text="正在读取机器人档案…" />
        </Card>
      )
    if (error)
      return (
        <Card title={title}>
          <div className="ab-flex" role="alert">
            {error}
            <Btn small onClick={() => retry((n) => n + 1)}>
              重试
            </Btn>
          </div>
        </Card>
      )
  }
  const defaultKey = scoped ? (bots.find((bot) => bot.isDefault) || bots[0])?.key || '' : ''
  const key = selected == null || (settings && !selected) || (selected && !bots.some(b => b.key === selected))
    ? defaultKey : selected
  const visible = key ? bots.filter((b) => b.key === key) : bots
  return (
    <>
      {bots.length > 0 && (!scoped || bots.length > 1) && (
        <Card>
          <Row label={scoped ? "机器人账号" : "查看机器人档案"}>
            <Select
              value={key}
              onChange={async value => { if (!edits || await edits.confirmLeave()) setKey(value) }}
              options={[
                ...(settings ? [] : [{ value: '', label: '全部机器人' }]),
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

export { BotPersonaMemory, PersonaMemory, MemoryPlatforms, PersonaWall }

export { RelatedMemories, PersonaFact, GistLine } from './PersonaFacts.tsx'
export { PersonaChats, PersonaChatCard, PersonaTimeline } from './PersonaChats.tsx'
export { RecallLog, AssocPreview } from './RecallPreview.tsx'
export { PersonMemoryReset, PersonaDetail } from './PersonaDetail.tsx'
