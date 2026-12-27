import React from '../../core/ui/react.ts'
import { SegmentedControl } from '../../affectui/SegmentedControl.tsx'
import { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { post } from '../../core/api/api.ts'
import { copy } from '../../core/ui/format.ts'
import { Btn } from '../../core/ui/ui.ts'
import { accountNumber, adapterAccountName, platformLabel } from '../../core/ui/bot-account.ts'
import { useAdapters } from './use-adapters.ts'

export function ConnectionProgress({ instance, enabled }) {
  const { data, error, load } = useAdapters()
  const [retrying, setRetrying] = useState(false)
  const [message, setMessage] = useState('')
  const row = data?.connections.find((bot) => bot.instance === instance)
  const lampState = !enabled
    ? 'error'
    : error || row?.status === 'error' || row?.status === 'offline'
      ? 'error'
      : row?.status === 'online'
        ? 'online'
        : 'connecting'
  const displayName =
    row?.nickname ||
    accountNumber(row) ||
    (row?.status === 'online' ? row.id : '正在获取机器人信息…')
  const displayId = row?.selfId || row?.appId || row?.id || '等待获取账号 ID'
  const statusText = !enabled
    ? '已保存，开启机器人总开关后连接'
    : error ||
      (row?.status === 'online'
        ? '机器人已上线'
        : retrying
          ? '正在重试连接…'
          : message || row?.reason || '正在连接机器人…')
  async function reconnect() {
    setRetrying(true)
    try {
      const result = await post('/bots/reconnect', { instance })
      setMessage(result.ok ? '' : result.message)
      await load()
    } finally {
      setRetrying(false)
    }
  }
  return (
    <div className="ab-connect-status-card" data-state={lampState}>
      <span className="ab-bot-list-avatar ab-connect-avatar" aria-hidden="true">
        <b>{Array.from(String(displayName))[0] || '🤖'}</b>
        {row?.avatar ? (
          <img
            key={row.avatar}
            src={row.avatar}
            alt=""
            referrerPolicy="no-referrer"
            onError={(e) => {
              e.currentTarget.hidden = true
            }}
          />
        ) : null}
        <i className="ab-conn-lamp" data-state={lampState} />
      </span>
      <div className="ab-connect-meta">
        <div className="ab-connect-name-line">
          <b className="ab-full-name" title={displayName}>{displayName}</b>
          <span className="ab-connect-id">{displayId}</span>
        </div>
        <p className="ab-connect-state-text" role="status" title={statusText}>
          <i className="ab-conn-lamp-dot" data-state={lampState} aria-hidden="true" />
          <span>{statusText}</span>
        </p>
      </div>
      <div className="ab-connect-action">
        {enabled && (row?.status === 'error' || row?.status === 'offline') ? (
          <Btn small disabled={retrying} onClick={reconnect}>
            重试连接
          </Btn>
        ) : null}
      </div>
    </div>
  )
}

function FavoriteImport({ row, toast, onBusy }) {
  const [state, setState] = useState('ask')
  async function start() {
    setState('pending')
    onBusy?.(true)
    try {
      const result = await post('/panel/connect/import-favorites', {
        platform: row.platform, botId: row.id, selfId: row.selfId, instance: row.instance,
      })
      if (!result.ok) throw Error(result.message || '导入失败')
      setState('started')
    } catch (error) {
      setState('ask')
      toast(error.message, 'err')
    } finally {
      onBusy?.(false)
    }
  }
  return <div className="ab-grid ab-guide-import">
    <strong>导入这个账号收藏的 QQ 表情包</strong>
    {state === 'ask' && <span className="ab-muted">导入时会自动添加并启用表情包插件。</span>}
    {state === 'ask' ? <div className="ab-flex">
      <Btn small onClick={start}>导入平台表情包</Btn>
      <Btn small onClick={() => setState('skip')}>暂不导入</Btn>
    </div> : <span role="status">{state === 'pending' ? '正在启用表情包插件…' :
      state === 'started' ? '已开始导入，可在「表情包 → 账号表情库」查看进度。' : '已跳过，以后可在表情包页面导入。'}</span>}
  </div>
}

export function PairNewBot({ instance, selfId, toast, offerImport, onImportBusy = undefined, enabled, onOnlineChange, onBoundChange = undefined, onPaired = undefined }) {
  const { data, error, load } = useAdapters()
  const row = data?.connections.find((bot) => bot.instance === instance)
  const mismatch = row?.status === 'online' && row.selfId && selfId && String(selfId) !== row.selfId
  const online = enabled && !error && !mismatch && row?.status === 'online' && Boolean(row.selfId)
  const paired = data?.owners.some(owner => owner.botId && (owner.botId === instance || owner.botId === row?.id))
  useEffect(() => {
    if (paired) onPaired?.(true)
  }, [paired, onPaired])
  React.useLayoutEffect(() => {
    onOnlineChange(Boolean(online))
    if (!online) onBoundChange?.(false)
  }, [online, onOnlineChange, onBoundChange])
  if (!enabled) return <p role="status">配置已保存。请在运行概览开启机器人总开关后检查连接。</p>
  if (mismatch)
    return (
      <p role="alert">{`实际登录的是 ${row.selfId}，与填写的 ${selfId} 不符。请返回修改账号或网关地址。`}</p>
    )
  if (!row || !online)
    return (
      <p role="status">
        {error || row?.reason || '正在核对登录账号，核对通过后可绑定主人。'}
      </p>
    )
  return (
    <div className="ab-guide-pair">
      <BindOwner
        key={JSON.stringify([row.instance, row.platform, row.id, row.selfId])}
        row={row}
        owners={data.owners}
        toast={toast}
        reload={load}
        onBoundChange={onBoundChange}
      />
      {offerImport && <FavoriteImport key={row.id + ':' + row.selfId} row={row} toast={toast} onBusy={onImportBusy} />}
    </div>
  )
}

export function BindOwner({ row, owners, toast, reload, onBoundChange = undefined, inline = false }) {
  const [ticket, setTicket] = useState(null)
  const [method, setMethod] = useState('manual')
  const [recipient, setRecipient] = useState('')
  const [code, setCode] = useState('')
  const manual = method === 'manual'
  const current = owners.filter(
    (o) => o.platform === row.platform && (o.botId === row.id || (!row.instanceScoped && !o.botId)),
  )
  const hasOwner = current.some((o) => (o.role ?? 5) === 5)
  const autoIssue = !inline && !hasOwner && manual
  const issuedOnEntry = useRef(false)
  const [busy, setBusy] = useState(autoIssue)
  useEffect(() => {
    onBoundChange?.(hasOwner)
  }, [hasOwner])
  useEffect(() => {
    if (!ticket) return
    const timer = setTimeout(() => setTicket(null), Math.max(0, ticket.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [ticket])
  const bind = async (action: string) => {
    setBusy(true)
    try {
      const result = await post('/panel/connect/owner', {
        action, recipient: manual ? undefined : recipient.trim(), code: action === 'verify' ? code.trim() : undefined,
        instance: row.instance,
        platform: row.platform,
        botId: row.id,
        selfId: row.selfId,
      })
      if (!result.ok) {
        toast(result.message, 'err')
        return
      }
      setCode('')
      if (action === 'verify') {
        setTicket(null)
        toast('已绑定主人', 'ok')
      } else setTicket({ ...result, count: current.length })
      if (action !== 'issue') await reload()
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!autoIssue) {
      issuedOnEntry.current = false
      return
    }
    if (issuedOnEntry.current || ticket) return
    issuedOnEntry.current = true
    void bind('issue')
  }, [autoIssue])
  const activeTicket = !hasOwner && ticket && ticket.count === current.length && ticket.expires > Date.now()
  const issueLabel = busy ? '生成中…' : activeTicket ? '重新生成验证码' : '生成绑定验证码'
  return (
    <div className="ab-grid">
      {!inline && <b>{platformLabel(row.platform) + ' · ' + adapterAccountName(row, '', row.id)}</b>}
      {!inline && !hasOwner && !activeTicket && <span className="ab-muted" role="status">
        {manual && busy ? '正在生成绑定验证码…' : '机器人已上线。可通过私聊验证码绑定主人，也可以稍后再绑定。'}
      </span>}
      {current.map((o) => (
        <small key={o.userId}>{(o.role === 4 ? '管理员' : '拥有者') + ' · ' + o.userId}</small>
      ))}
      {!hasOwner && <SegmentedControl aria-label="绑定主人方式" fullWidth disabled={busy}
        options={[{ value: 'manual', label: '手动私聊验证' }, { value: 'send', label: '机器人主动私聊验证' }]}
        value={method} onChange={value => { if (!busy && value !== method) { setTicket(null); setCode(''); setMethod(value) } }} />}
      {!manual && !hasOwner && <>
        <label>你的平台用户 ID
          <input className="ab-input wide" value={recipient} disabled={busy} placeholder="请输入自己的用户 ID"
            onChange={e => { setRecipient(e.currentTarget.value); setTicket(null); setCode('') }} />
        </label>
        {activeTicket && <label>已发送私聊，请在 5 分钟内输入收到的验证码
          <input className="ab-input wide" value={code} disabled={busy} autoComplete="one-time-code" placeholder="AB-…"
            onChange={e => setCode(e.currentTarget.value)} />
        </label>}
      </>}
      {manual && activeTicket && (
        <div className="ab-note" role="status">
          请在 5 分钟内将验证码私聊发给机器人。此码仅绑定当前实例，同一账号的其他实例需分别生成并发送验证码。
          <code style={{ display: 'block', userSelect: 'all' }}>{ticket.code}</code>
        </div>
      )}
      {hasOwner ? (
        <small>主人可以在已放行的会话中授权管理员、管理名单。</small>
      ) : (
        <div className="ab-flex">
          {manual && activeTicket && <Btn small kind="primary" disabled={busy}
            onClick={() => copy(ticket.code, toast, '验证码已复制，请私聊发送给机器人')}>复制验证码</Btn>}
          {!manual && activeTicket && <Btn kind="primary" small disabled={busy || !code.trim()} onClick={() => bind('verify')}>验证并绑定</Btn>}
          <Btn small disabled={busy || (!manual && !recipient.trim())} onClick={() => bind(manual ? 'issue' : 'send')}>
            {manual ? issueLabel : activeTicket ? '重新发送验证码' : '发送私聊验证码'}
          </Btn>
        </div>
      )}
    </div>
  )
}
