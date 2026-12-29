import React, { useEffect, useState } from '../../../core/ui/react.ts'
import { get, post } from '../../../core/api/api.ts'
import { Btn, Row } from '../../../core/ui/ui.ts'
import { PasswordInput } from '../../../core/ui/PasswordInput.tsx'

const settingsHint = '也可在 DSH 左下角「设置 → 手机访问 → 局域网」中查看密码或选择「自定义」。'
const pinPattern = /^[a-zA-Z0-9]{8,64}$/
let requestNumber = 0

async function pocketRequest(
  method: 'pocket.status' | 'pin.setCustom' | 'lan.setEnabled',
  payload = {},
) {
  const rpcId = 'aurabot-pocket-' + ++requestNumber
  const response = await fetch('/dsh-pocket/' + method, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload }),
  })
  if (!response.ok) throw Error('Pocket 请求失败')
  const reply = await response.json()
  if (reply?.rpcId !== rpcId || reply.result?.ok !== true) throw Error('Pocket 未确认操作')
  return reply.result.value
}

export function PocketLanPin({ onUpdated, onClosed }) {
  const [status, setStatus] = useState('正在检测 DSH Pocket…')
  const [available, setAvailable] = useState(false)
  const [pin, setPin] = useState('')
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [action, setAction] = useState(null)
  useEffect(() => {
    let current = true
    async function load() {
      try {
        const value = await pocketRequest('pocket.status')
        if (!current) return
        const active = value.proxyRunning === true && value.lanEnabled === true
        const hasPin = typeof value.lanToken === 'string' && value.lanToken.length > 0
        setAvailable(active && value.lanAuthEnabled === true && hasPin)
        if (typeof value.lanEnabled === 'boolean') setAction(value.lanEnabled ? 'close' : 'open')
        setStatus(
          value.lanEnabled === false
            ? 'Pocket 局域网访问已关闭。'
            : !active
              ? 'Pocket 局域网入口尚未就绪。'
              : value.lanAuthEnabled === false
                ? 'Pocket 局域网访问已开启，未启用密码。'
                : hasPin
                  ? 'Pocket 已启用，局域网密码已开启。'
                  : '当前 Pocket 版本未提供密码。',
        )
      } catch {
        const { pocket } = await get('/panel/pocket-installation')
        if (!current) return
        if (pocket && (!pocket.installed || !pocket.enabled))
          setAction(pocket.installed ? 'enable' : 'install')
        setStatus(
          pocket?.installed === false
            ? '当前实例未安装 DSH Pocket。'
            : pocket?.enabled === false
              ? 'DSH Pocket 已安装，尚未启用。'
              : '无法读取 Pocket 设置。',
        )
      }
    }
    void load()
    return () => {
      current = false
    }
  }, [])

  async function applyAction() {
    setBusy(true)
    setFeedback('')
    try {
      if (action === 'open' || action === 'close') {
        const on = action === 'open'
        const result = await pocketRequest('lan.setEnabled', { on })
        if (result?.lanEnabled !== on) throw Error()
        if (!on) {
          setAction('open')
          setAvailable(false)
          setPin('')
          setDraft(null)
          setStatus('Pocket 局域网访问已关闭。可在本机控制台重新开启。')
          onClosed()
          return
        }
      } else {
        const result = await post('/panel/pocket-enable')
        if (!result.ok || result.restart) {
          setFeedback(result.message || '操作未完成，请检查 DSH 插件管理。')
          if (result.restart) setAction(null)
          return
        }
      }
      onUpdated()
    } catch {
      setFeedback('未收到 DSH 的确认，请重新检测。')
    } finally {
      setBusy(false)
    }
  }

  async function reveal() {
    setFeedback('')
    if (pin) {
      setPin('')
      return
    }
    setBusy(true)
    try {
      const { lanToken, lanEnabled, lanAuthEnabled } = await pocketRequest('pocket.status')
      if (!lanEnabled || !lanAuthEnabled || !lanToken) throw Error()
      setPin(lanToken)
    } catch {
      setFeedback('读取失败，请重新检测或前往「手机访问」。')
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (!pinPattern.test(draft)) return
    setBusy(true)
    try {
      const result = await pocketRequest('pin.setCustom', { which: 'lan', value: draft })
      if (result?.which !== 'lan' || result.pin !== draft) throw Error()
      setDraft(null)
      setFeedback('Pocket 已保存新的局域网密码。')
    } catch {
      setFeedback('未收到 Pocket 的保存确认，请到「手机访问」核对。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Row
      label={available ? 'Pocket 局域网密码' : 'DSH Pocket'}
      hint={available || !action ? settingsHint : undefined}
    >
      <div className="ab-flex">
        {status && <span>{status}</span>}
        {action && (
          <Btn small disabled={busy} onClick={applyAction}>
            {busy
              ? '正在处理…'
              : {
                  install: '安装并启用 Pocket',
                  enable: '启用 Pocket',
                  open: '开启局域网访问',
                  close: '关闭局域网访问',
                }[action]}
          </Btn>
        )}
        {available &&
          (draft === null ? (
            <>
              <output aria-label="当前局域网密码">{pin || '••••••••'}</output>
              <Btn small kind="ghost" disabled={busy} onClick={reveal}>
                {pin ? '隐藏' : '显示密码'}
              </Btn>
              <Btn
                small
                kind="ghost"
                disabled={busy}
                onClick={() => {
                  setPin('')
                  setFeedback('')
                  setDraft('')
                }}
              >
                修改密码
              </Btn>
            </>
          ) : (
            <>
              <PasswordInput
                aria-label="新的局域网密码"
                placeholder="8–64 位英文字母或数字"
                maxLength={64}
                value={draft}
                disabled={busy}
                onValue={(value) => setDraft(value ?? '')}
              />
              <Btn small disabled={busy || !pinPattern.test(draft)} onClick={save}>
                保存到 Pocket
              </Btn>
              <Btn
                small
                kind="ghost"
                disabled={busy}
                onClick={() => {
                  setDraft(null)
                  setFeedback('')
                }}
              >
                取消
              </Btn>
            </>
          ))}
        {feedback && <span role="status">{feedback}</span>}
      </div>
    </Row>
  )
}
