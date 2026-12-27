import { BrandMark } from './ui/brand-mark.ts'
import { attachSidebarResize } from './nav-resize.ts'
import React, { useRef } from './ui/react.ts'
import { DialogSurface } from '../openaffectui/ui/Modal.tsx'
import { Button } from '../openaffectui/ui/Button.tsx'
import { navIcon } from './ui/icons.ts'

function SidebarResize({ mobile }: { mobile: boolean }) {
  const ref = useRef(null as HTMLDivElement | null)
  React.useLayoutEffect(() => attachSidebarResize(ref.current!, mobile), [mobile])
  return (
    <div
      ref={ref}
      className="v2-nav-resize"
      role="separator"
      aria-label="调整侧边栏宽度"
      aria-orientation="vertical"
      tabIndex={0}
      data-hint="拖动调整宽度，双击恢复默认。也可使用左右方向键"
      aria-description="拖动调整宽度，双击恢复默认。也可使用左右方向键"
    />
  )
}

export function NavDrawer({ brand, narrow, tour, drawer, setDrawer, menu, contents }) {
  const launcher = useRef(null)
  return narrow ? (
    <React.Fragment>
      <div className="v2-mobilebar">
        <Button variant="plain"
          type="button"
          buttonRef={launcher}
          className="v2-launch"
          aria-label="打开导航"
          onClick={() => {
            if (tour) drawer.current.show()
            else drawer.current.showModal()
            setDrawer(true)
          }}
        >
          {navIcon('M4 7h16M4 12h16M4 17h10')}
        </Button>
        <span className="v2-mobilebar-brand" aria-hidden>
          <BrandMark brand={brand} size={26} />
        </span>
        <b>{brand.name}</b>
      </div>
      <DialogSurface
        elementRef={drawer}
        className="v2-drawer"
        data-tour-preview={tour || undefined}
        aria-label="功能菜单"
        onKeyDown={(e) => {
          if (tour || e.key !== 'Tab') return
          const focusable = Array.from(
            e.currentTarget.querySelectorAll(
              'button:not(:disabled),input,a[href],[tabindex="0"]',
            ),
          ).filter(
            (el: HTMLElement) => el.getClientRects().length && !el.closest('[inert]'),
          ) as HTMLElement[]
          const first = focusable[0],
            last = focusable[focusable.length - 1]
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault()
            last?.focus()
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault()
            first?.focus()
          }
        }}
        onClose={() => {
          menu.close()
          setDrawer(false)
          launcher.current?.focus()
        }}
      >
        {contents}
        {menu.content}
        <SidebarResize mobile />
      </DialogSurface>
    </React.Fragment>
  ) : (
    <>
      {contents}
      {menu.content}
      <SidebarResize mobile={false} />
    </>
  )
}
