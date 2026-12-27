import * as React from 'react'
import { post } from '../../../../client/core/api/api.ts'
import { Btn, Row } from '../../../../client/core/ui/ui.ts'

type Sample = {
  key: string
  ok: boolean
  apiMs?: number
  firstTextMs?: number
  belowResolution?: boolean
  provider?: string
  model?: string
  message?: string
}

function latency(ms?: number) {
  if (!Number.isFinite(ms)) return '—'
  return ms.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' ms'
}

export function ModelLatency({ model, disabled, dirty = false, children }: {
  model: { provider?: string, model?: string, reasoningEffort?: string }
  disabled: boolean
  dirty?: boolean
  children?: React.ReactNode
}) {
  const [sample, setSample] = React.useState<Sample | null>(null)
  const [busy, setBusy] = React.useState(false)
  const pending = React.useRef(false)
  const choice = {
    provider: model.provider || '',
    model: model.model || '',
    reasoningEffort: model.reasoningEffort || 'low',
  }
  const key = JSON.stringify(choice)
  const result = sample?.key === key ? sample : null
  async function measure() {
    if (disabled || pending.current) return
    pending.current = true
    setBusy(true)
    setSample(null)
    try {
      const response = await post('/model/ping', choice, AbortSignal.timeout(45_000))
      setSample({ ...response, key })
    } catch {
      setSample({ key, ok: false, message: '无法完成测速，请检查控制台连接。' })
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <>
      <Row label="模型" dirty={dirty} hint="用当前选择发送一次“你好”，无需保存，可能产生少量费用。">
        <div className="ab-model-measure">
          {children}
          <Btn small disabled={disabled || busy} onClick={measure} trackBusy={false}>
            {busy ? '测速中…' : '模型测速'}
          </Btn>
        </div>
      </Row>
      <section aria-label="模型测速" aria-busy={busy} aria-live="polite" className="ab-grid">
        <table className="ab-table" aria-label="当前模型测速结果" style={{ tableLayout: 'fixed' }}>
          <thead><tr><th scope="col">API 访问延迟</th><th scope="col">模型响应延迟</th></tr></thead>
          <tbody><tr>
            <td>{result?.belowResolution ? '< ' : ''}{latency(result?.apiMs)}</td>
            <td>{latency(result?.firstTextMs)}</td>
          </tr></tbody>
        </table>
        {result && !result.ok && <p className="ab-note err" role="alert">{result.message || '测速失败，请稍后重试。'}</p>}
        {result?.ok && !choice.provider && <p className="ab-small">DSH 默认模型 · {result.provider} / {result.model}</p>}
        {result && result.apiMs === null && <p className="ab-small ab-muted">未测得 Ping。服务地址不可用、网络禁用 ICMP 或系统缺少 ping 命令时，此项留空。</p>}
        <small className="ab-muted">
          API 访问延迟为宿主到服务 IP 的 Ping 往返时间。模型响应延迟从发出“你好”算到收到首个非空正文字符。
        </small>
      </section>
    </>
  )
}
