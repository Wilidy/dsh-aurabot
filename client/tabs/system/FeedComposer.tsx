import React, { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { ChatBar } from '../../openaffectui/ui/ChatComposer'
import { FoldSend } from '../../react-bits/FoldSend'
import { IconButton } from '../../affectui/IconButton.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { post } from '../../core/api/api.ts'
import { upload } from '../overview/CompanionMedia.tsx'
import type { FeedBot, FeedRoom } from './feed-model.ts'

export function FeedComposer({ bot, room, epoch, onSent }: {
  bot: FeedBot; room: FeedRoom; epoch: string; onSent: () => void
}) {
  const [text, setText] = useState('')
  const [files, setFiles] = useState([] as File[])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const field = useRef(null)
  const picker = useRef(null)
  const active = useRef(false)
  const pending = useRef(false)
  const sequence = useRef(0)
  const disabled = busy || !bot.online
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const ready = text.trim() || files.length
  async function send() {
    if (pending.current || disabled || !ready) return
    pending.current = true
    sequence.current++
    setBusy(true)
    setError('')
    try {
      const data = await Promise.all(files.map(upload))
      if (!active.current) return
      const result = await post('/panel/messages/send',
        { epoch, seq: room.last.seq, room: room.id, text, files: data }, AbortSignal.timeout(65000))
      if (!active.current) return
      if (!result?.ok) return setError(result?.message || '发送失败，请核对群内记录')
      setText('')
      setFiles([])
      onSent()
      requestAnimationFrame(() => field.current?.focus())
    } catch {
      if (active.current) setError('附件读取或发送失败，请检查后重试')
    } finally {
      pending.current = false
      if (active.current) setBusy(false)
    }
  }
  function add(incoming: File[]) {
    const next = [...files, ...incoming]
    if (next.length > 5 || next.reduce((total, file) => total + file.size, 0) > 5242880)
      return setError('每次最多 5 个附件，合计不超过 5 MB')
    setFiles(next)
    setError('')
  }
  return <div className="feed-compose" onPaste={e => {
    if (disabled || !e.clipboardData.files.length) return
    e.preventDefault()
    add(Array.from(e.clipboardData.files))
  }}>
    {error && <small role="alert">{error}</small>}
    {!!files.length && <div className="companion-files">{files.map((f, i) =>
      <Button variant="plain" type="button" key={i} disabled={busy} aria-label={'移除附件 ' + f.name}
        onClick={() => setFiles(files.filter((_, n) => n !== i))}>{f.name} ×</Button>)}</div>}
    <ChatBar label="群聊消息" field={field} value={text} onValue={v => { setError(''); setText(v) }}
      disabled={disabled} placeholder={bot.online ? '以' + bot.name + '的身份发到「' + room.name + '」' : '机器人已离线'}
      onSend={() => { void send() }} leading={
        <IconButton data-glide label="添加附件" disabled={disabled} onClick={() => picker.current.click()}
          icon={<svg viewBox="0 0 24 24" width="21" height="21" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 3v18M3 12h18" /></svg>} />}>
      <input hidden ref={picker} type="file" multiple onChange={e => {
        add(Array.from(e.currentTarget.files))
        e.currentTarget.value = ''
      }} />
      <FoldSend sequence={sequence.current} pending={busy} disabled={disabled || !ready} />
    </ChatBar>
  </div>
}
