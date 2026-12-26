import React, { useRef } from './react.ts'

export function AutoHeight({ children }) {
  const outer = useRef(null)
  const inner = useRef(null)
  React.useLayoutEffect(() => {
    const frame = outer.current
    const content = inner.current
    if (!content?.getBoundingClientRect || typeof ResizeObserver === 'undefined') return
    let last = content.offsetHeight
    let animation: Animation | undefined
    const observer = new ResizeObserver(() => {
      const next = content.offsetHeight
      if (Math.abs(next - last) < .5) return
      const from = animation ? frame.offsetHeight : last
      last = next
      animation?.cancel()
      if (!from || !next || !frame.animate) return
      const current = frame.animate(
        [{ height: from + 'px', overflow: 'clip' }, { height: next + 'px', overflow: 'clip' }],
        { duration: 340, easing: 'cubic-bezier(.22,.75,.22,1)' },
      )
      animation = current
      current.onfinish = () => { if (animation === current) animation = undefined }
    })
    observer.observe(content)
    return () => { observer.disconnect(); animation?.cancel() }
  }, [])
  return <div ref={outer} style={{ minWidth: 0, minHeight: 0 }}>
    <div ref={inner} style={{ display: 'flow-root' }}>{children}</div>
  </div>
}
