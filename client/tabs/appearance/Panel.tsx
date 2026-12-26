import { FlowNumber } from '../../core/ui/CountText.tsx'
import styles from './panel.css'
import React from '../../core/ui/react.ts'
import { SegmentedControl } from '../../affectui/SegmentedControl.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { usePaletteTransition } from './use-palette-transition.ts'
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
function PalettePreview({ theme, accent, scheme, shown, selected }) {
  const variant = theme?.mode === shown ? theme : theme?.alternate
  const [bg, panel, surface, , ink, , , , tick, tickInk] = variant?.colors.split(' ') ?? []
  return (
    <span className="window-mini" data-preview={accent} data-mode={shown} data-scheme={theme ? scheme : undefined}
      aria-hidden style={variant ? {
        '--tick': tick,
        '--tick-ink': tickInk,
        '--sidebar': 'color-mix(in srgb,' + tick + ' 32%,' + panel + ')',
        color: 'color-mix(in srgb,' + ink + ' 48%, transparent)',
        '--preview': 'linear-gradient(135deg,' + surface + ',color-mix(in srgb,' + tick + ' 18%,' + bg + '))',
      } as React.CSSProperties : undefined}>
      <span className="mini-nav"><i /><i /><i /><i /></span>
      {selected && (
        <svg viewBox="0 0 24 24">
          <path d="m6 12 4 4 8-8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      )}
    </span>
  )
}

const modes = [
  { value: 'light', label: '浅色', ariaLabel: '浅色' },
  { value: 'dark', label: '深色', ariaLabel: '深色' },
]

function PaletteTile({ name, accent, scheme, theme, selected, visibleMode, apply }) {
  const mode = theme && !theme.alternate ? theme.mode : visibleMode
  return (
    <div className="palette-tile" data-palette={accent ?? scheme}>
      <Button variant="plain" type="button" aria-label={name} aria-pressed={selected}
        onClick={() => apply(selected ? null : theme ? { scheme, mode } : { scheme, accent, mode })}>
        <PalettePreview theme={theme} accent={accent} scheme={scheme} shown={mode} selected={selected} />
        {name}
      </Button>
    </div>
  )
}

export function Appearance({
  appearance,
  changeAppearance,
  extraThemes = {},
  onboarding = false,
}) {
  const { picker, apply } = usePaletteTransition(appearance, changeAppearance)
  const current = resolvedKey(appearance, extraThemes)
  const visibleMode = extraThemes[current]?.mode ?? (current.endsWith('-light') ? 'light' : 'dark')
  const previews = [
    ...presets.map(p => ({ ...p, scheme: 'default' })),
    ...Object.keys(extraThemes)
      .sort((a, b) => (extraThemes[a].order ?? 0) - (extraThemes[b].order ?? 0))
      .map(scheme => ({ name: extraThemes[scheme].name, scheme, accent: undefined })),
  ]
  const size = appearance.fontSize ?? fontSizeFor(appearance.font)
  return (
    <div className="canvas-appearance" ref={picker}>
      <style>{styles}</style>
      <section className="window-card canvas-colors">
        <div className="palette-heading">
          <h3>主题配色</h3>
          {(!extraThemes[current] || extraThemes[current].alternate) && (
            <SegmentedControl className="palette-modes" fullWidth aria-label="主题明暗" options={modes} value={visibleMode}
              onChange={mode => apply({ mode })} />
          )}
        </div>
        <div className="window-samples">
          {previews.map(({ name, accent, scheme }) => {
            const theme = extraThemes[scheme]
            const selected = theme ? current === scheme :
              current.startsWith('default-') && activeAccent(appearance.accent, current) === accent
            return <PaletteTile key={accent ?? scheme} name={name} accent={accent} scheme={scheme}
              theme={theme} selected={selected} visibleMode={visibleMode} apply={apply} />
          })}
        </div>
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
