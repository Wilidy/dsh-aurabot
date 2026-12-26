import React, { useEffect, useRef, useState } from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { API, get, post } from '../../../../client/core/api/api.ts'
import { confirmAction } from '../../../../client/core/ui/dialog.ts'
import { BoundField, Btn, Card, Row, Select, Switch } from '../../../../client/core/ui/ui.ts'
import styles from './panel.css'
import { SOURCE_LABEL, EntryForms } from './EntryForms.tsx'

interface MemeItem {
  title: string
  summary: string
  aliases?: string[]
  tags?: string[]
  source: string
  updatedAt?: string
}

interface ListResponse {
  ok?: boolean
  items?: MemeItem[]
  total?: number
  page?: number
  pageSize?: number
  totalPages?: number
  stats?: { total: number; bySource?: Record<string, number>; lastSyncedAt?: string }
  sync?: {
    running?: boolean
    fetchedPages?: number
    fetchedItems?: number
    totalPages?: number
    lastError?: string
  }
  message?: string
}

function useAnimatedNumber(target: number | undefined, durationMs = 360) {
  const initial =
    typeof target === 'number' && Number.isFinite(target) ? Math.max(0, Math.round(target)) : 0
  const [shown, setShown] = useState(initial)
  const shownRef = useRef(initial)
  const readyRef = useRef(false)

  useEffect(() => {
    if (typeof target !== 'number' || !Number.isFinite(target)) return
    const next = Math.max(0, Math.round(target))
    if (!readyRef.current) {
      readyRef.current = true
      shownRef.current = next
      setShown(next)
      return
    }
    const from = shownRef.current
    if (from === next) return
    if (typeof requestAnimationFrame !== 'function') {
      shownRef.current = next
      setShown(next)
      return
    }
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now()
    let raf = 0
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / durationMs))
      const eased = 1 - Math.pow(1 - progress, 3)
      const value = Math.round(from + (next - from) * eased)
      if (value !== shownRef.current) {
        shownRef.current = value
        setShown(value)
      }
      if (progress < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => {
      if (raf) cancelAnimationFrame(raf)
    }
  }, [target, durationMs])

  return shown
}

export function MemeWikiPanel({ draft, setDraft, toast }) {
  const saved = (draft.ext?.['meme-wiki'] || {}) as {
    autoSync?: boolean
    moegirlEnabled?: boolean
    maxSyncPages?: number
  }
  const autoSync = saved.autoSync !== false
  const moegirlEnabled = saved.moegirlEnabled !== false
  const maxSyncPages = Number(saved.maxSyncPages) || 30

  const change = (patch: Partial<typeof saved>) =>
    setDraft((current) => ({
      ...current,
      ext: { ...current.ext, 'meme-wiki': { ...current.ext?.['meme-wiki'], ...patch } },
    }))

  const [page, setPage] = useState(1)
  const [pageSize] = useState(12)
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('all')
  const [data, setData] = useState(null as ListResponse | null)
  const [loading, setLoading] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [importing, setImporting] = useState(false)

  const reqRef = useRef(0)
  const manualSyncRef = useRef(false)

  async function loadPage(targetPage = page, targetQuery = query, targetSource = source) {
    const rev = ++reqRef.current
    setLoading(true)
    try {
      const params = new URLSearchParams({
        page: String(targetPage),
        pageSize: String(pageSize),
        q: targetQuery.trim(),
        source: targetSource,
      })
      const res = (await get('/meme-wiki/list?' + params.toString())) as ListResponse
      if (rev !== reqRef.current) return
      setData(res)
      if (res.page && res.page !== page) setPage(res.page)
      if (res.sync?.running) setSyncing(true)
    } finally {
      if (rev === reqRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    void loadPage(page, query, source)
  }, [page, source])

  useEffect(() => {
    if (!syncing) return
    let active = true
    let inFlight = false
    const poll = async () => {
      if (!active || inFlight) return
      inFlight = true
      try {
        const res = (await get('/meme-wiki/status')) as {
          ok?: boolean
          stats?: ListResponse['stats']
          sync?: ListResponse['sync']
        }
        if (!active || !res?.ok) return
        setData((prev) =>
          prev
            ? { ...prev, stats: res.stats ?? prev.stats, sync: res.sync ?? prev.sync }
            : { ok: true, stats: res.stats, sync: res.sync },
        )
        if (!manualSyncRef.current && res.sync && !res.sync.running) {
          setSyncing(false)
          void loadPage(page, query, source)
        }
      } catch {
      } finally {
        inFlight = false
      }
    }
    void poll()
    const timer = setInterval(() => {
      void poll()
    }, 300)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [syncing])

  async function triggerSync(full = false) {
    if (syncing) return
    manualSyncRef.current = true
    setSyncing(true)
    try {
      const res = await post('/meme-wiki/sync', { full, maxPages: maxSyncPages })
      if (!res?.ok) throw new Error(res?.message || '同步失败')
      toast?.(`同步完成：共 ${res.total} 条（新增 ${res.added}，更新 ${res.updated}）`, 'ok')
      setPage(1)
      await loadPage(1, query, source)
    } catch (err) {
      toast?.(err instanceof Error ? err.message : '云端同步失败', 'err')
    } finally {
      manualSyncRef.current = false
      setSyncing(false)
    }
  }

  async function removeEntry(title: string) {
    if (!(await confirmAction(`确定删除词条「${title}」吗？`))) return
    const res = await post('/meme-wiki/delete', { title })
    if (!res?.ok) {
      toast?.(res?.message || '删除失败', 'err')
      return
    }
    toast?.(`已删除「${title}」`, 'ok')
    await loadPage(page, query, source)
  }

  async function importFile(file?: File) {
    if (!file || importing) return
    if (file.size > 32 * 1024 * 1024) {
      toast?.('请选择 32 MiB 以内的文件。', 'err')
      return
    }
    if (!(await confirmAction(`用「${file.name}」替换当前本地梗词库？`))) return
    setImporting(true)
    try {
      const r = await fetch(API + '/meme-wiki/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      })
      const res = await r.json()
      if (!res?.ok) throw new Error(res?.message || '导入失败')
      toast?.(`已导入 ${res.count} 条词条`, 'ok')
      setPage(1)
      await loadPage(1, query, source)
    } catch (err) {
      toast?.(err instanceof Error ? err.message : '导入词库失败', 'err')
    } finally {
      setImporting(false)
    }
  }

  const items = data?.items || []
  const total = data?.total ?? 0
  const totalPages = data?.totalPages ?? 1
  const stats = data?.stats
  const syncInfo = data?.sync
  const animatedTotal = useAnimatedNumber(stats ? stats.total : undefined)
  const animatedCloud = useAnimatedNumber(stats ? (stats.bySource?.cloud ?? 0) : undefined)
  const animatedManual = useAnimatedNumber(stats ? (stats.bySource?.manual ?? 0) : undefined)
  const animatedImport = useAnimatedNumber(stats ? (stats.bySource?.import ?? 0) : undefined)
  const animatedFetched = useAnimatedNumber(syncing ? (syncInfo?.fetchedItems ?? 0) : 0)

  const statsHint = stats ? (
    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
      {`当前共 ${animatedTotal} 条（云端 ${animatedCloud} / 手动 ${animatedManual} / 模型 ${stats?.bySource?.model || 0} / 导入 ${animatedImport}）`}
      {syncing
        ? ` · 正在同步，已拉取 ${animatedFetched} 条`
        : stats.lastSyncedAt
          ? ` · 上次同步 ${new Date(stats.lastSyncedAt).toLocaleString()}`
          : ''}
    </span>
  ) : (
    '加载统计中…'
  )

  return (
    <div className="ab-grid">
      <style>{styles}</style>
      <Card
        title="同步与检索设置"
        desc="对话中可按需查词，或请模型记录已经解释清楚的新梗。模型录入不会覆盖已有词条。"
      >
        <Row
          label="启动时自动同步云端词库"
          hint="启动短暂等待后后台无感同步：本地无云端词条时 20 分钟内静默初始化；已有记录时 30 分钟内缓慢增量更新。"
        >
          <BoundField path="ext.meme-wiki.autoSync" draft={draft} setDraft={setDraft}>
            <Switch
              on={autoSync}
              title="启动时自动同步云端词库"
              onChange={(v) => change({ autoSync: v })}
            />
          </BoundField>
        </Row>
        <Row
          label="启用萌娘百科在线补全"
          hint="本地词库未强命中时，自动联机查 zh.moegirl.org.cn 补全二次元与最新热梗。"
        >
          <BoundField path="ext.meme-wiki.moegirlEnabled" draft={draft} setDraft={setDraft}>
            <Switch
              on={moegirlEnabled}
              title="启用萌娘百科在线补全"
              onChange={(v) => change({ moegirlEnabled: v })}
            />
          </BoundField>
        </Row>
        <Row label="单次同步页数上限" hint="cnmeme.wiki 每页上限 30 条，页数越大首次初始化越完整。">
          <BoundField path="ext.meme-wiki.maxSyncPages" draft={draft} setDraft={setDraft}>
            <FieldControl
              type="number"
              className="ab-input sm"
              min={1}
              max={200}
              aria-label="单次同步页数上限"
              value={maxSyncPages}
              onChange={(e) => {
                const v = e.currentTarget.valueAsNumber
                if (Number.isSafeInteger(v) && v >= 1 && v <= 200) change({ maxSyncPages: v })
              }}
            />
          </BoundField>
        </Row>
        <div className="ab-grid">
          <div><strong>云端同步与导入</strong><div className="ab-muted ab-small">{statsHint}</div></div>
          <div className="ab-flex" style={{ flexWrap: 'wrap', gap: 8 }}>
            <Btn kind="primary" small disabled={syncing} onClick={() => void triggerSync(false)}>
              {syncing ? '同步中…' : '增量同步 cnmeme.wiki'}
            </Btn>
            <Btn small disabled={syncing} onClick={() => void triggerSync(true)}>
              全量刷新云端词条
            </Btn>
            <label className="ab-btn sm" style={{ cursor: importing ? 'not-allowed' : 'pointer' }}>
              {importing ? '导入中…' : '导入 JSON / SQLite'}
              <input
                type="file"
                accept=".json,.db,.sqlite,.sqlite3"
                disabled={importing}
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0]
                  e.currentTarget.value = ''
                  void importFile(file)
                }}
              />
            </label>
          </div>
        </div>
      </Card>

      <Card
        title="词库分页预览"
        desc="支持拼音首字母（如 dzzc）、同音错别字与模糊检索，一页一页翻阅全部本地词条。"
        right={
          <span className="ab-muted ab-small">
            匹配 {total} 条 · 第 {page} / {totalPages} 页
          </span>
        }
      >
        <form
          className="ab-flex"
          style={{ flexWrap: 'wrap', gap: 8, marginBottom: 12 }}
          onSubmit={(e) => {
            e.preventDefault()
            setPage(1)
            void loadPage(1, query, source)
          }}
        >
          <FieldControl
            className="ab-input"
            type="search"
            style={{ flex: '1 1 220px' }}
            placeholder="输入梗词、别名或拼音首字母（如 电子榨菜 / dzzc）"
            aria-label="筛选本地词库"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Select
            ariaLabel="按来源筛选"
            value={source}
            options={[
              { value: 'all', label: '全部来源' },
              { value: 'cloud', label: '云端词库' },
              { value: 'manual', label: '手动添加' },
              { value: 'model', label: '模型录入' },
              { value: 'import', label: '本地导入' },
              { value: 'builtin', label: '内置示例' },
            ]}
            onChange={(val) => {
              setSource(val)
              setPage(1)
            }}
          />
          <Button variant="plain" type="submit" className="ab-btn" disabled={loading}>
            搜索
          </Button>
          {query && (
            <Btn
              small
              onClick={() => {
                setQuery('')
                setPage(1)
                void loadPage(1, '', source)
              }}
            >
              清空
            </Btn>
          )}
        </form>

        {loading && !items.length ? (
          <p className="ab-muted">加载词库中…</p>
        ) : items.length === 0 ? (
          <p className="ab-muted">当前筛选下没有匹配的词条。</p>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {items.map((item) => (
              <div
                key={item.title}
                className="ab-meme-entry"
              >
                <div
                  className="ab-flex"
                  style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
                >
                  <div
                    className="ab-flex"
                    style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
                  >
                    <strong>{item.title}</strong>
                    <span className="ab-chip">{SOURCE_LABEL[item.source] || item.source}</span>
                    {item.aliases?.length ? (
                      <span className="ab-muted ab-small">别名：{item.aliases.join(' / ')}</span>
                    ) : null}
                  </div>
                  <Btn small kind="ghost" onClick={() => void removeEntry(item.title)}>
                    删除
                  </Btn>
                </div>
                <div style={{ lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{item.summary}</div>
              </div>
            ))}
          </div>
        )}

        <div
          className="ab-flex"
          style={{
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: 12,
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div className="ab-flex" style={{ gap: 6 }}>
            <Btn small disabled={page <= 1 || loading} onClick={() => setPage(1)}>
              首页
            </Btn>
            <Btn
              small
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              上一页
            </Btn>
            <span className="ab-muted ab-small" style={{ paddingInline: 6 }}>
              第 {page} / {totalPages} 页
            </span>
            <Btn
              small
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              下一页
            </Btn>
            <Btn small disabled={page >= totalPages || loading} onClick={() => setPage(totalPages)}>
              末页
            </Btn>
          </div>
          <span className="ab-muted ab-small">
            每页 {pageSize} 条，共 {total} 条
          </span>
        </div>
      </Card>

      <EntryForms toast={toast} onAdded={() => {
        setPage(1)
        return loadPage(1, query, source)
      }} />
    </div>
  )
}
