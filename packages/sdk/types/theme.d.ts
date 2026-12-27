export interface ThemeVariant {
  brand?: {
    name?: string
    subtitle?: string
    icon?: { d: string; fill: string }[]
  }
  mode: 'light' | 'dark'
  colors: string
  dots: string
  artwork?: { d: string; fill: string }[]
  styles?: Partial<
    Record<
      | 'sidebar'
      | 'sidebarHeader'
      | 'breadcrumb'
      | 'card'
      | 'dialog'
      | 'button'
      | 'segments'
      | 'distribution'
      | 'deck'
      | 'disclosure'
      | 'feedback'
      | 'pending'
      | 'retry'
      | 'steps'
      | 'value'
      | 'pointerLight'
      | 'activeEntry'
      | 'headerDecoration'
      | 'breadcrumbDecoration',
      Record<string, string>
    >
  >
  trim?: string
  scene?: string
  idleScene?: string
}
