import { tokens } from './themes.ts'

export const themeParts = {
  sidebar: '.v2-nav',
  sidebarHeader: '.v2-nav>header',
  breadcrumb: '.ab-crumbs',
  card: '.ab-card',
  dialog: 'dialog:is(.ab-dialog,.ab-add-bot,.ab-path-dialog,.ab-welcome-appearance,.v2-palette)',
  distribution: '[data-ui="breakdown"]',
  feedback: '[data-ui="toast"]',
  pending: '[data-ui="pending"]',
  retry: '[data-ui="retry"]',
  steps: '[data-ui="steps"]',
  value: '[data-ui="value"]',
  pointerLight: '[data-ui="pointer-light"]',
  button: '[data-ui="button"]',
  segments: '[data-ui="segments"]',
  deck: '[data-ui="deck"]',
  disclosure: '[data-ui="disclosure"]',
  activeEntry: '.v2-item button[aria-current=page]',
  headerDecoration: '.v2-nav>header::after',
  breadcrumbDecoration: '.ab-crumbs::after',
} as const
export type ThemeStyles = Partial<Record<keyof typeof themeParts, Record<string, string>>>
const properties = new Set([
  'background',
  'background-image',
  'background-size',
  'background-position',
  'background-repeat',
  'border-color',
  'border-radius',
  'border-block-start',
  'border-block-end',
  'box-shadow',
  'color',
  'width',
  'height',
  'opacity',
])
export function validStyles(styles: ThemeStyles) {
  return (
    styles &&
    typeof styles === 'object' &&
    Object.entries(styles).every(
      ([part, rules]) =>
        Object.hasOwn(themeParts, part) &&
        rules &&
        typeof rules === 'object' &&
        Object.entries(rules).every(
          ([key, value]) =>
            properties.has(key) &&
            typeof value === 'string' &&
            value.length <= 1024 &&
            /^[a-z0-9#().,% +/-]+$/i.test(value) &&
            [...value.matchAll(/([a-z-]+)\(/gi)].every((m) =>
              [
                'linear-gradient',
                'radial-gradient',
                'repeating-linear-gradient',
                'repeating-radial-gradient',
                'rgb',
                'rgba',
                'var',
                'color-mix',
              ].includes(m[1]),
            ),
        ),
    )
  )
}
export type ThemeArtwork = { d: string; fill: string }[]

export function validArtwork(paths: unknown): paths is ThemeArtwork {
  return Array.isArray(paths) && paths.length > 0 && paths.length <= 16 &&
    paths.every(path =>
      typeof path?.d === 'string' && path.d.length <= 4096 &&
      /^[Mm][MmZzLlHhVvCcSsQqTtAa0-9eE+., -]+$/.test(path.d) &&
      typeof path.fill === 'string' && /^(#[0-9a-f]{6}|currentColor)$/i.test(path.fill),
    )
}

export interface ThemeBrand {
  name?: string
  subtitle?: string
  icon?: ThemeArtwork
}

function validBrand(brand: ThemeBrand) {
  const label = (value: unknown) => value === undefined ||
    (typeof value === 'string' && value.trim().length > 0 && value.length <= 48)
  return brand !== null && typeof brand === 'object' && !Array.isArray(brand) &&
    label(brand.name) && label(brand.subtitle) &&
    (brand.icon === undefined || validArtwork(brand.icon))
}

export interface ThemeVariant {
  brand?: ThemeBrand
  scene?: string
  idleScene?: string
  trim?: string
  mode: 'light' | 'dark'
  colors: string
  dots: string
  artwork?: ThemeArtwork
  styles?: ThemeStyles
}
export interface PluginTheme extends ThemeVariant {
  name: string
  order?: number
  alternate?: ThemeVariant
}

export function themeVariant(theme: PluginTheme, mode: string): ThemeVariant {
  return theme.alternate?.mode === mode ? theme.alternate : theme
}

const prefix = 'appearance-theme:'

function validScene(path: unknown): path is string {
  return typeof path === 'string' &&
    /^\/ext\/(?:[a-z0-9_-]+\/)?[a-z0-9_-]+(?:\/i\/[a-z0-9_-]+)?\/theme\/[a-z0-9_-]+\.(svg|webp)$/i.test(path)
}

function validVariant(value: ThemeVariant) {
  const palette = (input: unknown, count: number) =>
    typeof input === 'string' &&
    input.split(' ').length === count &&
    input.split(' ').every((color) => /^#[\da-f]{6}$/i.test(color))
  return (
    ['light', 'dark'].includes(value?.mode) &&
    (value.brand === undefined || validBrand(value.brand)) &&
    (value.scene === undefined || validScene(value.scene)) &&
    (value.idleScene === undefined || (value.scene !== undefined && validScene(value.idleScene) && value.idleScene.endsWith('.svg'))) &&
    (value.trim === undefined || palette(value.trim, 5)) &&
    palette(value.colors, tokens.split(' ').length) &&
    palette(value.dots, 3) &&
    (value.artwork === undefined || validArtwork(value.artwork)) &&
    (value.styles === undefined || validStyles(value.styles))
  )
}

export function validTheme(id: string, value: PluginTheme) {
  return /^ext-[a-z0-9-]{1,80}$/.test(id) &&
    typeof value?.name === 'string' && value.name.trim().length > 0 && value.name.length <= 80 &&
    (value.order === undefined || Number.isFinite(value.order)) &&
    validVariant(value) &&
    (value.alternate === undefined ||
      (validVariant(value.alternate) && value.mode !== value.alternate.mode))
}

export function themeService(id: string, theme: PluginTheme) {
  if (!validTheme(id, theme)) throw Error('主题 ID 需要 ext- 前缀、20 个色值和 3 个预览色')
  return prefix + id
}

export function registeredThemes(services): Record<string, PluginTheme> {
  const result = Object.create(null)
  for (const key of services?.names?.() || []) {
    if (!key.startsWith(prefix)) continue
    const id = key.slice(prefix.length),
      theme = services.get(key)
    if (validTheme(id, theme)) result[id] = theme
  }
  return result
}
