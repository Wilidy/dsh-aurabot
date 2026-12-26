import React, { useEffect, useRef, useState } from '../core/ui/react.ts'
import { AreaControl } from '../openaffectui/ui/FieldControl.tsx'
import { DialogSurface } from '../openaffectui/ui/Modal.tsx'
import { Button } from '../openaffectui/ui/Button.tsx'
import { get } from '../core/api/api.ts'
import { cx } from '../core/ui/ui.ts'
import { AccountIdentity, STATUS_DOT, STATUS_TEXT } from '../core/ui/bot-account.ts'
import { issueEnvironment, memoryUsage, type Machine } from './environment.ts'

export function RuntimeStatus({ rows, toast }) {
  const panel = useRef(null)
  const about = useRef(null as HTMLButtonElement | null)
  const pop = useRef(null)
  const dialog = useRef(null)
  const pending = useRef(null)
  const copying = useRef(false)
  const [open, setOpen] = useState(false as false | 'header' | 'about')
  const [machine, setMachine] = useState(null as Machine | null)
  const [manual, setManual] = useState('')

  useEffect(() => {
    const button = panel.current?.closest?.('.v2-nav')?.querySelector('[data-tab="about"]')
    if (!button) return
    about.current = button
    const preview = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') setOpen('about')
    }
    const close = () => setOpen((current) => current === 'about' ? false : current)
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

  async function copyEnvironment() {
    if (copying.current) return
    copying.current = true
    try {
      const text =
        open && machine
          ? issueEnvironment(machine)
          : readMachine().then((snapshot) => (snapshot ? issueEnvironment(snapshot) : null))
      try {
        if (typeof text === 'string') {
          await navigator.clipboard.writeText(text)
        } else if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
          const blob = text.then((value) => {
            if (!value) throw new Error('无法获取运行环境')
            return new Blob([value], { type: 'text/plain' })
          })
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
        } else {
          const value = await text
          if (!value) return toast('无法获取运行环境，请稍后重试', 'err')
          await navigator.clipboard.writeText(value)
        }
        toast('已复制运行环境，可粘贴到 Issue', 'ok')
      } catch {
        const value = await text
        if (!value) return toast('无法获取运行环境，请稍后重试', 'err')
        setOpen(false)
        setManual(value)
      }
    } finally {
      copying.current = false
    }
  }

  useEffect(() => {
    if (!manual) return
    dialog.current.showModal()
    dialog.current.querySelector('textarea').select()
  }, [manual])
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
      const anchor = (open === 'about' ? about.current : panel.current).getBoundingClientRect()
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
  const online = rows.filter((row) => row.stage === 'connected').length
  return (
    <aside
      className="ab-runtime"
      ref={panel}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') setOpen('header')
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') setOpen(false)
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false)
      }}
    >
      <Button variant="plain"
        type="button"
        title="点击复制运行环境，用于反馈问题"
        aria-label={online + ' 个机器人在线，点击复制运行环境'}
        aria-expanded={open === 'header'}
        onClick={(event) => {
          void copyEnvironment()
          setOpen((previous) =>
            event.detail && (event.nativeEvent as PointerEvent).pointerType === 'mouse'
              ? 'header'
              : previous ? false : 'header',
          )
        }}
      >
        {rows
          .filter((row) => row.stage === 'connected')
          .slice(0, 3)
          .map((row) => (
            <span className="v2-avatar" key={row.instanceId + '-' + row.id} aria-hidden>
              {row.avatar ? (
                <img src={row.avatar} alt="" />
              ) : (
                Array.from(String(row.nickname || row.id || '机'))[0]
              )}
            </span>
          ))}
        <i className={cx('ab-dot', online && 'ok')} />
        <b>{online}</b>
        <span>在线</span>
      </Button>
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
          <small className="ab-runtime-hint">点击状态按钮复制运行环境</small>
        </section>
      )}
      {manual && (
        <DialogSurface
          elementRef={dialog}
          className="ab-dialog"
          aria-label="复制运行环境"
          onClose={() => setManual('')}
        >
          <h3>复制运行环境</h3>
          <p>浏览器无法自动写入剪贴板，请手动复制下方内容。</p>
          <AreaControl
            className="ab-textarea"
            aria-label="运行环境"
            readOnly
            rows={12}
            value={manual}
          />
          <div className="ab-dialog-actions">
            <Button variant="plain" type="button" className="ab-btn" onClick={() => dialog.current.close()}>
              关闭
            </Button>
          </div>
        </DialogSurface>
      )}
    </aside>
  )
}
