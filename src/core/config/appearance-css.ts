import { themeParts, validStyles, type ThemeStyles } from './plugin-themes.ts'
import { themes, tokens } from './themes.ts'

export const followsMode = (scheme: string) => scheme === 'default' || scheme === 'mono'
export const schemeIds = [
  'default',
  'mono',
  ...Object.keys(themes).filter((id) => !id.startsWith('default-') && !id.startsWith('mono-')),
]
export function themeKey(scheme: string, dark: boolean) {
  const id = schemeIds.includes(scheme) ? scheme : 'default'
  return followsMode(id) ? id + (dark ? '-dark' : '-light') : id
}
const cssName = (key: string) => key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
// Plugin palettes may provide valid hex colors that are illegible together.
// Resolve these once per palette and leave the other theme components untouched.
function luminance(hex: string) {
  const linear = (offset: number) => {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5)
}

export function paletteCss([id, theme]: [
  string,
  { colors: string; mode: string; trim?: string; styles?: ThemeStyles },
]) {
  const values = theme.colors.split(' ')
  const keys = tokens.split(' ')
  const vars = keys.map((key, i) => '--' + cssName(key) + ':' + values[i])
  if (id.startsWith('ext-')) {
    const light = (key: string) => luminance(values[keys.indexOf(key)])
    for (const key of ['ink', 'ok', 'off', 'warn', 'err']) {
      const fg = light(key)
      const bg = light(key === 'ink' ? 'accWash' : key + 'Bg')
      if ((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) < 4.5) {
        const ink = (bg + 0.05) / 0.05 > 1.05 / (bg + 0.05) ? '#000000' : '#ffffff'
        vars.push('--badge-' + key + ':' + ink)
      }
    }
  }
  const dark = theme.mode === 'dark'
  if (theme.trim) {
    const trim = theme.trim.split(' ')
    for (const [i, key] of ['hair', 'hair2', 'brand-fill', 'brand-on', 'track'].entries()) {
      vars.push('--' + key + ':' + trim[i])
    }
  }
  const rules =
    theme.styles && validStyles(theme.styles)
      ? Object.entries(theme.styles)
          .map(([part, props]) => {
            const selector = themeParts[part as keyof typeof themeParts]
            const decor = selector.endsWith('::after')
              ? 'content:"";display:block;pointer-events:none;flex:none;'
              : ''
            return `.ab-root[data-scheme="${id}"] ${selector}{${decor}${Object.entries(props)
              .map(([k, v]) => k + ':' + v)
              .join(';')}}`
          })
          .join('\n')
      : ''
  vars.push(
    'color-scheme:' + theme.mode,
    '--hair-opacity:' + (dark ? '7%' : '8%'),
    '--hair2-opacity:' + (dark ? '13%' : '14%'),
    '--switch-on:var(' + (dark ? '--acc-fill' : '--ink') + ')',
  )
  return '[data-scheme="' + id + '"]{' + vars.join(';') + '}' + rules
}
export const appearanceCss = Object.entries(themes).map(paletteCss).join('\n')
