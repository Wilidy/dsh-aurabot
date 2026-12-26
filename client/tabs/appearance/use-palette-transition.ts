import React from '../../core/ui/react.ts'
import { revealPage } from '../../core/ui/panel-motion.ts'

export function usePaletteTransition(appearance, changeAppearance) {
  const picker = React.useRef(null)
  const pending = React.useRef(null)
  const current = React.useRef(null)
  const fallback = React.useRef(null)

  React.useLayoutEffect(() => {
    pending.current?.()
    pending.current = null
  }, [appearance])
  React.useLayoutEffect(() => () => {
    current.current?.cancel()
    fallback.current?.()
  }, [])

  function apply(patch) {
    if (!patch) {
      if (current.current && !current.current.started) current.current.cancel()
      return
    }
    const root = picker.current?.closest('.ab-root')
    const doc = root?.ownerDocument
    const next = { ...appearance, ...patch }
    const previous = current.current
    previous?.cancel()
    fallback.current?.()
    if (!root || (!patch.scheme && !patch.accent && !patch.mode)) return changeAppearance(next)
    if (!doc.startViewTransition || !doc.defaultView?.CSS?.supports('mask-image', 'linear-gradient(black,transparent)')) {
      changeAppearance(next)
      const content = root.querySelector('#aurabot-content')
      if (content) fallback.current = revealPage(content, false)
      return
    }
    const host = doc.documentElement
    const clear = () => {
      if (current.current !== job) return
      current.current = null
      root.style.removeProperty('view-transition-name')
      delete host.dataset.abPalette
      pending.current?.()
      pending.current = null
    }
    const job = {
      started: false,
      cancel() {
        clear()
        transition.skipTransition()
      },
    }
    current.current = job
    host.dataset.abPalette = ''
    root.style.viewTransitionName = 'ab-palette'
    const transition = doc.startViewTransition(() => {
      if (current.current !== job) return
      job.started = true
      root.style.removeProperty('view-transition-name')
      return new Promise<void>(resolve => {
        pending.current = resolve
        changeAppearance(next)
      })
    })
    void transition.ready.catch(() => {})
    void transition.finished.then(clear, clear)
  }
  return { picker, apply }
}
