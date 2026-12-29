import React, { useEffect, useState } from '../core/ui/react.ts'
import { panelGet } from '../core/api/api.ts'
import { Dialog } from '../affectui/Dialog.tsx'
import { Meter } from '../openaffectui/ui/Meter.tsx'
import { Btn } from '../core/ui/ui.ts'
import { preparationStatus, type Preparation } from './onebot-preparation.ts'

export function OneBotPreparation({ task, close, setSt, toast }: {
  task: Preparation; close: () => void; setSt: (update: any) => void; toast: (message: string, kind: string) => void
}) {
  const [status, setStatus] = useState({ kind: 'pending', text: '正在保存配置并切换到内置 OneBot…' })
  useEffect(() => {
    if (!task.saved || status.kind === 'error') return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const registry = new Set<AbortController>()
    let failures = 0
    const started = Date.now()
    async function poll() {
      if (stopped || document.hidden) return
      const opts = { timeout: 5000, registry }
      const [pulse, runtime] = await Promise.all([
        panelGet('/panel/pulse', opts),
        panelGet('/panel/qq-notrainmeow/status', opts),
      ])
      if (stopped) return
      if (!Array.isArray(pulse?.connections)) {
        if (++failures >= 3) {
          setStatus({ kind: 'error', text: '暂时无法读取连接状态。后台仍会继续，请稍后查看适配器状态。' })
          return
        }
      } else {
        failures = 0
        const next = preparationStatus(task.targets, pulse.connections, runtime?.status)
        if (next.kind !== 'pending') {
          setSt(prev => prev && { ...prev, connections: pulse.connections })
          if (next.kind === 'ready') {
            close()
            toast(next.text, 'ok')
          } else setStatus(next)
          return
        }
        setStatus(next)
      }
      timer = setTimeout(poll, Date.now() - started > 60000 ? 5000 : 1500)
    }
    const resume = () => {
      if (document.hidden || registry.size) return
      clearTimeout(timer)
      void poll()
    }
    void poll()
    document.addEventListener('visibilitychange', resume)
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', resume)
      clearTimeout(timer)
      registry.forEach(controller => controller.abort())
    }
  }, [task, status.kind])
  const failed = status.kind === 'error'
  return <Dialog open title={failed ? '请检查内置 OneBot 状态' : '正在准备内置 OneBot'}
    width={460} closeLabel="关闭" onOpenChange={open => { if (!open) close() }}
    footer={<Btn onClick={close}>{failed ? '知道了' : '在后台继续'}</Btn>}>
    <div role={failed ? 'alert' : 'status'}>{status.text}</div>
    {!failed && <>
      <Meter className="ab-update-track" role="progressbar" label="内置 OneBot 初始化进度" />
      <small className="ab-muted">黄灯表示正在连接，首次准备环境可能需要几分钟。请保持本机 QQ 在线，关闭此窗口不会中断准备。</small>
    </>}
  </Dialog>
}
