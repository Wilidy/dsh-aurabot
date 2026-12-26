import { FlowNumber } from '../../core/ui/CountText.tsx'
import styles from './panel.css'
import React from '../../core/ui/react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { AutoHeight } from '../../core/ui/AutoHeight.tsx'
import { activeAccent, fontSizeFor, resolvedKey } from '../system/theme-state.ts'
export { initialAppearance } from '../system/theme-state.ts'

const fonts = [
  ['maple', 'Maple Mono CN'],
  ['deng', '清透等线'],
  ['sans', '思源黑体'],
]
const presets = [
  { name: '哦鲸鲸', accent: 'ocean' },
  { name: '阿巴龙', accent: 'mono' },
  { name: '哈基米', accent: 'ink' },
  { name: '小克', accent: 'coffee' },
]
function usePaletteFan() {
  const grid = React.useRef(null)
  const before = React.useRef(null)
  const [open, setOpen] = React.useState(null)
  const expand = (key, primary = '') => {
    if (open?.key === key || !grid.current) return
    const rects = new Map()
    for (const node of grid.current.children) rects.set(node.dataset.palette, node.getBoundingClientRect())
    before.current = rects
    setOpen(key ? { key, primary } : null)
  }
  React.useLayoutEffect(() => {
    if (!before.current || !grid.current) return
    const nodes = Array.from(grid.current.children) as HTMLElement[]
    for (const node of nodes) node.getAnimations?.().filter(anim => anim.id === 'palette-shift').forEach(anim => anim.cancel())
    const ends = nodes.map(node => node.getBoundingClientRect())
    nodes.forEach((node, i) => {
      const old = before.current.get(node.dataset.palette)
      const dx = old ? old.left - ends[i].left : -Math.min(60, ends[i].width / 2)
      const dy = old ? old.top - ends[i].top : 0
      if (dx || dy) node.animate?.([
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + (old ? 1 : .86) + ')', opacity: old ? 1 : 0 },
        { transform: 'none', opacity: 1 },
      ], { id: 'palette-shift', duration: 390, easing: 'cubic-bezier(.2,.8,.22,1)' })
    })
    before.current = null
  }, [open])
  return { grid, open, expand }
}

export function Appearance({
  appearance,
  changeAppearance,
  extraThemes = {},
  onboarding = false,
}) {
  const picker = React.useRef(null)
  const current = resolvedKey(appearance, extraThemes)
  const { grid, open, expand } = usePaletteFan()
  const visibleMode = extraThemes[current]?.mode ?? (current.endsWith('-light') ? 'light' : 'dark')
  const previews = [
    ...presets.map(p => ({ ...p, scheme: 'default' })),
    ...Object.keys(extraThemes)
      .sort((a, b) => (extraThemes[a].order ?? 0) - (extraThemes[b].order ?? 0))
      .map(scheme => ({ name: extraThemes[scheme].name, scheme, accent: undefined })),
  ]
  const size = appearance.fontSize ?? fontSizeFor(appearance.font)
  const apply = (patch) => changeAppearance({ ...appearance, ...patch })
  return (
    <div className="canvas-appearance" ref={picker}>
      <style>{styles}</style>
      <section className="window-card canvas-colors">
        <h3>主题配色</h3>
        <AutoHeight>
          <div className="window-samples" ref={grid}
            onPointerLeave={e => { if (e.pointerType === 'mouse' && !e.currentTarget.querySelector(':focus-visible')) expand('') }}
            onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) expand('') }}
            onKeyDown={e => { if (e.key === 'Escape') expand('') }}>
            {previews.flatMap(({ name, accent, scheme }) => {
              const theme = extraThemes[scheme]
              const key = accent ?? scheme
              const selected = theme ? current === scheme : current.startsWith('default-') && activeAccent(appearance.accent, current) === accent
              const paired = !theme || Boolean(theme.alternate)
              const primary = open?.key === key ? open.primary : selected ? visibleMode : theme?.mode ?? 'light'
              const modes = paired && open?.key === key ? [primary, primary === 'dark' ? 'light' : 'dark'] : [primary]
              return modes.map(mode => {
                const variant = theme?.mode === mode ? theme : theme?.alternate
                const [bg, panel, surface, , ink, , , , tick, tickInk] = variant?.colors.split(' ') ?? []
                const chosen = selected && mode === visibleMode
                const reveal = () => expand(paired ? key : '', primary)
                const choose = () => {
                  const layer = picker.current?.closest('.ab-root')?.querySelector(':scope > .ab-palette-underlay')
                  if (layer?.animate && !onboarding && !chosen) {
                    layer.style.backgroundColor = getComputedStyle(layer.parentElement).backgroundColor
                    layer.getAnimations().forEach(animation => animation.cancel())
                    layer.animate([{ opacity: .86 }, { opacity: 0 }], { duration: 245, easing: 'cubic-bezier(.22,.8,.28,1)' })
                  }
                  reveal()
                  apply(theme ? { scheme, mode } : { scheme, accent, mode })
                }
                return (
                  <Button variant="plain"
                    key={key + mode}
                    data-palette={key + mode}
                    type="button"
                    aria-label={name + (mode === 'dark' ? ' 深色' : ' 浅色')}
                    aria-pressed={chosen}
                    onPointerEnter={event => { if (event.pointerType === 'mouse') reveal() }}
                    onFocus={event => { if (event.currentTarget.matches(':focus-visible')) reveal() }}
                    onClick={choose}
                  >
                    <span className="window-mini" data-preview={accent} data-mode={mode} data-scheme={theme ? scheme : undefined}
                      aria-hidden style={variant ? {
                        '--tick': tick,
                        '--tick-ink': tickInk,
                        '--sidebar': 'color-mix(in srgb,' + tick + ' 32%,' + panel + ')',
                        color: 'color-mix(in srgb,' + ink + ' 48%, transparent)',
                        '--preview': 'linear-gradient(135deg,' + surface + ',color-mix(in srgb,' + tick + ' 18%,' + bg + '))',
                      } as React.CSSProperties : undefined}>
                      <span className="mini-nav">
                        <i />
                        <i />
                        <i />
                        <i />
                      </span>
                      {chosen && (
                        <svg viewBox="0 0 24 24">
                          <path
                            d="m6 12 4 4 8-8"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                          />
                        </svg>
                      )}
                    </span>
                    {name}
                    <span className="sample-mode" aria-hidden>{mode === 'dark' ? '深' : '浅'}</span>
                  </Button>
                )
              })
            })}
          </div>
        </AutoHeight>
      </section>
      {!onboarding && (
        <section className="window-card canvas-effects">
          <div className="font-setting" role="group" aria-label="界面字体">
            <span>界面字体</span>
            <div>
              {fonts.map(([font, label]) => (
                <Button variant="plain" key={font} type="button" data-font={font}
                  aria-pressed={(appearance.font ?? 'maple') === font}
                  onClick={() => apply({ font })}>{label}</Button>
              ))}
            </div>
          </div>
          <label>
            文字大小
            <input
              aria-label="文字大小"
              type="range"
              min="13"
              max="18"
              step="1"
              value={size}
              style={{ '--progress': (size - 13) * 20 + '%' } as React.CSSProperties}
              onChange={(event) => apply({ fontSize: Number(event.currentTarget.value) })}
            />
            <output><FlowNumber value={size} /> px</output>
          </label>
        </section>
      )}
    </div>
  )
}
