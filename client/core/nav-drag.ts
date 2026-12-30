import { moveScopeHint, rowParent, dragPlacement, edgeVelocity, hitEdge, GLOBAL_LINK, globalOrderKey, groupOrder, navigationMove } from './group-order.ts'
import { rootSingleton } from '../../src/core/config/canvas/placement.ts'
import { playMotion } from './ui/interaction.ts'
import { signalUnsaved } from './use-groups.ts'
import { watchTouchDrag } from './touch-drag.ts'
import { useEffect, useMemo, useRef, useState } from './ui/react.ts'
import {
  moveEntry,
  NAV_ORDER_EVENT,
  ordered,
  readOrder,
  resetOrder,
  writeOrder,
} from './nav-order.ts'

export function useNavOrdering(root, defaults, canvas?, expand?: (id: string) => void) {
  const [order, setOrder] = useState(readOrder)
  const tree = canvas?.tree
  const index = useMemo(() => tree && groupOrder(tree, order.items[globalOrderKey(tree.rootId)] || []), [tree, order])
  const latest = useRef(null)
  latest.current = { canvas, index, expand }
  const blocked = (id: string) => {
    const { canvas, index } = latest.current
    if (!index || (canvas.busy && !canvas.moving)) return true
    if (!index.dirtySubtree(id, canvas.dirty)) return false
    signalUnsaved(id)
    announce('请先保存或撤销未保存的更改')
    return true
  }
  const place = (id, target, edge, start) => {
    if (blocked(id)) return
    const { canvas, index } = latest.current
    if (start.revision !== index.revision && [id, target].some(key => {
      const before = start.nodes.get(key), after = index.nodes.get(key)
      return !before || !after || rowParent(before) !== rowParent(after)
    })) return announce('目录已更新，请重新移动')
    const move = navigationMove(index, index.move(id, target, edge))
    if (!move) return
    const key = globalOrderKey(index.rootId)
    const current = readOrder()
    const rollback = () => {
      if (!move.preceding) return
      const state = readOrder()
      if (JSON.stringify(state.items[key] || []) !== JSON.stringify(move.preceding)) return
      commit({ ...state, items: { ...state.items, [key]: current.items[key] || [] } })
    }
    if (move.change && !canvas.move(move.change, rollback)) return
    if (move.preceding) commit({ ...current, items: { ...current.items, [key]: move.preceding } })
    announce(move.change ? '已移动到' + index.nodes.get(move.change.groupId).label : '已调整全局设置的位置')
  }
  const [drag, setDrag] = useState(null)
  const [announcement, announce] = useState('')
  const pending = useRef(null),
    gesture = useRef(null),
    blockClick = useRef(false)
  const unwatch = useRef(null)
  const releaseTouch = () => {
    unwatch.current?.()
    unwatch.current = null
  }
  const cancelTimer = () => {
    clearTimeout(pending.current?.timer)
    pending.current = null
  }
  const commit = (next) => {
    setOrder(next)
    writeOrder(next)
  }
  const reset = (scope?: string) => {
    commit(resetOrder(order, scope))
    announce('已恢复默认顺序')
  }
  useEffect(() => {
    const syncOrder = () => setOrder(readOrder())
    window.addEventListener(NAV_ORDER_EVENT, syncOrder)
    return () => window.removeEventListener(NAV_ORDER_EVENT, syncOrder)
  }, [])

  useEffect(() => {
    let frame = 0
    const returning = new Set<HTMLElement>()
    const springBack = (g) => {
      const nav = root.current
      if (!nav?.contains(g.source) || !nav.contains(g.ghost)) return g.ghost.remove()
      const rect = g.source.getBoundingClientRect()
      const bounds = nav.getBoundingClientRect()
      const scroll = g.area.getBoundingClientRect()
      const left = (rect.left - bounds.left) * nav.offsetWidth / bounds.width
      const top = (Math.max(scroll.top, Math.min(scroll.bottom - rect.height, rect.top)) - bounds.top) *
        nav.offsetHeight / bounds.height
      const animation = playMotion(g.ghost, [
        { translate: g.ghost.style.translate, opacity: .86 },
        { translate: left + 'px ' + top + 'px', opacity: .68, offset: .78 },
        { translate: left + 'px ' + top + 'px', opacity: 0 },
      ], { duration: 270, easing: 'cubic-bezier(.22,.78,.25,1)' })
      if (!animation) return g.ghost.remove()
      returning.add(g.ghost)
      const clear = () => { g.ghost.remove(); returning.delete(g.ghost) }
      void animation.finished.then(clear, clear)
    }
    const speed = (g) => {
      const box = g.area.getBoundingClientRect()
      if (g.x < box.left || g.x > box.right) return 0
      const velocity = edgeVelocity(g.y, box.top, box.bottom)
      if (velocity < 0 && g.area.scrollTop <= 0) return 0
      if (velocity > 0 && g.area.scrollTop + g.area.clientHeight >= g.area.scrollHeight - 1) return 0
      return velocity
    }
    const update = (g) => {
      const nav = root.current
      if (!nav || !nav.contains(g.ghost) || !g.area.isConnected) {
        end({ type: 'cancel' })
        return
      }
      const bounds = nav.getBoundingClientRect()
      const x = (g.x - bounds.left) / (bounds.width / nav.offsetWidth) - g.offsetX
      const y = (g.y - bounds.top) / (bounds.height / nav.offsetHeight)
      const left = Math.max(4, Math.min(nav.clientWidth - g.width - 4, x))
      const top = Math.max(4, Math.min(nav.clientHeight - g.height - 4, y - g.offsetY))
      g.ghost.style.translate = left + 'px ' + top + 'px'
      const hit = document.elementFromPoint(g.x, g.y)
      if (g.scope === 'canvas') {
        const closest = (node: Element) => node?.closest<HTMLElement>('[data-canvas-id]')
        let row = closest(hit)
        if (!row && g.area.contains(hit))
          row = closest(document.elementFromPoint(g.x, g.y - 3)) || closest(document.elementFromPoint(g.x, g.y + 3))
        const id = row && nav.contains(row) && g.index.nodes.has(row.dataset.canvasId) ? row.dataset.canvasId : undefined
        const rect = row?.getBoundingClientRect()
        const ratio = id ? (g.y - rect.top) / rect.height : 0
        const center = id && ratio >= .25 && ratio <= .75 && hitEdge(g.index, id, ratio) === 'inside'
          && g.x > rect.left + 12 && g.x < rect.right - 12 && !speed(g)
          && (g.index.move(g.id, id, 'inside') || (g.rootOnly && id !== g.index.rootId && id !== GLOBAL_LINK))
        if (!center || g.hover?.id !== id || (!g.hover.armed && Math.hypot(g.x - g.hover.x, g.y - g.hover.y) > 7)) {
          clearTimeout(g.expandTimer)
          g.hover = null
          if (center) {
            g.hover = { id, x: g.x, y: g.y, armed: false }
            g.expandTimer = setTimeout(() => {
              if (gesture.current !== g || g.hover?.id !== id) return
              g.hover.armed = true
              update(g)
              if (g.edge === 'inside' && gesture.current === g) {
                if (g.rootOnly) {
                  announce('此插件只能在根分组内排序')
                  return
                }
                announce('松开放入「' + g.index.nodes.get(id).label + '」')
                if (row.querySelector('.v2-folder-toggle[aria-expanded="false"]')) latest.current.expand?.(id)
              }
            }, 540)
          }
        }
        const { target, edge } = dragPlacement(g.index, g.id, id, ratio, !!g.hover?.armed) || {}
        if (target === g.over && edge === g.edge) return
        if (g.edge === 'inside') announce('')
        g.over = target
        g.edge = edge
        const move = target && g.index.move(g.id, target, edge)
        setDrag({ scope: g.scope, id: g.id, over: target, valid: !!move, edge, hint: moveScopeHint(g.index, move) })
        return
      }
      const row = hit?.closest(
        g.scope === 'groups' ? '[data-order-scope="groups"]' : '[data-order-key]',
      ) as HTMLElement
      const over =
        nav.contains(row) && row.dataset.orderScope === g.scope ? row.dataset.orderId : null
      if (over === g.over) return
      g.over = over
      const after = g.ids.indexOf(over) > g.ids.indexOf(g.id)
      setDrag({ scope: g.scope, id: g.id, over, valid: !!over, edge: after ? 'after' : 'before' })
    }
    const paint = (now: number) => {
      frame = 0
      const g = gesture.current
      if (!g) return
      const velocity = g.area.isConnected ? speed(g) : 0
      const dt = Math.min(32, now - (g.lastScroll ?? now - 16))
      g.lastScroll = now
      const prev = g.area.scrollTop
      if (velocity) g.area.scrollTop += Math.sign(velocity) * Math.max(1, Math.abs(velocity) * dt / 1000)
      update(g)
      if (gesture.current && prev !== g.area.scrollTop) frame = requestAnimationFrame(paint)
    }
    const move = (e) => {
      const wait = pending.current
      if (wait?.pointer === e.pointerId && Math.hypot(e.clientX - wait.x, e.clientY - wait.y) > 4) {
        if (wait.triggerOnMove) wait.startFn()
        else {
          cancelTimer()
          releaseTouch()
        }
      }
      const g = gesture.current
      if (!g || g.pointer !== e.pointerId) return
      e.preventDefault()
      g.x = e.clientX
      g.y = e.clientY
      if (!frame) frame = requestAnimationFrame(paint)
    }
    const end = (e) => {
      if (e.type === 'keydown' && e.key !== 'Escape') return
      if (e.pointerId != null && (gesture.current || pending.current)?.pointer !== e.pointerId)
        return
      cancelTimer()
      releaseTouch()
      const g = gesture.current
      if (!g) return
      if (e.type === 'pointerup') {
        g.x = e.clientX
        g.y = e.clientY
        update(g)
        if (!gesture.current) return
      }
      gesture.current = null
      cancelAnimationFrame(frame)
      frame = 0
      clearTimeout(g.expandTimer)
      setDrag(null)
      if (e.type !== 'pointerup' || !g.over || g.over === g.id ||
          (g.scope === 'canvas' && !g.index.move(g.id, g.over, g.edge))) {
        springBack(g)
        announce(g.rootOnly && g.edge === 'inside' ? '此插件只能在根分组内排序' : '已取消移动')
        return
      }
      g.ghost.remove()
      if (g.scope === 'canvas') {
        place(g.id, g.over, g.edge, g.index)
        return
      }
      commit(moveEntry(g.base, g.scope, g.id, g.scope, g.over, g.ids))
      announce('已移到第 ' + (g.ids.indexOf(g.over) + 1) + ' 位')
    }
    document.addEventListener('pointermove', move, { passive: false })
    document.addEventListener('pointerup', end, true)
    document.addEventListener('pointercancel', end, true)
    document.addEventListener('keydown', end)
    window.addEventListener('blur', end)
    return () => {
      cancelTimer()
      releaseTouch()
      cancelAnimationFrame(frame)
      clearTimeout(gesture.current?.expandTimer)
      gesture.current?.ghost.remove()
      for (const node of returning) node.remove()
      returning.clear()
      gesture.current = null
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', end, true)
      document.removeEventListener('pointercancel', end, true)
      document.removeEventListener('keydown', end)
      window.removeEventListener('blur', end)
    }
  }, [])

  const bindings = (scope, id) => ({
    'data-order-key': JSON.stringify([scope, id]),
    'data-canvas-id': scope === 'canvas' ? id : undefined,
    'data-order-id': id,
    'data-order-scope': scope,
    onPointerDown: (e) => {
      if (e.button !== 0 || !e.isPrimary || gesture.current || e.currentTarget.closest('[inert]')) return
      blockClick.current = false
      if (e.target.closest('[data-nosort]')) return
      e.stopPropagation()
      cancelTimer()
      releaseTouch()
      const el = e.currentTarget,
        x = e.clientX,
        y = e.clientY,
        pointer = e.pointerId,
        touch = e.pointerType === 'touch'
      if (touch) unwatch.current = watchTouchDrag(el, () => gesture.current?.pointer === pointer)
      const start = () => {
        cancelTimer()
        const nav = root.current
        if (!nav?.contains(el) || el.closest('[inert]')) return
        if (scope === 'canvas' && blocked(id)) {
          blockClick.current = true
          return
        }
        const button = el.querySelector('.v2-folder-link') || el.querySelector('button'),
          rect = button.getBoundingClientRect(),
          box = nav.getBoundingClientRect()
        const scaleX = box.width / nav.offsetWidth,
          scaleY = box.height / nav.offsetHeight
        const ghost = document.createElement('div')
        ghost.className = 'v2-drag-ghost'
        ghost.textContent = button.querySelector('.v2-label')?.textContent || button.textContent
        ghost.setAttribute('aria-hidden', 'true')
        Object.assign(ghost.style, {
          width: rect.width / scaleX + 'px',
          height: rect.height / scaleY + 'px',
          translate: (rect.left - box.left) / scaleX + 'px ' + (rect.top - box.top) / scaleY + 'px',
        })
        nav.append(ghost)
        playMotion(ghost, [{ transform: 'scale(.96)' }, { transform: 'scale(1.035)' }, { transform: 'scale(1)' }],
          { duration: 190, easing: 'ease-out' })
        blockClick.current = true
        if (touch) navigator.vibrate?.(10)
        gesture.current = {
          scope,
          id,
          x,
          y,
          pointer,
          ghost,
          source: button,
          rootOnly: scope === 'canvas' && (id === GLOBAL_LINK || rootSingleton(latest.current.index?.nodes.get(id)?.moduleId)),
          area: nav.querySelector('.v2-nav-scroll'),
          offsetX: (x - rect.left) / scaleX,
          offsetY: (y - rect.top) / scaleY,
          width: ghost.offsetWidth,
          height: ghost.offsetHeight,
          over: id,
          index: latest.current.index,
          ids: scope === 'canvas' ? [] : ordered(order, scope, defaults[scope]),
          base: order,
        }
        setDrag({ scope, id, over: id, valid: true })
      }
      if (e.target.closest('.v2-grip')) {
        e.preventDefault()
        start()
      } else if (!touch && scope === 'canvas') {
        pending.current = { x, y, pointer, triggerOnMove: true, startFn: start }
      } else pending.current = { x, y, pointer, timer: setTimeout(start, touch ? 400 : 250) }
    },
    onClickCapture: (e) => {
      if (blockClick.current) {
        blockClick.current = false
        e.preventDefault()
        e.stopPropagation()
      }
    },
    onKeyDown: (e) => {
      if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      if (scope === 'canvas') {
        const ids = [...root.current.querySelectorAll('[data-canvas-id]')]
          .filter(row => row.dataset.canvasList === e.currentTarget.dataset.canvasList)
          .map(row => row.dataset.canvasId)
        const up = e.key === 'ArrowUp'
        const target = ids[ids.indexOf(id) + (up ? -1 : 1)]
        if (target) place(id, target, up ? 'before' : 'after', index)
        return
      }
      const ids = ordered(order, scope, defaults[scope]),
        i = ids.indexOf(id) + (e.key === 'ArrowUp' ? -1 : 1)
      if (ids[i]) {
        commit(moveEntry(order, scope, id, scope, ids[i], ids))
        announce('已移到第 ' + (i + 1) + ' 位')
      }
    },
    'data-lifted': (drag?.scope === scope && drag.id === id) || undefined,
    'data-insert':
      drag?.scope === scope && drag.over === id && drag.valid && drag.id !== id ? drag.edge : undefined,
  })
  return { index, order, drag, bindings, reset, announcement }
}
