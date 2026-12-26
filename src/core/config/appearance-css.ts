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
export function paletteCss([id, theme]: [
  string,
  { colors: string; mode: string; trim?: string; styles?: ThemeStyles },
]) {
  const values = theme.colors.split(' ')
  const vars = tokens.split(' ').map((key, i) => '--' + cssName(key) + ':' + values[i])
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
