import React, { useRef, useState } from '../core/ui/react.ts'
import { DialogSurface } from '../openaffectui/ui/Modal.tsx'
import { Btn, StepProgress } from '../core/ui/ui.ts'
import { playMotion } from '../core/ui/interaction.ts'
import styles from './layout-tour.css'

const steps = [
  {
    id: 'navigation',
    title: '使用侧边栏',
    desktop: '点击左上角图标返回概览。按 Ctrl K 查找页面或插件，拖动侧边栏边缘可调整宽度。',
    mobile: '点左上角的菜单按钮打开导航。点页面名称进入，点分组箭头展开或收起。',
  },
  {
    id: 'entries',
    title: '在首页试聊',
    desktop: '导览结束后，在这里发送 inspect 就能试聊，无需绑定账号。右上角的四格按钮可以查看统计和机器人总开关。',
    mobile: '导览结束后，发送 inspect 就能试聊，无需绑定账号。点右上角的四格按钮查看运行概览。',
  },
  {
    id: 'global',
    title: '插件配置',
    desktop: '展开「插件配置」，点「全局设置」或分组名称进入详情。点箭头只展开或收起。添加插件时选中适配器，就能开始接入。',
    mobile: '展开「插件配置」，点组名进详情，点箭头收起。用右上角的菜单添加插件或停用分组。',
  },
  {
    id: 'footer',
    title: '面板设置',
    desktop: '左下角可以更换控制台外观，也可以从「关于」重新打开这份导览。',
    mobile: '菜单底部可以更换外观，也可以从「关于」重新打开导览。',
  },
  {
    id: 'connect',
    title: '接入机器人',
    desktop: '点击实时消息中的「添加机器人」，选择平台适配器，再按提示完成接入。也可以稍后再添加。',
    mobile: '点「添加机器人」，选择平台适配器开始接入。也可以稍后再添加。',
  },
] as const

export const tourSection = (step: number) => steps[step].id

export function useGuideReady(pending: boolean) {
  const [ready, setReady] = useState(false)
  React.useLayoutEffect(() => {
    if (!pending) return
    const check = () => {
      const dialogs = document.querySelectorAll?.('dialog[open], [aria-modal="true"]') ?? []
      setReady(!Array.from(dialogs).some(el =>
        !el.closest('.ab-root') && el.getClientRects().length > 0))
    }
    check()
    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(records => {
      if (records.some(record => !(record.target as Element).closest?.('.ab-root'))) check()
    })
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'aria-modal', 'hidden'],
    })
    return () => observer.disconnect()
  }, [pending])
  return pending && ready
}

function spotlightClip({ left, top, width, height }) {
  const right = left + width,
    bottom = top + height
  return `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0,
    ${left}px ${top}px, ${left}px ${bottom}px, ${right}px ${bottom}px, ${right}px ${top}px, ${left}px ${top}px)`
}

export function LayoutTour({ step, page, setStep, close, finish }) {
  const dialog = useRef(null)
  const card = useRef(null)
  const curtain = useRef(null)
  const changing = useRef(false)
  const [mobile, setMobile] = useState(() => matchMedia('(max-width:640px)').matches)
  const [position, setPosition] = useState(null)
  const current = steps[step]
  const interactive = current.id === 'connect'
  async function advance(next: number) {
    if (changing.current) return
    const destination = steps[next].id
    const navigate = (destination === 'connect' && page !== 'messages') ||
      (destination === 'entries' && page !== 'overview')
    if (!navigate) return setStep(next)
    changing.current = true
    const layer = curtain.current
    const cover = playMotion(layer, [{ opacity: 0 }, { opacity: 1 }],
      { duration: 145, fill: 'forwards', easing: 'ease-in-out' })
    try {
      if (cover) await cover.finished.catch(() => {})
      if (layer?.isConnected) await setStep(next)
    } finally {
      if (cover && layer.isConnected) {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        cover.cancel()
        playMotion(layer, [{ opacity: 1 }, { opacity: 0 }], { duration: 330, easing: 'ease-out' })
      }
      changing.current = false
    }
  }
  React.useLayoutEffect(() => {
    card.current.focus({ preventScroll: true })
    const media = matchMedia('(max-width:640px)')
    const change = () => setMobile(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])

  React.useLayoutEffect(() => {
    const root = dialog.current.closest('.ab-root')
    const escape = (event) => {
      if (event.key === 'Escape' && !document.querySelector('dialog:modal')) close()
    }
    root.addEventListener('keydown', escape)
    const selectors = {
      navigation: '.v2-nav .v2-brand-btn',
      entries: '.companion form',
      global: '.v2-nav .canvas-root-link > button',
      footer: '.v2-foot-actions',
      connect: '[data-tour-action="add-bot"]',
    }
    let target: HTMLElement
    const allowed = (node: Element) => card.current.contains(node) || (interactive && target?.contains(node))
    function restrict(event) {
      if (document.querySelector('dialog:modal') || allowed(event.target)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.type === 'focusin') card.current.focus({ preventScroll: true })
    }
    const guarded = ['pointerdown', 'dragstart', 'click', 'auxclick', 'contextmenu', 'focusin']
    for (const type of guarded) root.addEventListener(type, restrict, true)
    function cycleFocus(event: KeyboardEvent) {
      if (event.key !== 'Tab' || document.querySelector('dialog:modal')) return
      const controls = Array.from(
        root.querySelectorAll(
          'button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], [tabindex="0"]',
        ),
      ).filter(
        (node: HTMLElement) => allowed(node) && node.getClientRects().length,
      ) as HTMLElement[]
      if (!controls.length) return
      const index = controls.indexOf(document.activeElement as HTMLElement)
      const next = event.shiftKey
        ? index <= 0
          ? controls.length - 1
          : index - 1
        : (index + 1) % controls.length
      event.preventDefault()
      controls[next].focus()
    }
    root.addEventListener('keydown', cycleFocus, true)
    function locate() {
      const drawerClosed = mobile && !root.querySelector('.v2-drawer[open]')
      const selector =
        drawerClosed && ['navigation', 'global', 'footer'].includes(current.id) ? '.v2-launch' : selectors[current.id]
      const next = root.querySelector(selector)
      if (next === target) {
        measure()
        return
      }
      if (target) observer.unobserve(target)
      target = next
      if (target) {
        target.scrollIntoView({
          block: interactive ? 'center' : 'nearest',
          inline: 'nearest',
          behavior: 'instant',
        })
        observer.observe(target)
      }
      measure()
    }
    let rafId = 0
    let trackUntil = 0
    function trackAnimation(durationMs = 360) {
      trackUntil = Math.max(trackUntil, performance.now() + durationMs)
      if (rafId) return
      const tick = () => {
        rafId = 0
        locate()
        if (performance.now() < trackUntil) rafId = requestAnimationFrame(tick)
      }
      rafId = requestAnimationFrame(tick)
    }
    function measure() {
      const w = dialog.current.clientWidth,
        h = dialog.current.clientHeight
      const bounds = target?.getBoundingClientRect()
      if (!bounds?.width || !bounds.height) {
        return
      }
      const left = Math.max(4, Math.min(w - 8, (bounds?.left ?? 8) - 3))
      const top = Math.max(4, Math.min(h - 8, (bounds?.top ?? 8) - 3))
      const right = Math.max(left + 1, Math.min(w - 4, (bounds?.right ?? 48) + 3))
      const bottom = Math.max(
        top + 1,
        Math.min(h - 4, (bounds?.bottom ?? 48) + 3),
      )
      const cw = card.current.offsetWidth,
        ch = card.current.offsetHeight
      const beside = !mobile && w - right >= cw + 24
      const x = beside ? right + 12 : Math.max(10, Math.min(w - cw - 10, left))
      const y = beside ? top : bottom + ch + 22 <= h ? bottom + 12 : top - ch - 12
      const cardTop = Math.max(10, Math.min(h - ch - 10, y))
      setPosition(previous => previous?.box.left === left && previous.box.top === top &&
        previous.box.width === right - left && previous.box.height === bottom - top &&
        previous.card.left === x && previous.card.top === cardTop ? previous : {
          box: { left, top, width: right - left, height: bottom - top },
          card: { left: x, top: cardTop },
        })
    }
    const wrap = root.querySelector('.ab-wrap')
    const nav = root.querySelector('.v2-nav')
    const observer = new ResizeObserver(measure)
    observer.observe(card.current)
    if (nav) observer.observe(nav)
    if (wrap) observer.observe(wrap)
    const changes = new MutationObserver(() => {
      locate()
      trackAnimation(360)
    })
    if (wrap) {
      changes.observe(wrap, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['open', 'data-collapsed'],
      })
    }
    const onTransition = () => trackAnimation(320)
    const onTargetClick = (event: Event) => {
      if (target && target.contains(event.target as Node)) trackAnimation(380)
    }
    wrap?.addEventListener('transitionrun', onTransition)
    wrap?.addEventListener('transitionstart', onTransition)
    wrap?.addEventListener('transitionend', measure)
    root.addEventListener('click', onTargetClick, true)
    locate()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      for (const type of guarded) root.removeEventListener(type, restrict, true)
      root.removeEventListener('keydown', cycleFocus, true)
      root.removeEventListener('click', onTargetClick, true)
      wrap?.removeEventListener('transitionrun', onTransition)
      wrap?.removeEventListener('transitionstart', onTransition)
      wrap?.removeEventListener('transitionend', measure)
      changes.disconnect()
      root.removeEventListener('keydown', escape)
      observer.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [current, mobile, page, interactive])

  const last = step === steps.length - 1
  return (
    <DialogSurface elementRef={dialog} open className="ab-layout-tour" data-step={current.id} aria-modal={!interactive} aria-labelledby="ab-tour-title">
      <style>{styles}</style>
      <div
        className="ab-tour-mask"
        aria-hidden="true"
        style={
          position && {
            clipPath: spotlightClip(position.box),
          }
        }
      />
      {position && <div className="ab-tour-highlight" aria-hidden="true" style={position.box} />}
      <div className="ab-tour-curtain" ref={curtain} aria-hidden="true" />
      <section ref={card} tabIndex={-1} className="ab-tour-card" style={position?.card}>
        <header>
          <span>
            控制台导览 · {step + 1} / {steps.length}
          </span>
          <Btn kind="ghost" small onClick={close}>
            跳过导览
          </Btn>
        </header>
        <StepProgress label="控制台导览" step={step + 1} total={steps.length} />
        <div key={step} className="ab-step-content" aria-live="polite" aria-atomic="true">
          <h2 id="ab-tour-title">{current.title}</h2>
          <p>{mobile ? current.mobile : current.desktop}</p>
        </div>
        <footer>
          {step > 0 && <Btn onClick={() => advance(step - 1)}>上一步</Btn>}
          <Btn kind="primary" onClick={last ? finish : () => advance(step + 1)}>
            {last ? '稍后再接入' : '下一步'}
          </Btn>
        </footer>
      </section>
    </DialogSurface>
  )
}
