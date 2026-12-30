import React, { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { Btn } from '../../core/ui/ui.ts'
import { DialogSurface } from '../../openaffectui/ui/Modal.tsx'
import { get, post } from '../../core/api/api.ts'
import { AccessReport, FeatureEditor, policyPath } from '../access/Policies.tsx'
import styles from '../access/policies.css'

export function FeedInspector({ view, setView, epoch }) {
  const { kind, message:m } = view
  const dialog = useRef(null)
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [confirm, setConfirm] = useState(false)
  const subject = { platform:m.platform, botId:m.botId, userId:m.userId, channelId:m.type === 'private' ? undefined : m.room }
  useEffect(() => {
    if (kind === 'menu') {
      const close = e => { if (!dialog.current?.contains(e.target)) setView(null) }
      const key = e => { if (e.key === 'Escape') setView(null) }
      document.addEventListener('pointerdown',close,true)
      document.addEventListener('keydown',key)
      dialog.current?.focus()
      return () => { document.removeEventListener('pointerdown',close,true); document.removeEventListener('keydown',key) }
    }
    let active = true
    dialog.current?.showModal()
    const request = kind === 'raw' ? get('/panel/messages/elements?' + new URLSearchParams({epoch,seq:String(m.seq)}))
      : post(policyPath,{ ...subject, action:'diagnose' })
    void request.then(r=>{ if (active) setResult(r) })
    return () => { active = false }
  }, [kind, epoch, m.seq])
  if (kind === 'menu') return <button ref={dialog} type="button" role="menuitem" className="ab-btn feed-context"
    style={{left:Math.max(8,Math.min(view.x,window.innerWidth-220)),top:Math.max(8,Math.min(view.y,window.innerHeight-60))}}
    onClick={()=>setView({kind:'raw',message:m})}>查看原始消息元素</button>
  const save = async change => {
    if (busy) return
    setBusy(true)
    try {
      const response = await post(policyPath,{...subject,...change})
      if (response.report) setResult(response)
      setNotice(response.message)
      setConfirm(false)
    } finally { setBusy(false) }
  }
  return <DialogSurface className="ab-dialog feed-inspector" elementRef={dialog} onClose={()=>setView(null)}
    aria-label={kind === 'raw' ? '消息详情' : '用户权限'}>
    <style>{styles}</style>
    <div className="ab-list-row"><strong>{kind === 'raw' ? '消息详情' : m.sender}</strong>
      <Btn small onClick={()=>dialog.current.close()}>关闭</Btn></div>
    <small>{m.platform} · {m.botId} · 用户 {m.userId}{subject.channelId && ' · 频道 ' + m.room}</small>
    {!result ? <p>读取中…</p> : !result.ok ? <p>{result.message}</p> : kind === 'raw' ? <>
      <p>{m.sender} · {new Date(m.time).toLocaleString()} · {result.messageId}</p>
      <p>{m.text}</p>
      {result.steps?.length > 0 && <div className="ab-scope-steps"><b>处理记录</b>
        <span>{result.steps.join(' → ')}</span></div>}
      <b>原始消息元素</b><small>　已省略附件地址及敏感字段</small>
      <pre>{JSON.stringify(result.elements,null,2)}</pre>
    </> : <>
      <AccessReport report={result.report} />
      <div className="ab-flex">
        {subject.channelId && <Btn small disabled={busy} onClick={()=>save({action:'list',kind:'group',block:false,add:true})}>频道加入白名单</Btn>}
        <Btn small disabled={busy} onClick={()=>save({action:'list',kind:'private',block:false,add:true})}>私聊加入白名单</Btn>
        {result.report.rank < 4 && <Btn small disabled={busy} onClick={()=>setConfirm(true)}>限制用户</Btn>}
      </div>
      {confirm && <p>将拦截此用户在本机器人下的私聊与群聊消息。
        <Btn small disabled={busy} onClick={()=>save({action:'list',kind:'private',block:true,add:true})}>确认限制</Btn>
        <Btn small onClick={()=>setConfirm(false)}>取消</Btn></p>}
      <p role="status">{notice}</p>
      {result.report.rank > 0 && result.report.rank < 4 && <details>
        <summary>{subject.channelId ? '设置此人在本频道的权限' : '设置此人在本机器人的权限'}</summary>
        <FeatureEditor save={save} busy={busy} />
      </details>}
    </>}
  </DialogSurface>
}
