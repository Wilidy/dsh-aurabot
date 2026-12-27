import React from './react.ts'
import { artworkIdle } from './artwork-motion.ts'

export function ThemeScene({ scene, idleScene }: { scene: string; idleScene?: string }) {
  const ref = React.useRef(null)
  const still = 'url(/aurabot/api' + scene + ')'
  React.useEffect(() => {
    const box: HTMLElement = ref.current
    if (!idleScene || !box?.ownerDocument) return
    const doc = box.ownerDocument
    const reduced = doc.defaultView?.matchMedia('(prefers-reduced-motion: reduce)')
    const controller = new AbortController()
    const { signal } = controller
    let blob: Blob | undefined
    let current = ''
    let loading = false
    const restore = () => {
      box.style.backgroundImage = still
      if (current) URL.revokeObjectURL(current)
      current = ''
    }
    const play = async () => {
      if (loading || reduced?.matches || doc.hidden) return
      loading = true
      let url = ''
      try {
        if (!blob) {
          const response = await fetch('/aurabot/api' + idleScene, { signal })
          if (!response.ok) return
          const data = await response.blob()
          if (data.type.split(';')[0] !== 'image/svg+xml') return
          blob = data
        }
        if (signal.aborted) return
        const image = new Image()
        image.src = url = URL.createObjectURL(blob)
        await image.decode()
        if (signal.aborted || doc.hidden || reduced?.matches) return
        box.style.backgroundImage = 'url(' + url + ')'
        if (current) URL.revokeObjectURL(current)
        current = url
      } catch {
        if (!signal.aborted) restore()
      } finally {
        if (url && url !== current) URL.revokeObjectURL(url)
        loading = false
      }
    }
    const idle = artworkIdle(doc, play)
    reduced?.addEventListener('change', restore)
    return () => {
      controller.abort()
      idle.dispose()
      reduced?.removeEventListener('change', restore)
      restore()
    }
  }, [still, idleScene])
  return <div key={scene} ref={ref} className="ab-theme-scene" style={{ backgroundImage: still }} />
}
