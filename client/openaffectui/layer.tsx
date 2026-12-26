import * as React from 'react'

function TopLayer({ children }: { children: React.ReactNode }) {
  const host = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    const node = host.current
    if (!node?.isConnected || !node.showPopover) return
    node.setAttribute('popover', 'manual')
    node.showPopover()
    return () => {
      if (node.isConnected && node.matches(':popover-open')) node.hidePopover()
      node.removeAttribute('popover')
    }
  }, [])
  return <div className="ab-affect-layer" ref={host}>{children}</div>
}

export function createPortal(children: React.ReactNode, _container: Element, key?: React.Key) {
  return <TopLayer key={key}>{children}</TopLayer>
}
