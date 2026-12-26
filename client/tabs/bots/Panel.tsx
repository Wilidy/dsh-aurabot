import { AutoHeight } from '../../core/ui/AutoHeight.tsx'
import { FlowNumber } from '../../core/ui/CountText.tsx'
import { sandboxAdapterId } from '../../../src/core/bot/sandbox.ts'
import { platformSearch } from '../../core/canvas.ts'
import { oneBotAddressError } from '../../../packages/adapters/qq/onebot-v11/src/endpoint.ts'
import styles from './panel.css'
import React from '../../core/ui/react.ts'
import { SegmentedControl } from '../../affectui/SegmentedControl.tsx'
import { DialogSurface } from '../../openaffectui/ui/Modal.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { SatoriAccount } from '../overview/satori-account.ts'
import { NotRainMeowSetup, QQScan, useQQScan } from './QQScan.tsx'
import { confirmAction } from '../../core/ui/dialog.ts'
import { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { get, post } from '../../core/api/api.ts'
import { copy } from '../../core/ui/format.ts'
import { Btn, Card, Pending, Row, Select, StepProgress, cx } from '../../core/ui/ui.ts'
import { SchemaField, fieldVisible } from '../system/schema-field.ts'

import {
  AccountIdentity,
  accountName,
  accountNumber,
  adapterAccountName,
  adapterLabel,
  isAccountEnabled,
  platformHomepage,
  platformLabel,
  STATUS_DOT,
  STATUS_TEXT,
} from '../../core/ui/bot-account.ts'

interface Field {
  key: string
  type: string
  label?: string
  hint?: string
  hidden?: boolean
  required?: boolean
  default?: unknown
}
interface Adapter {
  id: string
  name: string
  platforms: string[]
  reusable: boolean
  fields: Field[]
  settings: Record<string, any>
}
interface Connection {
  instance: string
  platform: string
  id: string
  selfId: string
  status: string
  reason?: string
  adapterEnabled?: boolean
}

const defaults = (fields: Field[]) =>
  Object.fromEntries(fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]))

function useAdapters(poll = true) {
  const [data, setData] = useState(
    null as {
      adapters: Adapter[]
      connections: Connection[]
      owners: any[]
    } | null,
  )
  const [error, setError] = useState('')
  const lastSnap = useRef('')
  const load = async (force = false) => {
    if (!force && document.hidden) return
    const r = await get('/panel/adapters')
    if (r.ok === false) return setError(String(r.message || '读不到适配器列表'))
    setError('')
    const next = {
      adapters: r.adapters || [],
      connections: r.connections || [],
      owners: r.owners || [],
    }
    const snap = JSON.stringify(next)
    if (force || snap !== lastSnap.current) {
      lastSnap.current = snap
      setData(next)
    }
  }
  useEffect(() => {
    load(true)
    if (!poll) return
    const timer = setInterval(() => load(false), 4000)
    return () => clearInterval(timer)
  }, [poll])
  return { data, error, load: () => load(true) }
}

const docsUrl = 'https://aureth-labs.github.io/dsh-aurabot-qq-docs/'
const stepLabels: Record<string, string> = {
  '0': '选择平台',
  '1': '选择协议',
  '2': '连接方式与参数',
  notrainmeow: '内置 OneBot V11 协议实现接入',
  '4': '绑定主人账号（可选）',
}

const connectionRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('')

export function ConnectGuide({
  adapters,
  st,
  reserved = undefined,
  guideRequest = '',
  prepareSlot = async () => reserved,
  cancelGuide = undefined,
  initialId = '',
  initialPlatform = '',
  initialSettings = {},
  assisted = false,
  autoCreate = false,
  onDone,
  onBusy = (_busy: boolean) => {},
  onPaired = undefined,
  toast,
}) {
  const externalAdapters = adapters.filter((adapter) => adapter.id !== sandboxAdapterId)
  const normalizedInitialId =
    initialId === 'adapter-onebot-notrainmeow' ? 'adapter-onebot' : initialId
  const first: Adapter | undefined = externalAdapters.find((a) => a.id === normalizedInitialId)
  const firstPlatform = first?.platforms.length === 1 ? first.platforms[0] : ''
  const [step, setStep] = useState(first?.platforms.includes(initialPlatform) ? '2' : '0')
  const [platform, setPlatform] = useState(initialPlatform || firstPlatform)
  const [adapterId, setAdapterId] = useState(normalizedInitialId || '')
  const [created, setCreated] = useState('')
  const [ownerBound, setOwnerBound] = useState(false)
  const [online, setOnline] = useState(false)
  const [settings, setSettings] = useState(
    first ? { ...defaults(first.fields), ...initialSettings } : {},
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef(null)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    heading.current?.closest('dialog')?.scrollTo({ top: 0 })
  }, [step])
  const pending = useRef(false)
  const [requestId] = useState(() => guideRequest || connectionRequestId())
  const platformIds = [...new Set<string>(externalAdapters.flatMap((a) => a.platforms))]
  const available = externalAdapters.filter(
    (a) => a.platforms.includes(platform) && a.id !== 'adapter-onebot-notrainmeow',
  )
  const adapter: Adapter | undefined = available.find((a) => a.id === adapterId)
  const fields =
    adapter?.fields.filter((f) => f.key !== 'platform' && fieldVisible(f, settings)) || []
  const [method, setMethod] = useState(
    'appId' in initialSettings || 'clientSecret' in initialSettings ? 'manual' : 'qr',
  )
  const [onebotMethod, setOnebotMethod] = useState(
    initialId === 'adapter-onebot-notrainmeow' ||
      (initialSettings as Record<string, any>).connectionMode === 'notrainmeow'
      ? 'auto'
      : Boolean((initialSettings as Record<string, any>).wsUrl)
        ? 'manual'
        : '',
  )
  const officialQQ = adapter?.id === 'adapter-qq-official' && platform === 'qq'
  const onebotQQ = adapter?.id === 'adapter-onebot' && platform === 'qq'
  const onebotAuto = onebotQQ && onebotMethod === 'auto'
  const onebotManual = onebotQQ && onebotMethod === 'manual'
  const number = String(settings.selfId || '').trim()
  const onebotIssue = onebotManual
    ? oneBotAddressError({ ...settings, connectionMode: 'external' }) ||
      (!/^\d+$/.test(number) ? '请填写数字格式的机器人 QQ 号。' : '')
    : ''
  const visibleSteps = [
    ...(reserved && firstPlatform ? [] : ['0']),
    ...(reserved ? [] : ['1']),
    '2',
    ...(onebotAuto ? ['notrainmeow'] : []),
    '4',
  ]
  const progress = Math.max(1, visibleSteps.indexOf(step) + 1)
  const bilibili = adapter?.id === 'adapter-bilibili'
  const scanning = bilibili || (officialQQ && method === 'qr')
  const scanPath = bilibili ? '/panel/bilibili/scan' : '/panel/qq-official/scan'
  const scan = useQQScan(scanning && step === '2', requestId, scanPath, { reserved })
  const stepValid: Record<string, boolean> = {
    '0': platformIds.includes(platform),
    '1': Boolean(adapter),
    '2': onebotQQ
      ? onebotAuto
        ? true
        : onebotManual &&
          !onebotIssue &&
          fields.every((f) => !f.required || String(settings[f.key] ?? '').trim())
      : scanning
        ? Boolean(scan.state.instance)
        : (adapterId !== 'adapter-satori' || Boolean(settings.loginPlatform && settings.selfId)) &&
          fields.every((f) => !f.required || String(settings[f.key] ?? '').trim()),
    notrainmeow: Boolean(created),
    '4': true,
  }
  const changeAdapter = (id: string) => {
    if (id !== adapterId) {
      setAdapterId(id)
      setCreated('')
      setOnebotMethod('')
      setSettings(defaults(adapters.find((a) => a.id === id)?.fields || []))
    }
  }
  const advance = async () => {
    if (pending.current || !stepValid[step]) return
    setError('')
    if (step === '0') {
      if (!adapter) changeAdapter(available[0]?.id || '')
      setStep(reserved ? '2' : '1')
      return
    }
    if (step === '1') {
      setStep('2')
      return
    }
    if (step === '2' && onebotAuto) {
      setStep('notrainmeow')
      return
    }
    pending.current = true
    setBusy(true)
    onBusy(true)
    try {
      const request = { adapterId, platform, requestId, reserved, newAccount: true }
      let instance = created
      if (step === '2') {
        if (scanning) instance = scan.state.instance
        else {
          if (reserved?.draft) {
            request.reserved = await prepareSlot()
            if (!request.reserved) return setError('无法创建配置，请检查分组后重试。')
          }
          const connected = await post('/panel/connect', {
            ...request,
            phase: 'connect',
            settings: onebotManual ? { ...settings, selfId: number, connectionMode: 'external' } : settings,
            revise: Boolean(created),
          })
          if (!connected.ok) {
            setError(connected.message || '无法保存连接参数')
            return
          }
          instance = connected.instance
        }
        setCreated(instance)
      }
      setOnline(false)
      setOwnerBound(false)
      setStep('4')
      if (!reserved) toast('已保存连接设置', 'ok')
    } finally {
      pending.current = false
      setBusy(false)
      onBusy(false)
    }
  }
  const submitted = useRef(false)
  useEffect(() => {
    if (
      !autoCreate ||
      submitted.current ||
      step !== '2' ||
      !visibleSteps.every((key) => stepValid[key])
    )
      return
    submitted.current = true
    void advance()
  }, [])
  const option = (id, title, selected, choose, href = '') => (
    <div
      key={id}
      className={cx('ab-guide-option', selected === id && 'is-selected')}
      onClick={() => choose(id)}
    >
      <label className="ab-guide-option-main" onClick={(event) => event.stopPropagation()}>
        <input
          type="radio"
          name={'ab-guide-' + step}
          value={id}
          checked={selected === id}
          onChange={() => choose(id)}
        />
        <span>{title}</span>
      </label>
      {href ? (
        <a
          className="ab-guide-option-link"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => event.stopPropagation()}
        >
          跳转到该平台
        </a>
      ) : null}
    </div>
  )
  return (
    <div className="ab-connect ab-guide">
      <StepProgress label="接入适配器" step={progress} total={visibleSteps.length} />
      <AutoHeight>
        <div key={step} className="ab-guide-step ab-step-content">
          <h3 ref={heading} tabIndex={-1}>
            <small><FlowNumber value={progress} /> / <FlowNumber value={visibleSteps.length} /></small>
            {step === '4' && !online ? '检查连接' : stepLabels[step] || ''}
          </h3>
          {step === '0' && (
            <div className="ab-guide-fields">
              {platformIds.map((id) =>
                option(id, platformLabel(id), platform, setPlatform, platformHomepage(id)),
              )}
              {!platformIds.length && (
                <p className="ab-muted">请先在插件市场安装适配器。</p>
              )}
            </div>
          )}
          {step === '1' && (
            <div className="ab-guide-fields">
              {available.map((a) => option(a.id, adapterLabel(a), adapterId, changeAdapter))}
            </div>
          )}
          {step === '4' && (
            <PairNewBot
              offerImport={onebotQQ && st.modules?.some(mod => mod.id === 'stickers' && mod.running)}
              instance={created}
              selfId={number}
              toast={toast}
              enabled={st.config.enabled}
              onOnlineChange={setOnline}
              onBoundChange={setOwnerBound}
              onPaired={onPaired}
            />
          )}
          {step === '2' && (
            <div className="ab-schema-form">
              {officialQQ && (
                <div className="ab-guide-fields" role="radiogroup" aria-label="连接方式">
                  {option('qr', '手机 QQ 扫码', method, setMethod)}
                  {option('manual', '手动填写凭据', method, setMethod)}
                </div>
              )}
              {onebotQQ && (
                <div className="ab-guide-fields" role="radiogroup" aria-label="QQ 接入方式">
                  {option('auto', '内置协议，接入本机 QQ', onebotMethod, setOnebotMethod)}
                  {option(
                    'manual',
                    '连接已有的 OneBot v11 服务',
                    onebotMethod,
                    setOnebotMethod,
                  )}
                  {onebotAuto && (
                    <p className="ab-muted">下一步将下载并托管 NotRainMeow，接入时需注入本机 QQ。</p>
                  )}
                </div>
              )}
              {scanning && (
                <QQScan
                  provider={bilibili ? '哔哩哔哩' : 'QQ'}
                  state={scan.state}
                  retry={scan.retry}
                />
              )}
              {scanning && scan.state.instance && (
                <ConnectionProgress instance={scan.state.instance} enabled={st.config.enabled} />
              )}
              {!scanning &&
                (!onebotQQ || onebotManual) &&
                fields
                  .filter((f) => !(onebotQQ && f.key === 'connectionMode'))
                  .map((f) => (
                    <Row
                      key={f.key}
                      label={f.label || f.key}
                      hint={f.hint !== f.label ? f.hint : undefined}
                      fieldKey={f.key}
                      required={f.required || (onebotManual && (f.key === 'selfId' || f.key === 'wsUrl'))}
                    >
                      <SchemaField
                        field={f}
                        siblings={settings}
                        value={settings[f.key]}
                        saved={false}
                        onChange={(v) =>
                          setSettings((prev) => ({
                            ...prev,
                            ...(adapterId === 'adapter-satori' && {
                              selfId: '',
                              loginPlatform: '',
                            }),
                            [f.key]: v,
                          }))
                        }
                      />
                    </Row>
                  ))}
              {adapterId === 'adapter-satori' && (
                <SatoriAccount
                  settings={settings}
                  platform={platform}
                  change={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
                />
              )}
            </div>
          )}
          {step === 'notrainmeow' && (
            <div className="ab-guide-fields">
              <NotRainMeowSetup
                requestId={requestId}
                reserved={reserved}
                prepareSlot={prepareSlot}
                onBusy={onBusy}
                connectedInstance={created}
                onConnected={({ instance, uin }) => {
                  setCreated(instance)
                  if (uin) setSettings((prev) => ({ ...prev, selfId: uin }))
                  toast('已注入 QQ 并接入机器人', 'ok')
                }}
                onCancelled={() => {
                  if (cancelGuide) return cancelGuide()
                  setStep('2')
                  toast('已取消初始化并清理临时文件', 'ok')
                }}
                onFallbackManual={() => {
                  setOnebotMethod('manual')
                  setStep('2')
                }}
              />
              {created && <ConnectionProgress instance={created} enabled={st.config.enabled} />}
            </div>
          )}
        </div>
      </AutoHeight>
      {error && (
        <p role="alert" className="ab-note err">
          {error}
        </p>
      )}
      <div className="ab-guide-actions">
        {step === '2' && onebotIssue && <small role="status" className="ab-guide-validation">{onebotIssue}</small>}
        <a href={docsUrl} target="_blank" rel="noreferrer">
          接入文档 ↗
        </a>
        {progress > 1 && !(step === '4' && ownerBound) && (
          <Btn
            small
            disabled={busy}
            onClick={() => {
              setError('')
              if (step === 'notrainmeow') {
                setStep('2')
                return
              }
              const idx = visibleSteps.indexOf(step)
              setStep(idx > 0 ? visibleSteps[idx - 1] : '0')
            }}
          >
            上一步
          </Btn>
        )}
        {reserved && step === '4' && created && (
          <Btn disabled={busy} onClick={() => onDone(created, true)}>设置对话</Btn>
        )}
        <Btn
          kind="primary"
          disabled={busy || !stepValid[step]}
          onClick={step === '4' ? () => onDone(created) : advance}
        >
          {busy
            ? '正在保存…'
            : step === '4'
              ? !online ? '稍后检查' : ownerBound
                ? '完成'
                : '暂不绑定'
              : step === '2' && !scanning && !onebotAuto
                  ? '连接并继续'
                  : '下一步'}
        </Btn>
      </div>
    </div>
  )
}

function ConnectionProgress({ instance, enabled }) {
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

function FavoriteImport({ row, toast }) {
  const [state, setState] = useState('ask')
  async function start() {
    const query = new URLSearchParams({ platform: row.platform, botId: row.id, selfId: row.selfId })
    setState('pending')
    try {
      const result = await post('/sticker/import-favorites?' + query, { background: true })
      if (!result.ok) throw Error(result.message || '导入失败')
      setState('started')
    } catch (error) {
      setState('ask')
      toast(error.message, 'err')
    }
  }
  return <div className="ab-grid ab-guide-import">
    <strong>导入这个账号收藏的 QQ 表情包</strong>
    {state === 'ask' ? <div className="ab-flex">
      <Btn small onClick={start}>导入表情包</Btn>
      <Btn small onClick={() => setState('skip')}>暂不导入</Btn>
    </div> : <span role="status">{state === 'pending' ? '正在提交…' :
      state === 'started' ? '已提交，可在表情包页面查看进度。' : '已跳过，以后可在表情包页面导入。'}</span>}
  </div>
}

function PairNewBot({ instance, selfId, toast, offerImport, enabled, onOnlineChange, onBoundChange = undefined, onPaired = undefined }) {
  const { data, error, load } = useAdapters()
  const row = data?.connections.find((bot) => bot.instance === instance)
  const mismatch = row?.status === 'online' && selfId && String(selfId) !== row.selfId
  const online = enabled && !error && !mismatch && row?.status === 'online'
  const paired = data?.owners.some(owner => owner.botId && (owner.botId === instance || owner.botId === row?.id))
  useEffect(() => {
    if (paired) onPaired?.(true)
  }, [paired, onPaired])
  useEffect(() => {
    onOnlineChange(Boolean(online))
    if (!online) onBoundChange?.(false)
  }, [online])
  if (!enabled) return <p role="status">配置已保存。请在运行概览开启机器人总开关后检查连接。</p>
  if (mismatch)
    return (
      <p role="alert">{`实际登录的是 ${row.selfId}，与填写的 ${selfId} 不符。请返回修改账号或网关地址。`}</p>
    )
  if (!row || !online)
    return (
      <p role="status">
        {error || row?.reason || '正在核对登录账号。可以返回修改连接参数，或稍后绑定。'}
      </p>
    )
  return (
    <div className="ab-guide-pair">
      <BindOwner
        key={row.selfId}
        row={row}
        owners={data.owners}
        toast={toast}
        reload={load}
        onBoundChange={onBoundChange}
      />
      {offerImport && <FavoriteImport key={row.id + ':' + row.selfId} row={row} toast={toast} />}
    </div>
  )
}

function BindOwner({ row, owners, toast, reload, onBoundChange = undefined, inline = false }) {
  const [ticket, setTicket] = useState(null)
  const [method, setMethod] = useState('manual')
  const [recipient, setRecipient] = useState('')
  const [code, setCode] = useState('')
  const manual = method === 'manual'
  const [busy, setBusy] = useState(false)
  const current = owners.filter(
    (o) => o.platform === row.platform && (o.botId === row.id || (!row.instanceScoped && !o.botId)),
  )
  const hasOwner = current.some((o) => (o.role ?? 5) === 5)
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
      await reload()
    } finally {
      setBusy(false)
    }
  }
  const activeTicket = !hasOwner && ticket && ticket.count === current.length && ticket.expires > Date.now()
  return (
    <div className="ab-grid">
      {!inline && <b>{platformLabel(row.platform) + ' · ' + adapterAccountName(row, '', row.id)}</b>}
      {!inline && !hasOwner && !activeTicket && <span className="ab-muted">机器人已上线。可通过私聊验证码绑定主人，也可以稍后再绑定。</span>}
      {current.map((o) => (
        <small key={o.userId}>{(o.role === 4 ? '管理员' : '拥有者') + ' · ' + o.userId}</small>
      ))}
      {!hasOwner && <SegmentedControl aria-label="绑定主人方式" fullWidth disabled={busy}
        options={[{ value: 'manual', label: '手动私聊验证' }, { value: 'send', label: '机器人主动私聊验证' }]}
        value={method} onChange={value => { if (!busy) { setTicket(null); setCode(''); setMethod(value) } }} />}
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
          机器人已上线，请将此验证码私聊发送给机器人以绑定主人（五分钟有效）
          <code style={{ display: 'block', userSelect: 'all' }}>{ticket.code}</code>
        </div>
      )}
      {hasOwner ? (
        <small>主人可以在已放行的会话中授权管理员、管理名单。</small>
      ) : (
        <div className="ab-bind-actions">
          {manual && activeTicket && <Btn small kind="primary" disabled={busy}
            onClick={() => copy(ticket.code, toast, '验证码已复制，请私聊发送给机器人')}>复制验证码</Btn>}
          {!manual && activeTicket && <Btn kind="primary" small disabled={busy || !code.trim()} onClick={() => bind('verify')}>验证并绑定</Btn>}
          <Btn small disabled={busy || (!manual && !recipient.trim())} onClick={() => bind(manual ? 'issue' : 'send')}>
            {manual ? activeTicket ? '重新生成验证码' : '生成绑定验证码' : activeTicket ? '重新发送验证码' : '发送私聊验证码'}
          </Btn>
        </div>
      )}
    </div>
  )
}

export function AccountCards({ rows, go, right, toast, reload, onAdd }) {
  const [pending, setPending] = useState('')
  const restart = async (row) => {
    if (
      !(await confirmAction(
        '重新开始「' +
          (row.nickname || accountNumber(row) || row.id) +
          '」的所有会话？该账号的旧会话会归档。',
      ))
    )
      return
    setPending(row.platform + '/' + row.id)
    try {
      const result = await post('/sessions/reset', {
        platform: row.platform,
        botId: row.id,
        selfId: row.selfId,
      })
      toast(result.message, result.ok ? 'ok' : 'err')
      if (result.ok) await reload()
    } finally {
      setPending('')
    }
  }
  return (
    <section className="ab-accounts" aria-label="机器人账号">
      <header>
        <h2>机器人账号</h2>
        {right}
      </header>
      <div className="ab-account-grid">
        {rows.map((row) => {
          const status = row.status
          return (
            <div
              className="ab-account-card"
              key={JSON.stringify([row.instanceId, row.platform, row.id])}
            >
              <Button variant="plain"
                type="button"
                className="ab-account"
                title={'查看机器人配置'}
                onClick={() =>
                  go(
                    row.instanceId
                        ? 'ext:' + row.instanceId
                        : 'bots',
                  )
                }
              >
                <AccountIdentity row={row} rows={rows} />
                <span className="ab-account-status">
                  <i className={cx('ab-dot', STATUS_DOT[status])} />
                  {row.instanceId === sandboxAdapterId ? '沙盒' : STATUS_TEXT[status] || status}
                </span>
              </Button>
              <Btn
                small
                disabled={Boolean(pending) || !row.id || !row.platform}
                onClick={() => restart(row)}
              >
                {pending === row.platform + '/' + row.id ? '处理中…' : '重新开始会话'}
              </Btn>
            </div>
          )
        })}
        <Button variant="plain" type="button" className="ab-account-add" onClick={onAdd}>
          <span aria-hidden="true">＋</span>
          <span>
            <b>添加机器人</b>
            <small>连接平台账号，验证主人身份</small>
          </span>
        </Button>
      </div>
    </section>
  )
}

function BotList({ rows, owners, toast, reload, go, config }) {
  const reconnect = async (instance?: string) => {
    const r = await post('/bots/reconnect', instance ? { instance } : {})
    toast(r.message, r.ok ? 'ok' : 'err')
    reload()
  }
  if (!rows.length) return <div className="ab-muted ab-small">还没有机器人。</div>
  return (
    <div className="ab-list ab-bot-list">
      {rows.map((row) => {
        const displayName = accountName(row, rows, config)
        const presence =
          row.status === 'online'
            ? 'online'
            : row.status === 'connecting' || row.status === 'waiting'
              ? 'connecting'
              : 'offline'
        return (
          <div key={row.instance + ':' + row.platform + ':' + row.id} className="ab-list-row">
            <span className="ab-account-avatar ab-bot-list-avatar" aria-hidden>
              <b>{Array.from(String(displayName))[0]}</b>
              {row.avatar ? (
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
              <i className={cx('ab-dot', STATUS_DOT[row.status])} data-presence={presence} />
            </span>
            <div className="ab-list-main">
              <b className="ab-full-name" title={displayName}>{displayName}</b>
              <span className="ab-muted ab-small">
                {[platformLabel(row.platform), accountNumber(row) || '未登录']
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {row.reason ? (
                <span className="ab-small" style={{ color: 'var(--ab-err)' }}>
                  {row.reason}
                </span>
              ) : null}
            </div>
            <span className="ab-small">{STATUS_TEXT[row.status] || row.status}</span>
            {row.status === 'online' && row.instance !== sandboxAdapterId ? (
              <BindOwner key={row.selfId} row={row} owners={owners} toast={toast} reload={reload} inline />
            ) : null}
            <Btn
              small
              kind="danger"
              trackBusy={false}
              onClick={async () => {
                if (!(await confirmAction('断开「' + displayName + '」并移除此账号的配置？',
                  { title: '删除机器人', accept: '删除并断开', destructive: true }))) return
                const result = await post('/panel/connect/remove', {
                  instance: row.instance,
                })
                toast(result.ok ? '机器人已移除' : result.message, result.ok ? 'ok' : 'err')
                if (result.ok) await reload()
              }}
            >
              删除机器人
            </Btn>
            {row.status !== 'online' && row.instance && (
              <Btn small onClick={() => go('ext:' + row.instance)}>
                编辑连接参数
              </Btn>
            )}
            {row.status !== 'online' && row.instance ? (
              <Btn small kind="ghost" onClick={() => reconnect(row.instance)}>
                重连
              </Btn>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

export function AdapterGuide({ reserved, st, toast, reloadAccounts, close, createSlot = undefined }) {
  const slot = useRef(reserved.draft ? null : reserved)
  const prepareSlot = async () => {
    if (!slot.current) slot.current = await createSlot()
    return slot.current
  }
  const { data, error, load } = useAdapters(false)
  const dialog = useRef(null)
  const closing = useRef(false)
  const [requestId] = useState(connectionRequestId)
  const [cancelError, setCancelError] = useState('')
  const [paired, setPaired] = useState(false)
  const target = data?.adapters.find(row => row.id === reserved.moduleId)
  const [busy, setBusy] = useState(false)
  const [finishing, setFinishing] = useState(false)
  useEffect(() => {
    const box = dialog.current
    box.showModal()
    return () => box.close()
  }, [])
  const finish = async (completed: boolean, configure = false) => {
    if (busy || closing.current) return
    closing.current = true
    setFinishing(true)
    setCancelError('')
    if (completed && !slot.current && !await prepareSlot()) {
      closing.current = false
      setFinishing(false)
      return
    }
    if (!completed && slot.current) {
      try {
        const reserved = slot.current
        const instance = reserved.instance ? reserved.moduleId + '@' + reserved.instance : reserved.moduleId
        const result = await post('/panel/connect/remove', {
          instance, requestId, reserved: { id: reserved.id, groupId: reserved.groupId },
        })
        if (!result?.ok) throw Error(result?.message || '未能撤销这次添加，请重试。')
        if (result.bound) {
          completed = true
          toast('机器人已经绑定主人，已保留配置。', 'ok')
        }
      } catch (error) {
        setCancelError(error.message || '未能撤销添加，请重试。')
        closing.current = false
        setFinishing(false)
        return
      }
    }
    try {
      await reloadAccounts()
    } catch {
      toast('配置已更新，暂时无法刷新账号，请稍后刷新。', 'err')
    }
    if (reserved.draft && completed) close(completed, configure, slot.current)
    else close(completed, configure)
  }
  return (
    <DialogSurface
      className="ab-add-bot"
      elementRef={dialog}
      aria-labelledby="ab-add-bot-title"
      onCancel={event => { event.preventDefault(); void finish(paired) }}
      onClick={event => {
        if (event.target !== dialog.current) return
        const rect = dialog.current.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) void finish(paired)
      }}
    >
      <style>{styles}</style>
      <header>
        <h2 id="ab-add-bot-title">{target ? '接入 ' + adapterLabel(target) : '接入适配器'}</h2>
        <Btn small kind="ghost" disabled={busy || finishing} onClick={() => finish(paired)}>
          {paired ? '关闭' : cancelError ? '重试撤销' : '取消'}
        </Btn>
      </header>
      {finishing ? <Pending label="正在更新配置" /> : cancelError ? (
        <div role="alert" className="ab-note err">
          {cancelError} <Btn small onClick={() => finish(true)}>保留配置并退出</Btn>
        </div>
      ) : !data && !error ? (
        <Pending label="正在读取适配器配置" />
      ) : !target?.platforms?.length ? (
        <div role="alert" className="ab-note warn">
          {error || '未找到适配器的平台信息。可以重试，或保留配置后手动填写。'}
          <Btn small onClick={load}>重试</Btn>
          <Btn small onClick={() => finish(true)}>手动配置</Btn>
        </div>
      ) : (
        <ConnectGuide
          reserved={reserved}
          guideRequest={requestId}
          prepareSlot={prepareSlot}
          cancelGuide={() => finish(false)}
          initialId={target.id}
          initialPlatform={target.platforms.length === 1 ? target.platforms[0] : ''}
          adapters={[target]}
          st={st}
          toast={toast}
          onBusy={setBusy}
          onPaired={setPaired}
          onDone={(_instance, configure = false) => finish(true, configure)}
        />
      )}
    </DialogSurface>
  )
}

export function Bots({ st, toast, go, reloadAccounts, onAddBot }) {
  const { data, error, load } = useAdapters()
  return (
    <div className="ab-grid">
      <style>{styles}</style>
      <Card
        title="机器人账号"
        desc={
          <span>
            {'在目标分组添加适配器，再按提示接入机器人。 '}
            <a href={docsUrl} target="_blank" rel="noreferrer">
              查看接入文档 ↗
            </a>
          </span>
        }
        right={
          <Btn kind="primary" disabled={!data} onClick={() => onAddBot(platformSearch)}>
            添加机器人
          </Btn>
        }
      >
        {error ? (
          <div className="ab-note err">{error}</div>
        ) : !data ? (
          <i className="ab-spin" />
        ) : (
          <BotList
            go={go}
            config={st?.config}
            rows={data.connections.filter(
              (row) => isAccountEnabled(row) && row.instance !== sandboxAdapterId,
            )}
            owners={data.owners}
            toast={toast}
            reload={async () => {
              await load()
              await reloadAccounts()
            }}
          />
        )}
      </Card>
    </div>
  )
}
