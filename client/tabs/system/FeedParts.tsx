import React, { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { DialogSurface } from '../../openaffectui/ui/Modal.tsx'
import { get } from '../../core/api/api.ts'
import type { FeedPart } from '../../../src/types/core/feed-message.ts'
import type { FeedRoom } from './feed-model.ts'

const watchers = new WeakMap<Element, {
  observer: IntersectionObserver
  listeners: Map<Element, (visible: boolean) => void>
}>()
export function observeMedia(node: Element, update: (visible: boolean) => void) {
  const root = node.closest('.feed-history')!
  let watcher = watchers.get(root)
  if (!watcher) {
    const listeners = new Map<Element, (visible: boolean) => void>()
    const observer = new IntersectionObserver(entries => {
      for (const item of entries) listeners.get(item.target)?.(item.isIntersecting)
    }, { root, rootMargin: '240px' })
    watcher = { listeners, observer }
    watchers.set(root, watcher)
  }
  const { listeners, observer } = watcher
  listeners.set(node, update)
  observer.observe(node)
  return () => {
    if (!listeners.delete(node)) return
    observer.unobserve(node)
    if (!listeners.size) {
      observer.disconnect()
      watchers.delete(root)
    }
  }
}

export function Quote({ part, detail }: { part: Extract<FeedPart, { kind: 'quote' }>; detail: string }) {
  const ref = useRef(null)
  const [value, setValue] = useState(null)
  useEffect(() => {
    if (part.text) return
    let live = true
    const stop = observeMedia(ref.current, visible => {
      if (!visible) return
      stop()
      void get(detail).then(result => { if (live) setValue(result) })
    })
    return () => { live = false; stop() }
  }, [detail, part.text])
  const sender = part.sender || value?.name
  return <blockquote ref={ref} className="feed-quote">
    {sender && <strong>{sender}</strong>}
    <span>{part.text || value?.text || (value ? '引用的消息已不可用' : '正在读取引用…')}</span>
  </blockquote>
}

export function Mention({ part, room, detail }: {
  part: Extract<FeedPart, { kind: 'at' }>; room: FeedRoom; detail: string
}) {
  const dialog = useRef(null)
  const [info, setInfo] = useState(null)
  if (!part.id || part.id === 'all') return <span className="feed-at">@全体成员 </span>
  const member = room.messages.find(item => item.userId === part.id && !item.outgoing)
  const name = member?.sender || info?.name || part.name
  return <>
    <Button variant="plain" type="button" className="feed-at" aria-haspopup="dialog" onClick={() => {
      dialog.current.showModal()
      if (!info) void get(detail).then(setInfo)
    }}>@{name}</Button>
    <DialogSurface elementRef={dialog} className="ab-dialog feed-profile" aria-label="用户信息">
      <h3>{name}</h3>
      {info?.name && info.name !== name && <p>昵称　{info.name}</p>}
      <p>用户 ID　{part.id}</p>
      <p>所在会话　{room.name}</p>
      <div className="ab-dialog-actions">
        <Button variant="plain" type="button" className="ab-btn" onClick={() => dialog.current.close()}>关闭</Button>
      </div>
    </DialogSurface>
  </>
}
