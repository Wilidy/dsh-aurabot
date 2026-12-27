import React, { useEffect, useRef, useState } from '../core/ui/react.ts'
import { get } from '../core/api/api.ts'
import { cx } from '../core/ui/ui.ts'
import { AccountIdentity, STATUS_DOT, STATUS_TEXT } from '../core/ui/bot-account.ts'
import { memoryUsage, type Machine } from './environment.ts'

export function RuntimeStatus({ rows }) {
  const panel = useRef(null)
  const about = useRef(null as HTMLButtonElement | null)
  const pop = useRef(null)
  const pending = useRef(null)
  const [open, setOpen] = useState(false)
  const [machine, setMachine] = useState(null as Machine | null)

  useEffect(() => {
    const button = panel.current?.closest?.('.v2-nav')?.querySelector('[data-tab="about"]')
    if (!button) return
    about.current = button
    const preview = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') setOpen(true)
    }
    const close = () => setOpen(false)
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    button.addEventListener('pointerenter', preview)
    button.addEventListener('pointerleave', close)
    button.addEventListener('click', close)
    document.addEventListener('keydown', escape)
    return () => {
      about.current = null
      button.removeEventListener('pointerenter', preview)
      button.removeEventListener('pointerleave', close)
      button.removeEventListener('click', close)
      document.removeEventListener('keydown', escape)
    }
  }, [])

  function readMachine(): Promise<Machine | null> {
    if (!pending.current) {
      pending.current = get('/panel/machine')
        .then((result) => (result.ok && result.machine?.runtime ? result.machine : null))
        .finally(() => {
          pending.current = null
        })
    }
    return pending.current
  }

  useEffect(() => {
    if (!open) {
      setMachine(null)
      return
    }
    let active = true
    let lastSnap = ''
    const read = async () => {
      if (document.hidden) return
      try {
        const result = await readMachine()
        if (active && result) {
          const snap = JSON.stringify(result)
          if (snap !== lastSnap) {
            lastSnap = snap
            setMachine(result)
          }
        }
      } catch {}
    }
    const dismissOutside = (event) => {
      if (!panel.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismissOutside)
    read()
    const timer = setInterval(read, 2000)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('pointerdown', dismissOutside)
    }
  }, [open])
  React.useLayoutEffect(() => {
    if (!open || !pop.current) return
    const bubble = pop.current
    bubble.showPopover()
    const position = () => {
      const anchor = about.current?.getBoundingClientRect()
      if (!anchor) return
      const box = bubble.getBoundingClientRect()
      bubble.style.left = Math.max(6, Math.min(anchor.right, innerWidth - box.width - 6)) + 'px'
      bubble.style.top =
        Math.max(6, Math.min(anchor.bottom - box.height, innerHeight - box.height - 6)) + 'px'
    }
    const observer = new ResizeObserver(position)
    observer.observe(bubble)
    window.addEventListener('resize', position)
    position()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
      bubble.hidePopover()
    }
  }, [open])
  return (
    <aside ref={panel} style={{ display: 'contents' }}>
      {open && (
        <section className="ab-runtime-pop" ref={pop} popover="manual" aria-label="运行状态">
          <strong>机器人</strong>
          {rows.length ? (
            rows.map((row) => {
              const status = row.status
              return (
                <div
                  className="ab-runtime-bot"
                  key={JSON.stringify([row.platform, row.instanceId, row.id])}
                >
                  <AccountIdentity row={row} rows={rows} />
                  <span className="ab-account-status" title={row.reason || undefined}>
                    <i className={cx('ab-dot', STATUS_DOT[status])} />
                    {STATUS_TEXT[status] || status}
                  </span>
                </div>
              )
            })
          ) : (
            <small>暂无已接入的机器人</small>
          )}
          <strong>运行机器</strong>
          {machine ? (
            <dl>
              <dt>CPU</dt>
              <dd>{machine.cpu == null ? '采样中…' : machine.cpu + '%'}</dd>
              <dt>内存</dt>
              <dd>{memoryUsage(machine)}</dd>
              <dt>宿主已运行</dt>
              <dd>{Math.floor(machine.uptime / 60) + ' 分钟'}</dd>
            </dl>
          ) : (
            <small>正在获取状态…</small>
          )}
          <small className="ab-runtime-hint">点击关于查看并复制运行信息</small>
        </section>
      )}
    </aside>
  )
}
