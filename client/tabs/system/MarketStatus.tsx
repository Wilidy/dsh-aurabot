import { FlowNumber } from '../../core/ui/CountText.tsx'
import React from '../../core/ui/react.ts'
import type { ReactNode } from 'react'
import { panelGet } from '../../core/api/api.ts'
import { Surface } from '../../openaffectui/ui/Surface'
import { RetryNotice } from '../../core/ui/Pending.tsx'
import { Skeleton as ShimmerBlock } from '../../affectui/ShimmerLoader.tsx'
import { Meter } from '../../openaffectui/ui/Meter'
import LatticeLoader from '../../react-bits/LatticeLoader'

type Props = {
  name: '插件' | '脚本' | '人格'
  result: { ok?: boolean; reason?: string; message?: string; refreshError?: string } | null
  loading: boolean
  retry: () => Promise<unknown>
}

export function useMarketCatalog(path: string, loaded?: (next: any) => void) {
  const [data, setData] = React.useState(null)
  const [loading, setLoading] = React.useState(true)
  const request = React.useRef(null)
  const active = React.useRef(false)
  const cancel = () => {
    request.current?.forEach((controller: AbortController) => controller.abort())
    request.current = null
  }
  const load = async (force = false) => {
    if (!active.current) return
    cancel()
    const registry = new Set<AbortController>()
    request.current = registry
    setLoading(true)
    try {
      const next = await panelGet(path + (force ? '?force=1' : ''), { timeout: 25000, registry })
      if (request.current !== registry) return
      if (next?.ok === false) throw Error(next.reason || next.message || '请检查网络连接')
      setData(next)
      loaded?.(next)
    } catch (error) {
      if (request.current !== registry) return
      const message = error instanceof Error ? error.message : '请检查网络连接'
      setData(previous => previous && previous.ok !== false
        ? { ...previous, refreshError: message }
        : { ok: false, message })
    } finally {
      if (request.current === registry) {
        request.current = null
        setLoading(false)
      }
    }
  }
  React.useEffect(() => {
    active.current = true
    void load()
    return () => {
      active.current = false
      cancel()
    }
  }, [path])
  return { data, setData, loading, load, active }
}

export function MarketCard({ children }: { children: ReactNode }) {
  return <Surface as="article" className="ps-card">{children}</Surface>
}

export function useMarketProgress(busy: boolean, refresh: () => void) {
  const [progress, setProgress] = React.useState(null)
  const [stale, setStale] = React.useState(false)
  const wasRunning = React.useRef(false)
  React.useEffect(() => {
    const registry = new Set<AbortController>()
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      if (!document.hidden) {
        const result = await panelGet('/modules/community/progress', { registry })
        if (disposed) return
        if (result.ok === false) {
          setStale(wasRunning.current)
        } else {
          const next = result.progress || null
          setProgress(previous => previous && next && previous.id === next.id && previous.name === next.name &&
            previous.stage === next.stage && marketStage(previous) === marketStage(next) ? previous : next)
          setStale(false)
          if (wasRunning.current && !next && !busy) refresh()
          wasRunning.current = !!next
        }
      }
      if (!disposed) timer = setTimeout(tick, busy ? 350 : 1500)
    }
    void tick()
    return () => {
      disposed = true
      clearTimeout(timer)
      for (const controller of registry) controller.abort()
    }
  }, [busy])
  return { progress, stale }
}

type Progress = { id: string; name?: string; stage?: string; total?: number; received?: number }

const percent = (p: Progress) => p.total > 0
  ? Math.max(0, Math.min(100, Math.round(((p.received || 0) / p.total) * 100)))
  : undefined

export function marketStage(p: Progress) {
  if (p.stage === 'index') return '读取插件列表…'
  if (p.stage === 'install') return '解压安装…'
  if (p.stage === 'start') return '启动插件…'
  return '下载中 ' + (p.total ? percent(p) + '%' : Math.round((p.received || 0) / 1024) + ' KB')
}

export function MarketProgress({ progress, stale }: { progress: Progress; stale: boolean }) {
  const stage = marketStage(progress)
  const downloading = !['index', 'install', 'start'].includes(progress.stage)
  return <Surface className="ab-card ab-market-progress">
    <div className="ab-flex">
      <b>{'正在安装「' + (progress.name || progress.id) + '」'}</b>
      <span className="ab-muted ab-small">{downloading ? <>下载中 <FlowNumber value={stage.slice('下载中 '.length)} /></> : stage}</span>
    </div>
    <Meter className="ab-update-track" role="progressbar" label={stage}
      value={downloading ? percent(progress) : undefined} />
    {stale && <span role="status" className="ab-small">进度暂未更新，正在重试…</span>}
  </Surface>
}

export function MarketStatus({ name, result, loading, retry }: Props) {
  if (loading && result && result.ok !== false && !result.refreshError) return null
  if (result && !loading) {
    if (result.refreshError)
      return <RetryNotice message={'刷新失败，仍显示上次结果。' + result.refreshError} retry={retry} />
    return result.ok === false ? <RetryNotice
      message={result.reason || result.message || '无法读取' + name + '市场'} retry={retry}
    /> : null
  }
  return (
    <div className="ab-market-loading" data-refresh={!!result || undefined}>
      <LatticeLoader label={'正在获取' + name + '市场内容'} pattern="orbit" cellSize={4} gap={2} step={105} />
      {!result && <div className="ab-market-skeleton" aria-hidden="true">
        {Array.from({ length: 9 }, (_, key) => (
          <div key={key}>
            <ShimmerBlock width="54%" height={18} radius={5} />
            <ShimmerBlock width="94%" height={11} radius={4} />
            <ShimmerBlock width="70%" height={11} radius={4} />
            <ShimmerBlock width={78} height={29} radius={9} />
          </div>
        ))}
      </div>}
    </div>
  )
}
