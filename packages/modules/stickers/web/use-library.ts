import { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { bustCache, get, post } from '../../../../client/core/api/api.ts'

export function useLibrary(scope: string, active: boolean, toast, jobRunning: boolean) {
  const scoped = (path: string) => path + (path.includes('?') ? '&' : '?') + scope
  const [favorites, setFavorites] = useState(false)
  const [items, setItems] = useState(null)
  const [hasMore, setHasMore] = useState(false)
  const [stickerTotal, setStickerTotal] = useState(0)
  const [moreBusy, setMoreBusy] = useState(false)
  const [batch, setBatch] = useState(null)
  const [error, setError] = useState('')
  const revision = useRef(0)
  const importing = Boolean(batch?.running)

  async function load() {
    const ticket = ++revision.current
    setMoreBusy(false)
    const r = await get(scoped('/stickers?limit=40&offset=0'))
    if (ticket !== revision.current) return
    if (!r.ok) {
      setError(r.message || '表情库加载失败')
      return
    }
    setError('')
    setFavorites(Boolean(r.favorites))
    setItems(r.items || [])
    setHasMore(Boolean(r.hasMore))
    setStickerTotal(Number(r.total) || 0)
    setBatch(r.batch)
    if (importing && r.batch?.id === batch.id && !r.batch.running && r.batch.message)
      toast(r.batch.message, r.batch.failed || r.batch.error ? 'err' : 'ok')
  }
  const loadMore = async () => {
    if (moreBusy || !hasMore || importing) return
    const ticket = revision.current
    setMoreBusy(true)
    try {
      const r = await get(scoped('/stickers?limit=40&offset=' + (items || []).length))
      if (ticket !== revision.current) return
      if (!r.ok) return toast(r.message || '加载失败', 'err')
      if (r.total !== stickerTotal || r.batch?.id !== batch?.id) return load()
      setItems((prev) => [...(prev || []), ...(r.items || [])])
      setHasMore(Boolean(r.hasMore))
    } finally {
      if (ticket === revision.current) setMoreBusy(false)
    }
  }
  const removeStickers = (md5s) => {
    const gone = new Set(md5s)
    const removed = (items || []).filter((i) => gone.has(i.md5)).length
    if (!removed) return
    const nextLoaded = Math.max(0, (items || []).length - removed)
    const nextTotal = Math.max(0, stickerTotal - removed)
    setItems((prev) => (prev || []).filter((i) => !gone.has(i.md5)))
    setStickerTotal(nextTotal)
    setHasMore(nextTotal > nextLoaded)
  }
  const editSticker = (md5, patch) => {
    setItems((prev) => (prev || []).map((i) => (i.md5 === md5 ? { ...i, ...patch } : i)))
  }

  useEffect(() => {
    if (!active) return
    void load()
    return () => { revision.current++ }
  }, [scope, active])

  useEffect(() => {
    if (!active || !importing) return
    let live = true
    let timer
    async function poll() {
      const ticket = revision.current
      const r = await get(scoped('/sticker/import-status'))
      if (!live) return
      if (ticket === revision.current && r && r.ok !== false) {
        if (!r.running || r.id !== batch.id || r.added !== batch.added) {
          if (!r.running) bustCache()
          await load()
        } else setBatch(r)
      }
      if (live) timer = setTimeout(poll, 1200)
    }
    timer = setTimeout(poll, 900)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [active, scope, importing, batch?.id, batch?.added])

  useEffect(() => {
    if (!active || !batch?.id || importing || jobRunning) return
    let live = true
    const ticket = revision.current
    void get(scoped('/sticker/import-status')).then(r => {
      if (!live || revision.current !== ticket || !r || r.ok === false) return
      if (r.id !== batch.id || r.running) void load()
      else setBatch(r)
    })
    return () => { live = false }
  }, [active, scope, jobRunning, items])

  async function startImport() {
    const r = await post(scoped('/sticker/import-favorites'), { background: true })
    if (!r.ok) return toast(r.message, 'err')
    setBatch(r)
    await load()
  }

  return {
    scoped, favorites, items, setItems, hasMore, stickerTotal, moreBusy, load, loadMore, error,
    removeStickers, editSticker, batch, importing, startImport,
  }
}
