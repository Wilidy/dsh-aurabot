import { AutoHeight } from '../../core/ui/AutoHeight.tsx'
import { FlowNumber } from '../../core/ui/CountText.tsx'
import { sandboxAdapterId } from '../../../src/core/bot/sandbox.ts'
import { oneBotAddressError } from '../../../packages/adapters/qq/onebot-v11/src/endpoint.ts'
import React from '../../core/ui/react.ts'
import { SatoriAccount } from '../overview/satori-account.ts'
import { NotRainMeowSetup, QQScan, useQQScan } from './QQScan.tsx'
import { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { post } from '../../core/api/api.ts'
import { Btn, Row, StepProgress, cx } from '../../core/ui/ui.ts'
import { SchemaField, fieldVisible } from '../system/schema-field.ts'
import { adapterLabel, platformHomepage, platformLabel } from '../../core/ui/bot-account.ts'
import { type Adapter, defaults } from './use-adapters.ts'
import { ConnectionProgress, PairNewBot } from './BotPairing.tsx'

export const docsUrl = 'https://aureth-labs.github.io/dsh-aurabot-qq-docs/'
const stepLabels: Record<string, string> = {
  '0': '选择平台',
  '1': '选择协议',
  '2': '连接方式与参数',
  notrainmeow: '内置 OneBot V11 协议实现接入',
  '4': '绑定主人账号（可选）',
}

export const connectionRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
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
  const checkingAccount = step === '4' && st.config.enabled !== false && !online
  const forwardDisabled = busy || !stepValid[step] || checkingAccount
  const finishLabel = online
    ? ownerBound ? '完成' : '暂不绑定'
    : checkingAccount ? '等待核对' : '稍后检查'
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
              offerImport={onebotQQ}
              onImportBusy={pending => {
                setBusy(pending)
                onBusy(pending)
              }}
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
          <Btn disabled={forwardDisabled} onClick={() => onDone(created, true)}>设置对话</Btn>
        )}
        <Btn
          kind="primary"
          disabled={forwardDisabled}
          onClick={step === '4' ? () => onDone(created) : advance}
        >
          {busy
            ? '正在保存…'
            : step === '4'
              ? finishLabel
              : step === '2' && !scanning && !onebotAuto
                ? '连接并继续'
                : '下一步'}
        </Btn>
      </div>
    </div>
  )
}
