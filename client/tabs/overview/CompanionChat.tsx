import React, { useEffect, useState } from '../../core/ui/react.ts'
import { IconButton } from '../../affectui/IconButton.tsx'
import { DialogSurface } from '../../openaffectui/ui/Modal.tsx'
import { useRef } from 'react'
import { API, post } from '../../core/api/api.ts'
import { Btn, Select } from '../../core/ui/ui.ts'
import { useModels } from '../../core/ui/ModelAvailability.tsx'
import { companionRoles, type CompanionRoom, type SandboxMessage } from '../../../packages/adapters/sandbox/protocol.ts'
import type { Element } from '../../../src/types/core/element.ts'
import styles from './companion.css'
import { notifyUsageChanged } from './token-total.ts'
import {
  appendReceipt, entranceDistance, mergePage, newBubbleIds, recoverDraft, settleBubble, type Feed, type PendingBubble,
} from './companion-feed.ts'
import { afterTransition, motionAllowed, playMotion } from '../../core/ui/interaction.ts'
import { ChatBar } from '../../openaffectui/ui/ChatComposer'
import { ChatBubble } from '../../openaffectui/ui/ChatBubble'
import { FoldSend } from '../../react-bits/FoldSend'
import { Button } from '../../openaffectui/ui/Button'
import { Pending } from '../../core/ui/Pending.tsx'

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const timeLabel = (at: number) => clock.format(at)

function content(message: SandboxMessage, query: string) {
  if (!message.elements?.length) return message.content
  function part(node: Element, index: number) {
    const { type, attrs } = node
    if (type === 'text') return attrs.content
    if (type === 'br') return <br key={index} />
    if (type === 'at') return '@' + (attrs.name || attrs.id)
    if (type === 'quote') return <small key={index}>{attrs.preview || '引用消息'}</small>
    const file = /^\/_sandbox\/assets\/([\w-]+)$/.exec(String(attrs.url || ''))
    if (file) {
      const src = API + '/companion/media?message=' + encodeURIComponent(message.id) + '&id=' + file[1] + '&' + query
      if (type === 'image') return <a href={src} target="_blank" rel="noreferrer" key={index}>
        <img src={src} loading="lazy" alt={attrs.title || '图片'} />
      </a>
      if (type === 'voice') return <audio controls preload="none" key={index} src={src} />
      if (type === 'video') return <video controls playsInline preload="none" key={index} src={src} />
      return <a key={index} download={attrs.title || '附件'} href={src}>{attrs.title || '下载附件'}</a>
    }
    return node.children?.length ? node.children.map(part) : attrs.content || attrs.name || '[' + type + ']'
  }
  return message.elements.map(part)
}

function upload(file: File) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ name: file.name, data: reader.result })
    reader.onerror = () => reject(Error('读取附件失败，请重新选择'))
    reader.readAsDataURL(file)
  })
}

export function CompanionChat(props) {
  const [room, setRoom] = useState({ kind: 'private', role: 'admin' } as CompanionRoom)
  const dialog = useRef(null)
  const [sending, setSending] = useState(false)
  const query = 'kind=' + room.kind + '&role=' + room.role
  return <>
    <style>{styles}</style>
    <Conversation key={query} {...props} room={room} query={query} sending={sending} setSending={setSending}
      settings={() => dialog.current.showModal()} />
    <DialogSurface className="ab-dialog companion-settings" aria-label="对话设置" elementRef={dialog}
      onClick={e => { if (e.target === e.currentTarget) dialog.current.close() }}>
      <div>
        <h3>对话设置</h3>
        <div className="companion-setting">
          <span>会话类型</span>
          <Select ariaLabel="会话类型" width="100%" value={room.kind}
            options={[{ value: 'private', label: '私聊' }, { value: 'group', label: '群聊' }]}
            onChange={(kind: CompanionRoom['kind']) => setRoom({ ...room, kind })} />
        </div>
        <div className="companion-setting">
          <span>发言角色</span>
          <Select ariaLabel="发言角色" width="100%" value={room.role}
            options={companionRoles.map(role => ({ value: role, label: role }))}
            onChange={(role: CompanionRoom['role']) => setRoom({ ...room, role })} />
        </div>
        <p className="ab-muted ab-small">admin 可使用 inspect 查看当前身份，其他角色按会话权限响应。</p>
        <Btn onClick={() => dialog.current.close()}>完成</Btn>
      </div>
    </DialogSurface>
  </>
}

function ChatModelNotice() {
  const { list, issue, refresh, busy } = useModels()
  if (!issue) return null
  return <div className="companion-notice" role="status">
    <span>{list?.length === 0 && issue.includes('暂无可用模型')
      ? '暂无可用模型，仍可使用指令。' : issue}</span>
    <Button variant="plain" type="button" disabled={busy} onClick={refresh}>{busy ? '检测中…' : '重新检测'}</Button>
  </div>
}

function Conversation({ compose, name, enabled, chat, resumeChat, children, room, query, settings, sending, setSending }) {
  const history = useRef({ rows: [], more: false } as Feed)
  const [{ rows: messages, more }, setFeed] = useState(history.current)
  function updateFeed(next: Feed) {
    history.current = next
    setFeed(next)
  }
  const [files, setFiles] = useState([] as File[])
  const entering = useRef(new Set<string>())
  const sequence = useRef(0)
  const delivered = useRef(new Map<string, string>())
  const [thinking, setThinking] = useState(false)
  const [pending, setPending] = useState(null as PendingBubble | null)
  const [unsent, setUnsent] = useState([] as PendingBubble[])
  const typing = useRef('')
  const showHistory = useRef(false)
  const mounted = useRef(true)
  const [actorId, setActorId] = useState(room.role)
  const [closing, setClosing] = useState(false)
  const [error, setError] = useState('')
  const [connection, setConnection] = useState('')
  const [scrolled, setScrolled] = useState(false)
  const [loading, setLoading] = useState(false)
  const [reading, setReading] = useState(true)
  const [sync, resync] = useState(0)
  const field = useRef(null)
  const [compact, setCompact] = useState(false)
  React.useLayoutEffect(() => {
    const input = field.current
    if (!input || typeof ResizeObserver === 'undefined') return
    const measure = () => setCompact(input.clientWidth < 150)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(input)
    return () => observer.disconnect()
  }, [])
  const picker = useRef(null)
  const feed = useRef(null)
  const timeline = useRef<HTMLDivElement | null>(null)
  const pageRequest = useRef<AbortController | null>(null)
  const bottom = useRef(0)
  const lock = useRef(false)
  const pinned = useRef(true)
  const anchor = useRef<{ node: HTMLElement; top: number } | null>(null)
  const open = compose.open
  const available = enabled && chat.running
  const disabled = !available || sending
  const ready = !!(compose.draft.trim() || files.length)
  function latest() {
    const el = feed.current
    if (el) {
      el.scrollTop = el.scrollHeight
      bottom.current = el.scrollTop
    }
    pinned.current = true
    setScrolled(false)
  }
  function openChat(history = false) {
    showHistory.current = history
    setClosing(false)
    pinned.current = true
    bottom.current = 0
    compose.setCompose(true)
  }
  function closeChat() {
    setClosing(motionAllowed(feed.current))
    pageRequest.current?.abort()
    setLoading(false)
    compose.setCompose(false)
    field.current?.focus?.({ preventScroll: true })
    void compose.refresh?.()
  }
  React.useLayoutEffect(() => {
    if (!closing) return
    const layer = feed.current?.parentElement
    if (!layer) return setClosing(false)
    return afterTransition(layer, 'opacity', () => setClosing(false))
  }, [closing])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      pageRequest.current?.abort()
    }
  }, [])
  React.useLayoutEffect(() => {
    const el = feed.current
    if (!open || !el || !timeline.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => { if (pinned.current) latest() })
    observer.observe(el)
    observer.observe(timeline.current)
    return () => observer.disconnect()
  }, [open])
  React.useLayoutEffect(() => {
    const el = feed.current
    const track = timeline.current
    if (!el || !track || !open) return
    const saved = anchor.current
    anchor.current = null
    const from = bottom.current
    if (saved?.node.isConnected) {
      const delta = saved.node.offsetTop - saved.top
      const reveal = el.scrollTop < 90 ? Math.min(delta, el.clientHeight * .7) : 0
      el.scrollTop += delta
      if (reveal > 0) {
        pinned.current = false
        el.scrollBy({ top: -reveal, behavior: motionAllowed(el) ? 'smooth' : 'instant' })
      }
    }
    else if (pinned.current) latest()
    if (!entering.current.size) return
    const incoming = [...track.querySelectorAll<HTMLElement>('article[data-bubble]')]
      .filter(node => entering.current.has(node.dataset.bubble))
    entering.current.clear()
    if (!pinned.current || !motionAllowed(track)) return
    const pushed = from > 0 ? Math.min(100, Math.max(0, el.scrollTop - from)) : 0
    if (pushed) playMotion(track, [{ transform: 'translateY(' + pushed + 'px)' }, { transform: 'none' }], { duration: 270 })
    const height = el.clientHeight
    const rise = incoming.map(node =>
      entranceDistance(height, node.offsetTop + node.offsetHeight - el.scrollTop, node.dataset.side === 'in'))
    incoming.forEach((node, index) => {
      const mine = node.dataset.side === 'in'
      playMotion(node, [
        { opacity: .16, transform: 'translate3d(' + (mine ? 12 : -10) + 'px,' + rise[index] + 'px,0) scale(.84)' },
        { opacity: 1, transform: 'translate3d(0,-2px,0) scale(1.012)', offset: .86 },
        { opacity: 1, transform: 'none' },
      ], { duration: rise[index] > 96 ? 545 : 380, delay: index * 55, fill: 'backwards',
        easing: 'cubic-bezier(.2,.77,.29,1)' })
    })
  }, [messages, open, pending, thinking])
  React.useLayoutEffect(() => {
    const input = field.current
    if (!input?.style) return
    input.style.height = 'auto'
    input.style.height = input.scrollHeight + 'px'
    if (pinned.current && open) latest()
  }, [compose.draft, open, compact])

  useEffect(() => {
    if (!open || !available || sending) { setThinking(false); return }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let revision = ''
    async function read() {
      try {
        const response = await fetch(API + '/companion/history?' + query + '&after=' + revision, {
          signal: controller.signal, cache: 'no-store',
        })
        const page = await response.json()
        if (controller.signal.aborted || lock.current) return
        if (!response.ok || !page.ok || !page.revision) throw Error()
        setConnection('')
        setThinking(page.thinking === true)
        setReading(false)
        const initial = !revision
        revision = page.revision
        if (page.actorId) setActorId(page.actorId)
        if (page.messages) {
          const previous = history.current
          const next = mergePage(previous, page)
          const arrived = newBubbleIds(previous, next, initial)
          for (const id of arrived) entering.current.add(id)
          if (arrived.length && next.rows.slice(-arrived.length).some(row => row.direction === 'out')) notifyUsageChanged()
          updateFeed(next)
        }
        void read()
      } catch {
        if (controller.signal.aborted) return
        setThinking(false)
        setConnection('连接中断，正在重试…')
        timer = setTimeout(read, 3500)
      }
    }
    void read()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [open, available, sync, sending])

  async function older() {
    if (loading || lock.current || !messages.length) return
    setLoading(true)
    const oldest = messages[0].id
    const controller = new AbortController()
    pageRequest.current = controller
    try {
      const response = await fetch(API + '/companion/history?' + query + '&before=' + encodeURIComponent(oldest), {
        signal: controller.signal, cache: 'no-store',
      })
      const page = await response.json()
      if (controller.signal.aborted) return
      if (!page.ok || !feed.current) throw Error()
      const next = mergePage(history.current, page, oldest)
      if (next === history.current) return
      const node = timeline.current?.querySelector('article')
      if (node) anchor.current = { node, top: node.offsetTop }
      updateFeed(next)
    } catch {
      if (!controller.signal.aborted) setError('读取更早消息失败，请重试')
    } finally {
      if (pageRequest.current === controller) {
        pageRequest.current = null
        setLoading(false)
      }
    }
  }

  async function send() {
    if (!ready || disabled || lock.current) return
    if (unsent.length >= 3) {
      setError('请先处理上方未发送的消息。')
      return
    }
    lock.current = true
    const draft = compose.draft
    const text = draft.trim()
    pageRequest.current?.abort()
    anchor.current = null
    const key = 'outbox-' + ++sequence.current
    entering.current.add(key)
    pinned.current = true
    const attempt = { key, at: Date.now(), draft, files }
    setPending(attempt)
    typing.current = ''
    if (!open) openChat()
    setSending(true)
    setError('')
    compose.setDraft('')
    field.current?.focus?.({ preventScroll: true })
    try {
      const result = await post('/companion/say', {
        ...room, text, withHistory: !open || reading, files: await Promise.all(files.map(upload)),
      })
      if (!mounted.current) return
      if (!result?.ok || !result.message?.id) {
        throw Error(result?.message || '发送失败，请稍后重试')
      }
      setActorId(result.message.userId)
      settleBubble(delivered.current, key, result.message)
      setFiles([])
      const previous = history.current
      const snapshot = Array.isArray(result.messages) ? mergePage(previous, result) : previous
      const next = appendReceipt(snapshot, result.message)
      if (!previous.rows.some(row => row.id === result.message.id)) {
        const index = next.rows.findIndex(row => row.id === result.message.id)
        if (index !== -1) for (const row of next.rows.slice(index + 1, index + 5)) entering.current.add(row.id)
      }
      updateFeed(next)
      if (next === previous) latest()
    } catch (cause) {
      if (!mounted.current) return
      const recovery = recoverDraft(attempt, typing.current)
      if (recovery.unsent) setUnsent(rows => [...rows, attempt])
      else compose.setDraft(recovery.draft)
      setFiles(recovery.files)
      setError(cause.message || '发送失败，请重试')
    } finally {
      lock.current = false
      if (mounted.current) {
        setPending(null)
        setSending(false)
      }
    }
  }
  function resolveUnsent(item: PendingBubble, restore: boolean) {
    if (restore) {
      if (sending || compose.draft || files.length) return
      compose.setDraft(item.draft)
      setFiles(item.files)
      field.current?.focus?.({ preventScroll: true })
    }
    setError('')
    setUnsent(rows => rows.filter(row => row !== item))
  }
  const bubbles = React.useMemo(() => messages.map(message => {
      const mine = message.direction === 'in' && message.userId === actorId
      const key = delivered.current.get(message.id) || message.id
      return <ChatBubble as="article" key={key} mine={mine} data-side={mine ? 'in' : 'out'}
        data-bubble={key}
        label={room.kind === 'group' && <strong>{message.userName}</strong>}
        time={<time title={new Date(message.at).toLocaleString()}>{timeLabel(message.at)}</time>}>
        {content(message, query)}
      </ChatBubble>
    }), [messages, actorId, query, room.kind])
  return <>
    <div className="companion-scene" data-open={open || undefined} data-closing={closing || undefined}>
      <div className="companion-welcome" inert={open || undefined} aria-hidden={open ? true : undefined}>{children}</div>
      {(open || closing) && <section className="companion-room" aria-hidden={!open || undefined}
        inert={!open || undefined} aria-label={room.kind === 'group' ? '群聊记录' : '私聊记录'}>
        <div className="companion-feed" role="log" aria-label="聊天记录" ref={feed}
          onScroll={e => {
            const el = e.currentTarget
            pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 48
            setScrolled(!pinned.current)
          }}>
          <div className="companion-timeline" ref={timeline}
            data-history={showHistory.current && messages.length > 0 || undefined}>
          {more && <Button variant="plain" className="companion-more" type="button" disabled={loading || sending} onClick={older}>
            {loading ? '正在读取…' : '查看更早消息'}
          </Button>}
          {!messages.length && !pending && !connection && available && (reading
            ? <Pending label="正在读取聊天记录" /> : <small>还没有消息</small>)}
          {[...bubbles, pending && <ChatBubble as="article" key={pending.key} mine data-side="in" aria-busy
            data-bubble={pending.key}
            label={room.kind === 'group' && <strong>{room.role}</strong>} time={<time>发送中</time>}>
            {[pending.draft.trim(), ...pending.files.map(file => file.name)].filter(Boolean).join('\n')}
          </ChatBubble>]}
          {thinking && !pending && available && <ChatBubble as="article" mine={false} data-side="out">
            <span className="companion-thinking" role="status" aria-label="正在思考"><i/><i/><i/></span>
          </ChatBubble>}
          </div>
        </div>
        {scrolled && <Button variant="plain" type="button" className="companion-latest" onClick={latest} aria-label="回到最新消息">
          <svg viewBox="0 0 24 24"><path d="M12 4v16m-7-7 7 7 7-7"/></svg>
        </Button>}
      </section>}
    </div>
    {!enabled ? <p role="status">机器人总开关已关闭，可在运行概览中开启。</p> :
      !chat.running ? <p role="status">{chat.failed ? '首页对话暂时不可用。' : '首页对话已停用。'}
        <Btn small onClick={resumeChat}>{chat.failed ? '重试' : '启用对话'}</Btn></p> :
      error ? <p role="alert">{error}</p> : open && connection ? <p role="status">{connection}
        <Button variant="plain" type="button" onClick={() => resync(n => n + 1)}>重连</Button></p> : open ? <ChatModelNotice /> : null}
    {!!unsent.length && <div className="companion-unsent" aria-label="未发送的消息">
      {unsent.map(item => <div key={item.key}>
        <span>未发送 · {item.draft || item.files.map(file => file.name).join('、')}</span>
        <Btn small disabled={!!(sending || compose.draft || files.length)}
          title={compose.draft || files.length ? '输入框清空后可恢复' : '恢复到输入框'}
          onClick={() => resolveUnsent(item, true)}>恢复</Btn>
        <Btn small onClick={() => resolveUnsent(item, false)}>移除</Btn>
      </div>)}
    </div>}
    {!!files.length && !pending && <div className="companion-files">{files.map((file, i) =>
      <Button variant="plain" key={i} type="button" disabled={sending} onClick={() => setFiles(files.filter(f => f !== file))}
        aria-label={'移除附件 ' + file.name}>{file.name} ×</Button>)}</div>}
    <ChatBar field={field} label="首页聊天输入" disabled={!available} value={compose.draft}
      onValue={text => { typing.current = text; compose.setDraft(text); setError('') }} onSend={() => { void send() }}
      placeholder={room.kind === 'private' && room.role === 'admin'
        ? (compact ? '聊点什么…' : '和' + name + '聊点什么…') : room.role + (room.kind === 'group' ? ' · 群聊' : ' · 私聊')}
      leading={<IconButton data-glide label="对话设置"
        aria-haspopup="dialog" onClick={settings} disabled={disabled}
        icon={<svg viewBox="0 0 24 24"><path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/></svg>} />}>
      <input hidden type="file" ref={picker} multiple onChange={e => {
        const next = [...files, ...Array.from(e.target.files)] as File[]
        e.target.value = ''
        if (next.length > 5 || next.reduce((total, f) => total + f.size, 0) > 5242880)
          return setError('每次最多 5 个附件，合计不超过 5 MB')
        setError('')
        setFiles(next)
      }} />
      <IconButton data-glide disabled={disabled} label="添加附件" onClick={() => picker.current.click()}
        icon={<svg viewBox="0 0 24 24"><path d="M12 3v18M3 12h18" /></svg>} />
      <IconButton data-glide disabled={sending || (!open && !available)} label={open ? '收起聊天' : '查看聊天记录'}
        aria-expanded={open} onClick={open ? closeChat : () => openChat(true)}
        icon={<svg className="ab-history-symbol" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 10a8.5 8.5 0 1 1 1 7M4 4v6h6m2-3v5l3 2"/>
          <path d="M5 15l7-7 7 7"/>
        </svg>} />
      <FoldSend sequence={sequence.current} pending={sending} disabled={disabled || !ready} />
    </ChatBar>
  </>
}
