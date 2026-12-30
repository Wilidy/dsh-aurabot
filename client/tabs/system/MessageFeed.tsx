import { EffectiveScope } from './EffectiveScope.tsx'
import { FeedInspector } from './FeedInspector.tsx'
import { MediaPlayer } from '../../core/ui/MediaPlayer.tsx'
import { FlowNumber } from '../../core/ui/CountText.tsx'
import React, { useEffect, useMemo, useRef, useState } from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { API, panelGet, post } from '../../core/api/api.ts'
import { platformLabel } from '../../core/ui/bot-account.ts'
import { Btn, Pending } from '../../core/ui/ui.ts'
import { platformSearch } from '../../core/canvas.ts'
import { messageFeedLimit, type FeedMessage, type FeedAttachment, type FeedWork } from '../../../src/types/core/feed-message.ts'
import { groupMessages, isPlatformConnection, matchingMessages, type FeedBot, type FeedRoom } from './feed-model.ts'
import { showOriginal } from '../../../packages/adapters/sandbox/web/preview.ts'
import { FeedComposer } from './FeedComposer.tsx'
import { Quote, Mention, observeMedia } from './FeedParts.tsx'
import styles from './message-feed.css'

const pageSize = 50

function useFeed(paused: boolean) {
  const [loaded, setLoaded] = useState(false)
  const [work, setWork] = useState([] as FeedWork[])
  const [rows, setRows] = useState([] as FeedMessage[])
  const [error, setError] = useState('')
  const refreshNow = useRef(null)
  const cursor = useRef({ epoch: '', seq: 0, baseline: 0 })

  useEffect(() => {
    if (paused) return
    const registry = new Set<AbortController>()
    let timer: ReturnType<typeof setTimeout>
    let stopped = false
    async function refresh() {
      clearTimeout(timer)
      if (document.hidden || registry.size) return
      const { epoch, seq } = cursor.current
      const result = await panelGet('/panel/messages?epoch=' + epoch + '&after=' + seq, { registry })
      if (stopped) return
      if (result.ok && Array.isArray(result.rows)) {
        cursor.current = {
          epoch: result.epoch, seq: result.seq,
          baseline: result.epoch === epoch ? cursor.current.baseline : result.seq,
        }
        if (result.reset || result.rows.length)
          setRows((prev) => result.reset ? result.rows : prev.concat(result.rows).slice(-messageFeedLimit))
        const incoming = result.work || []
        setWork((prev) => (JSON.stringify(prev) === JSON.stringify(incoming) ? prev : incoming))
        setLoaded(true)
        setError('')
      } else {
        if (result.code === 'AUTH' || result.code === 'DISABLED' || result.code === 'PANEL_OWNER') {
          cursor.current = { epoch: '', seq: 0, baseline: 0 }
          setRows([])
          setWork([])
        }
        setError(result.reason || result.message || '无法读取消息')
      }
      if (!document.hidden) timer = setTimeout(refresh, result.ok ? 1500 : 6000)
    }
    refreshNow.current = refresh
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      refreshNow.current = null
      stopped = true
      clearTimeout(timer)
      registry.forEach((controller) => controller.abort())
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [paused])
  return { rows, work, error, loaded, refreshNow, ...cursor.current }
}

const roomType = { group: '群聊', private: '私聊', channel: '频道' }
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' })

function Avatar({ bot, room, message }: { bot: FeedBot; room?: FeedRoom; message?: FeedMessage }) {
  const self = !room || message?.outgoing
  const name = self ? bot.name : message?.sender || room.name
  const id = self ? bot.id : message?.userId || room.id
  const group = !message && room?.type === 'group'
  let url = self ? bot.avatar : ''
  if (!url && bot.platform === 'qq' && /^\d+$/.test(id)) {
    if (group) url = 'https://p.qlogo.cn/gh/' + id + '/' + id + '/100'
    else if (message || !room || room.type === 'private') url = 'https://q1.qlogo.cn/g?b=qq&s=100&nk=' + id
  }
  return <span className="feed-avatar" aria-hidden="true">
    {Array.from(name)[0]}
    {url && <img key={url} alt="" src={url} loading="lazy" referrerPolicy="no-referrer"
      onLoad={e => { e.currentTarget.style.opacity = '1' }} />}
  </span>
}

function Attachment({ part }: { part: FeedAttachment }) {
  const [failed, setFailed] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [visible, setVisible] = useState(false)
  const ref = useRef(null)
  const close = useRef(null)
  const url = API + '/panel/messages/media?id=' + encodeURIComponent(part.id)
  const label = { image: '图片', audio: '语音', video: '视频' }[part.kind]
  useEffect(() => {
    const stop = observeMedia(ref.current, setVisible)
    return () => {
      stop()
      close.current?.()
    }
  }, [part.id])
  const onError = () => {
    setPlaying(false)
    setFailed(true)
  }
  return <span ref={ref} className={'feed-asset feed-' + part.kind}>
    {failed ? <Button variant="plain" className="feed-retry" onClick={() => setFailed(false)}>
      {label}无法加载，点击重试
    </Button> : (visible || playing) && (part.kind === 'image'
      ? <Button variant="plain" aria-label="查看原图" onClick={event => {
          close.current = showOriginal(url, event.currentTarget.closest('.ab-root') || document.body)
        }}>
          <img alt="图片" decoding="async" src={url + '&thumb=1'} onError={onError} />
        </Button>
      : <MediaPlayer src={url} video={part.kind === 'video'} compact={part.kind === 'audio'}
          preload={part.kind === 'audio' ? 'metadata' : 'none'} onError={onError} onPlaying={setPlaying} />)}
  </span>
}

function MessageBody({ bot, room, message: m, epoch, inspect }: { inspect: (value: any) => void; bot: FeedBot; room: FeedRoom; message: FeedMessage; epoch: string }) {
  return <article className={m.outgoing ? 'message me right' : 'message'}>
    {m.outgoing ? <Avatar bot={bot} room={room} message={m} /> :
      <button type="button" className="feed-person" aria-label={'查看用户权限 ' + m.sender}
        onClick={()=>inspect({kind:'person',message:m})}
        onContextMenu={e=>{ e.preventDefault(); inspect({kind:'person',message:m}) }}>
        <Avatar bot={bot} room={room} message={m} />
      </button>}
    <div>
      <div className="feed-sender">
        <span title={m.userId}>{m.outgoing ? bot.name : m.sender}</span>
        <time title={new Date(m.time).toLocaleString()}>{clock.format(m.time)}</time>
      </div>
      <div className="feed-bubble" onContextMenu={e=>{
        if (window.getSelection?.()?.toString()) return
        e.preventDefault()
        inspect({kind:'menu',message:m,x:e.clientX,y:e.clientY})
      }}>{m.parts?.map((part, index) => {
        if (typeof part === 'string') return part
        const detail = '/panel/messages/detail?epoch=' + encodeURIComponent(epoch) + '&seq=' + m.seq + '&index=' + index
        if (part.kind === 'quote') return <Quote key={index} part={part} detail={detail} />
        if (part.kind === 'at') return <Mention key={index} part={part} detail={detail} room={room} />
        if (part.kind === 'face') return <span key={index} className="feed-face" role="img" title={part.name}
          aria-label={part.name} data-emoji={!!part.emoji} data-alone={m.parts.length === 1}>{part.emoji || '[' + part.name + ']'}</span>
        return <Attachment key={part.id} part={part} />
      }) ?? m.text}</div>
    </div>
  </article>
}

function WorkStatus({ item, refreshNow, label = '' }) {
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const [accepted, setAccepted] = useState(false)
  async function change(action: string) {
    if (pending || accepted) return
    setMessage('')
    setPending(true)
    try {
      const result = await post('/panel/messages/work', { ...item, action })
      setMessage(result.message || '请稍后刷新')
      if (result.ok) {
        setAccepted(true)
        refreshNow.current?.()
      }
    } catch {
      setMessage('请求未确认，请刷新核对')
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="feed-work">
      <span role="status">
        {label && <small>{label}</small>}
        {message || '工作 ' + item.id + ' · ' + item.state}
      </span>
      {!accepted && (
        <>
          <Btn small disabled={pending} onClick={() => change('pause')}>
            暂停
          </Btn>
          <Btn small disabled={pending} kind="danger" onClick={() => change('stop')}>
            停止
          </Btn>
        </>
      )}
    </div>
  )
}

function Conversation({ st, canvas, go, bot, room, matches, paused, pause, back, epoch, refreshNow, work }) {
  const [settings, showSettings] = useState(false)
  const [view, inspect] = useState(null)
  const [page, setPage] = useState(0)
  const log = useRef(null)
  const end = matches.length - page * pageSize
  const start = Math.max(0, end - pageSize)
  const last = matches[end - 1]?.seq
  React.useLayoutEffect(() => {
    const el = log.current
    if (el && (!paused || page > 0)) el.scrollTop = el.scrollHeight
  }, [last, page, paused])
  return <section className="chat-pan">
    <header>
      <Button variant="plain" className="feed-back" onClick={back} aria-label="返回消息列表">‹</Button>
      <Avatar bot={bot} room={room} />
      <Button variant="plain" type="button" className="feed-title" title="查看当前生效设置" aria-label={room.name + ' · 查看当前生效设置'} onClick={() => showSettings(true)}>
        <strong title={room.name}>{room.name}</strong>
        <small>{roomType[room.type]} · {room.id} · {bot.name}</small>
      </Button>
      <Button variant="plain" className="feed-toggle" onClick={() => { setPage(0); pause(!paused) }}>
        {paused ? '回到实时' : '暂停刷新'}
      </Button>
    </header>
    {work.length > 0 && <div className="feed-work-list">
      {work.map(item => <WorkStatus key={item.id + ':' + item.started} item={item} refreshNow={refreshNow} />)}
    </div>}
    <div className="feed-history" ref={log} onScroll={e => {
      const el = e.currentTarget
      if (!paused && el.scrollHeight - el.clientHeight - el.scrollTop > 60) pause(true)
    }}>
      {matches.slice(start, end).map((message: FeedMessage) =>
        <MessageBody inspect={inspect} key={message.seq} epoch={epoch} bot={bot} room={room} message={message} />)}
    </div>
    {settings && <EffectiveScope st={st} canvas={canvas} go={go} room={room} close={() => showSettings(false)} />}
    {view && <FeedInspector key={view.kind + view.message.seq} view={view} setView={inspect} epoch={epoch} />}
    <footer>
      <span>{paused ? '已暂停' : '实时'}{room.type !== 'group' && ' · 只读'}</span>
      <Button variant="plain" disabled={start === 0} onClick={() => { pause(true); setPage(page + 1) }}>更早</Button>
      <span><FlowNumber value={start + 1} />–<FlowNumber value={end} /> / <FlowNumber value={matches.length} /></span>
      <Button variant="plain" disabled={!page} onClick={() => setPage(page - 1)}>较新</Button>
    </footer>
    {room.type === 'group' && <FeedComposer bot={bot} room={room} epoch={epoch} onSent={() => {
      setPage(0)
      pause(false)
      refreshNow.current?.()
    }} />}
  </section>
}

export function MessageFeed({ st, onAddBot, go, canvas = undefined }) {
  const [paused, setPaused] = useState(false)
  const { rows, work, error, loaded, epoch, baseline, refreshNow } = useFeed(paused)
  const root = useRef(null)
  const [compact, setCompact] = useState(false)
  React.useLayoutEffect(() => {
    const node = root.current
    if (!node) return
    const measure = () => setCompact(node.clientWidth <= 650)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState(null as string | null)
  const [selected, setSelected] = useState(new Map<string, string>())
  const [inChat, setInChat] = useState(false)
  const [read, setRead] = useState(new Map<string, number>())
  const query = search.trim().toLowerCase()
  const bots: Map<string, FeedBot> = useMemo(
    () => groupMessages(st?.connections || [], rows, st?.config),
    [st?.connections, rows, st?.config],
  )
  const filtered: Map<string, FeedMessage[]> = useMemo(() => {
    const result = new Map<string, FeedMessage[]>()
    for (const bot of bots.values()) {
      for (const room of bot.rooms.values()) {
        const matches = matchingMessages(room, query)
        if (matches.length) result.set(room.key, matches)
      }
    }
    return result
  }, [bots, query])
  const accounts = [...bots.values()].filter(bot =>
    !query || [...bot.rooms.keys()].some(key => filtered.has(key)))
  const current = expanded === null || query && expanded !== ''
    ? accounts.find(bot => bot.key === expanded) || accounts.find(bot => bot.rooms.size) || accounts[0]
    : bots.get(expanded)
  const rooms = current ? [...current.rooms.values()].reverse().filter(r => filtered.has(r.key)) : []
  const choice = current && selected.get(current.key)
  const active = rooms.find(r => r.key === choice) || (query || !choice ? rooms[0] : undefined)
  const showing = Boolean(active && (!compact || inChat))
  const local = (t: FeedWork) => showing && current.key === JSON.stringify([t.platform, t.botId, t.selfId]) &&
    t.type === active.type && t.room === active.id
  // A long task may outlive the last message preview, or its room may be filtered out.
  const otherWork = work.filter(t => !local(t))

  useEffect(() => {
    setRead(new Map())
  }, [epoch])
  useEffect(() => {
    if (!current || !active || !showing) return
    if (!query && expanded === null) setExpanded(current.key)
    if (!query && !choice) setSelected(new Map(selected).set(current.key, active.key))
    if (!query && active.received > (read.get(active.key) ?? baseline)) {
      const next = new Map<string, number>(read)
      for (const key of next.keys()) if (!filtered.has(key)) next.delete(key)
      setRead(next.set(active.key, active.received))
    }
  }, [current, active, showing, expanded, choice, selected, read, filtered, query, baseline])

  function openBot(key: string) {
    setExpanded(key === current?.key ? '' : key)
    setInChat(false)
    setPaused(false)
  }

  const addBot = () => onAddBot(platformSearch)
  const offline = !bots.size && st?.connections?.some(isPlatformConnection)
  return <section ref={root} className="ab-feed" data-compact={compact}>
    <style>{styles}</style>
    {error && <div className="ab-note warn" role="alert">{error}</div>}
    {otherWork.length > 0 && <details className="feed-other-work">
      <summary>{showing ? '其他会话的工作' : '进行中的工作'} · {otherWork.length}</summary>
      <div className="feed-work-list">
        {otherWork.map(t => <WorkStatus key={JSON.stringify([t.platform, t.botId, t.selfId, t.id, t.started])}
          item={t} refreshNow={refreshNow} label={platformLabel(t.platform) + ' · ' + t.selfId + ' · ' + roomType[t.type] + ' ' + t.room} />)}
      </div>
    </details>}
    {!error && !loaded && !bots.size ? <div className="feed-add"><Pending label="正在读取消息" /></div> : !error && !bots.size ? (
      <section className="feed-add" aria-label="接入平台机器人">
        <svg viewBox="0 0 112 84" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
          <g className="feed-envelope">
            <path d="M58 24H87Q101 24 101 38V53Q101 66 89 66V76L74 66H59Q45 66 45 53V38Q45 24 58 24Z" fill="var(--feed-active)"/>
            <path d="M81 41h10m-5-5v10" strokeLinecap="round"/>
          </g>
          <g className="feed-letter">
            <path d="M27 7H59Q75 7 75 23V40Q75 55 59 55H38L22 66V55Q10 54 10 41V23Q10 7 27 7Z" fill="var(--surface)"/>
            {[30, 42, 54].map(x => <circle key={x} cx={x} cy="31" r="2.8" fill="currentColor" stroke="none"/>)}
          </g>
        </svg>
        <h3>{offline ? '暂无在线的平台机器人' : '还没有接入平台机器人'}</h3>
        <p>{offline
          ? '已有机器人配置，上线后会在这里显示收发的消息。'
          : '接入后，可以在这里查看机器人收发的消息。'}</p>
        <Btn kind="primary" tourAction="add-bot" onClick={addBot}>添加机器人</Btn>
      </section>
    ) : (!error || rows.length > 0) && <div className="friend-view" data-chat={showing}>
      <aside className="friend-list">
        <header>
          <div>
            <strong>消息列表</strong>
            <small>{query ? '匹配 ' : ''}<FlowNumber value={query ? filtered.size : accounts.length} />{query ? ' 个会话' : ' 个机器人'}</small>
          </div>
          <Btn small tourAction="add-bot" onClick={addBot}>添加机器人</Btn>
        </header>
        <FieldControl type="search" aria-label="搜索会话、消息或发送者" placeholder="搜索会话、消息或发送者"
          value={search} onChange={e => { setSearch(e.target.value); setPaused(false); setInChat(false) }} />
        <div className="robot-accordion-list">
          {accounts.map(bot => {
            const open = bot.key === current?.key
            const unread = (r: FeedRoom) => r.received > (read.get(r.key) ?? baseline)
            return <div key={bot.key} className={'robot-accordion' + (open ? ' expanded' : '')}>
              <Button variant="plain" className="robot-accordion-header" aria-expanded={open} onClick={() => openBot(bot.key)}>
                <Avatar bot={bot} />
                <span className="feed-title">
                  <strong>{bot.name}</strong>
                  <small>{platformLabel(bot.platform)} · {bot.id}{bot.online ? '' : ' · 离线'}</small>
                </span>
                {!open && [...bot.rooms.values()].some(unread) && <i aria-label="有未读消息" />}
                <span className="feed-chevron" aria-hidden="true" />
              </Button>
              {open && <div className="robot-accordion-content">
                {!rooms.length && <div className="feed-empty">暂无会话</div>}
                {rooms.map(room => {
                  const m = filtered.get(room.key)!.at(-1)!
                  const chosen = showing && active?.key === room.key
                  return <Button variant="plain" key={room.key} className={'friend-body' + (chosen ? ' active' : '')}
                    aria-description={room.name + ' · ' + roomType[room.type] + ' ' + room.id}
                    aria-current={chosen ? 'true' : undefined} onClick={() => {
                      setSelected(new Map(selected).set(bot.key, room.key))
                      setExpanded(bot.key)
                      setInChat(true)
                      setPaused(false)
                    }}>
                    <Avatar bot={bot} room={room} />
                    <span className="feed-title">
                      <strong>{room.name}</strong>
                      <small>{roomType[room.type]} · {m.sender}：{m.text}</small>
                    </span>
                    <span className="feed-meta">
                      <time>{clock.format(m.time)}</time>
                      {!chosen && unread(room) && <i aria-label="有未读消息" />}
                    </span>
                  </Button>
                })}
              </div>}
            </div>
          })}
          {!accounts.length && <div className="feed-empty">{query ? '没有匹配的会话' : '等待平台机器人上线。首页私聊记录可在概览中查看。'}</div>}
        </div>
        <footer>内存中保留最近 {messageFeedLimit} 条预览</footer>
      </aside>
      {showing && current && active ?
        <Conversation st={st} canvas={canvas} go={go} key={JSON.stringify([epoch, active.key, query])} bot={current} room={active} epoch={epoch} refreshNow={refreshNow}
          work={work.filter(local)}
          matches={filtered.get(active.key)} paused={paused} pause={setPaused} back={() => setInChat(false)} /> :
        <div className="feed-empty">{query ? '没有匹配的消息' : current && !rooms.length ? (
          <div className="feed-wait">
            <strong>等待机器人收发消息</strong>
            <Btn onClick={() => go('access')}>需要将群聊接入白名单才可以收到消息哦</Btn>
            <small>也可以用主人账号私聊机器人，请它将群聊加入白名单，或在目标群发送唤醒指令。</small>
          </div>
        ) : '请选择会话'}</div>}
    </div>}
  </section>
}
