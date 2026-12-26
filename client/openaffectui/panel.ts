import * as React from 'react'
import { API } from '../core/api/api.ts'
import { Button } from './ui/Button.tsx'
import { FieldControl, AreaControl } from './ui/FieldControl.tsx'
import { DialogSurface } from './ui/Modal.tsx'
import { Surface } from './ui/Surface.tsx'
import { EmptyState } from './ui/States.tsx'
import { Segmented } from './ui/Segmented.tsx'
import { ShimmerBlock, ShimmerText } from './ui/Shimmer.tsx'
import { Switch } from './ui/Switch.tsx'
import { FlashCard } from './ui/FlashCard.tsx'
import { Disclosure } from './ui/Disclosure.tsx'
import { Meter } from './ui/Meter.tsx'

export const Affect = Object.freeze({
  Button, Surface, EmptyState, Segmented, ShimmerBlock, ShimmerText, Switch, FlashCard, Disclosure,
  FieldControl, AreaControl, DialogSurface, Meter,
})

export function usePanelStyle(css: string) {
  const ref = React.useRef<HTMLElement>(null)
  React.useLayoutEffect(() => {
    if (!ref.current || !css) return
    const style = document.createElement('style')
    style.textContent = '@scope { ' + css + ' }'
    ref.current.append(style)
    return () => style.remove()
  }, [css])
  return ref
}

type Catalog = typeof import('./catalog.ts')
type Importer = (url: string) => Promise<{ default: (react: typeof React) => Catalog }>

export function createAffectLoader(importer: Importer = url => import(url)) {
  let cached: Catalog | undefined
  let request: Promise<Catalog> | undefined
  let attempt = 0
  const revision = Date.now().toString(36)
  function load() {
    if (!request) {
      const url = API + '/modules/affect.js?v=' + revision + '-' + attempt++
      request = importer(url)
        .then(factory => {
          const kit = factory.default(React)
          if (!kit?.panelStyles || !kit?.Button) throw new Error('本地组件包不完整')
          cached = kit
          return kit
        })
        .catch(error => {
          request = undefined
          throw error
        })
    }
    return request
  }
  return { load, current: () => cached }
}

const catalog = createAffectLoader()

export function useAffect() {
  const [components, setComponents] = React.useState(catalog.current)
  const [error, setError] = React.useState('')
  const [attempt, setAttempt] = React.useState(0)
  const ref = usePanelStyle(components?.panelStyles || '')
  React.useEffect(() => {
    if (components) return
    let active = true
    catalog.load().then(
      kit => { if (active) setComponents(kit) },
      () => { if (active) setError('未能加载本地组件，请重试。') },
    )
    return () => { active = false }
  }, [components, attempt])
  const retry = React.useCallback(() => {
    setError('')
    setAttempt(value => value + 1)
  }, [])
  return { ref, components, loading: !components && !error, error, retry }
}
