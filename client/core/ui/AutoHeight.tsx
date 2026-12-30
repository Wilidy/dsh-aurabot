import React, { useRef } from './react.ts'

export function AutoHeight({ children }) {
  const outer = useRef(null)
  const inner = useRef(null)
  React.useLayoutEffect(() => {
    const frame = outer.current
    const content = inner.current
    if (!content?.getBoundingClientRect || typeof ResizeObserver === 'undefined') return
    const reduce = content.ownerDocument?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')
    let last: number | undefined
    let animation: Animation | undefined
    let nested: Animation | undefined
    const followLayout = () => {
      animation?.cancel()
      animation = undefined
      frame.style.height = ''
    }
    const onTransition = (event: TransitionEvent) => {
      if (['grid-template-rows', 'block-size', 'height'].includes(event.propertyName)) followLayout()
    }
    // Release the parent's measured height before the first frame of a nested fold.
    content.addEventListener('transitionrun', onTransition)
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.height
      const previous = last
      if (next === previous || (!next && !content.getClientRects().length)) return
      last = next
      if (nested?.playState === 'running') return
      if (previous !== undefined) {
        nested = content.getAnimations?.({ subtree: true }).find((effect: Animation) =>
          effect.id === 'ab-resize' || ('transitionProperty' in effect &&
            ['height', 'block-size', 'grid-template-rows'].includes(String(effect.transitionProperty))))
        if (nested) return followLayout()
      }

      // Hold the measured size between mutations. Removing the final row must
      // not clamp scrollTop before the browser has drawn the first frame.
      const from = animation ? frame.offsetHeight : previous
      animation?.cancel()
      animation = undefined
      frame.style.height = next + 'px'
      if (from === undefined || reduce?.matches || !frame.animate || document.hidden || Math.abs(from - next) < 1) return
      const current = frame.animate(
        [{ height: from + 'px', overflow: 'clip' }, { height: next + 'px', overflow: 'clip' }],
        { id: 'ab-resize', duration: 290, easing: 'cubic-bezier(.24,.68,.24,1)' },
      )
      animation = current
      current.onfinish = () => { if (animation === current) animation = undefined }
    })
    observer.observe(content)
    return () => {
      observer.disconnect()
      content.removeEventListener('transitionrun', onTransition)
      followLayout()
    }
  }, [])
  return <div ref={outer} style={{ minWidth: 0, minHeight: 0 }}>
    <div ref={inner} style={{ display: 'flow-root' }}>{children}</div>
  </div>
}
