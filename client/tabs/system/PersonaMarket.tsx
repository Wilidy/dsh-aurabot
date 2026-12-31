import { PersonaCompare } from './PersonaCompare.tsx'
import { updateFiles } from './update-files.ts'
import React, { useState } from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { get, post } from '../../core/api/api.ts'
import { MarketCard, MarketStatus, useMarketCatalog } from './MarketStatus.tsx'
import {
  githubRawImageUrl,
  normalizeReferenceImages,
  parsePersonaFrontMatter,
} from '../../../src/persona/frontmatter.ts'
import { MarketDate, useFileOrder, MarketToolbar } from './MarketToolbar.tsx'
import { MarketImport } from './MarketImport.tsx'
import { formatMarketUpdatedAt } from './market-time.ts'

export function PersonaMarket({ toast, reload, go }) {
  const [preview, setPreview] = useState(null)
  const [working, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  const [comparison, setComparison] = useState(null)
  const [copy, setCopy] = useState(null)
  const { data: market, setData: setMarket, load, loading: refreshing } =
    useMarketCatalog('/persona/market', () => setPreview(null))
  const busy = working || refreshing

  function updateStatus(id, status) {
    const patch = card => card?.id === id
      ? { ...card, modified: false, installedSha256: undefined, ...status } : card
    setMarket(current => current?.ok ? { ...current, cards: current.cards.map(patch) } : current)
    setPreview(patch)
  }
  function cardAction(card, detail = false) {
    return <Button variant="plain" className={detail ? 'ps-button primary' : 'ps-button'}
      disabled={busy || (card.installed && !card.update && !card.modified)}
      onClick={() => card.modified ? setComparison(card) : download(card)}>
      {card.modified ? '对比更改' : card.update ? '更新' : card.installed ? '已安装' : '下载'}
    </Button>
  }

  async function show(card) {
    setBusy(true)
    try {
      const q = new URLSearchParams({ id: card.id, sha256: card.sha256 })
      const result = await get('/persona/market/preview?' + q)
      if (result.ok) setPreview({ ...card, raw: result.raw })
      else toast(result.message, 'err')
    } finally {
      setBusy(false)
    }
  }
  async function download(card, localId?: string) {
    setBusy(true)
    try {
      const result = await post('/persona/market/install', {
        id: card.id,
        sha256: card.sha256,
        localId,
        from: localId ? undefined : card.installedSha256,
      })
      if (!result.ok) {
        if (result.code === 'LOCAL_MODIFIED') updateStatus(card.id, { modified: true, installed: true, update: false })
        toast(result.message, 'err')
        return
      }
      setCopy(null)
      toast(`已下载为 ${result.id}，可在人格插件中切换`, 'ok')
      await load()
      await reload()
    } finally {
      setBusy(false)
    }
  }
  const [progress, setProgress] = useState('')
  const updates = (market?.cards || []).filter(item => item.update && !item.modified && item.id !== 'dafeiyu')
  async function updateAll() {
    if (busy || !updates.length) return
    setBusy(true)
    try {
      await updateFiles('/persona/market/install', updates, toast, setProgress)
      await reload()
      await load()
    } finally { setProgress(''); setBusy(false) }
  }
  const { control, order } = useFileOrder('人格')
  const term = search.trim().toLowerCase()
  const cards = (market?.cards || []).filter((card) => card.id !== 'dafeiyu')
  const updatedAtLabel = formatMarketUpdatedAt(market?.generatedAt)
  const visible = cards.filter(
    (card) =>
      [card.name, card.id, card.description, card.author, ...(card.tags || [])]
        .join(' ')
        .toLowerCase()
        .includes(term),
  )
  const previewMeta = preview
    ? parsePersonaFrontMatter(preview.name || preview.id || '', preview.raw || '')
    : null
  const previewName = previewMeta?.name || preview?.name || preview?.id || ''
  const previewDesc = previewMeta?.description || preview?.description || ''
  const previewTags = previewMeta?.tags?.length ? previewMeta.tags : preview?.tags || []
  const previewWakeWords = previewMeta?.wakeWords?.length
    ? previewMeta.wakeWords
    : preview?.wakeWords || []
  const previewInterests = previewMeta?.interests?.length ? previewMeta.interests : []
  const hasGroupStyle =
    previewMeta?.minRecentMessages !== undefined ||
    previewMeta?.activeWindowSec !== undefined
  const referenceImages = new Set(normalizeReferenceImages([
    ...(previewMeta?.referenceImages || []),
    ...(preview?.referenceImages || []),
  ]).map(githubRawImageUrl))
  const previewBody = previewMeta?.body ?? preview?.raw ?? ''
  return (
    <section className="persona-square">
      <div hidden={Boolean(preview)}>
        <MarketToolbar
          sort={control}
          loading={refreshing}
          disabled={Boolean(busy)}
          refresh={() => load(true)}
          search={
            <FieldControl
              type="search"
              aria-label="搜索人格"
              placeholder="搜索名称、简介或标签…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          }
          updates={updates.length}
          onUpdate={updateAll}
          updating={progress}
        />
        <MarketStatus name="人格" result={market} loading={refreshing} retry={() => load(true)} />
        {market?.ok && !cards.length && <p>当前市场源还没有收录人格。</p>}
        {cards.length > 0 && !visible.length && <p>没有匹配的人格。</p>}
        <div className="ps-grid">
          <MarketImport
            kind="persona"
            toast={toast}
            reload={reload}
            onImported={(id) => setMarket((current) => current?.ok ? {
              ...current,
              cards: current.cards.map((card) => card.id === id ? { ...card, installed: true, modified: true, update: false } : card),
            } : current)}
            open={() => go('character')}
          />
          {order(visible).map((card) => (
            <MarketCard key={card.id}>
              <div className="ab-market-byline">
                <h3>
                  <Button variant="plain" className="ps-title" disabled={busy} onClick={() => show(card)}>
                    {card.name}
                  </Button>
                </h3>
                {card.author && <span className="ab-market-author">@{String(card.author).replace(/^@/, '')}</span>}
              </div>
              {card.description && <p className="ps-desc">{card.description}</p>}
              <MarketDate value={card.updatedAt} />
              <div className="ps-foot">
                {card.source && (
                  <a
                    className="ps-link"
                    href={card.source}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    仓库地址 ↗
                  </a>
                )}
                <div className="ps-actions">
                  <Button variant="plain" className="ps-link" disabled={busy} onClick={() => show(card)}>
                    查看原文
                  </Button>
                  {cardAction(card)}
                </div>
              </div>
            </MarketCard>
          ))}
        </div>
        {updatedAtLabel && <p className="ab-market-info">此数据最后更新于 {updatedAtLabel}</p>}
      </div>
      {preview && (
        <section className="ps-detail" aria-labelledby="persona-preview-title">
          <div className="ps-detail-bar">
            <Button variant="plain"
              type="button"
              className="ps-button ps-back-btn"
              autoFocus
              onClick={() => {
                setPreview(null)
                setCopy(null)
              }}
            >
              ← 返回人格市场
            </Button>
            {copy ? (
              <div className="ps-actions">
                <label>
                  本机人格 ID{' '}
                  <FieldControl
                    className="ps-search"
                    maxLength={40}
                    value={copy.id}
                    onChange={(e) => setCopy({ id: e.target.value })}
                  />
                </label>
                <Button variant="plain"
                  type="button"
                  className="ps-button primary"
                  disabled={busy || !copy.id.trim()}
                  onClick={() => download(preview, copy.id.trim())}
                >
                  保存副本
                </Button>
                <Button variant="plain"
                  type="button"
                  className="ps-link"
                  disabled={busy}
                  onClick={() => setCopy(null)}
                >
                  取消
                </Button>
              </div>
            ) : (
              <div className="ps-actions">
                {cardAction(preview, true)}
                {preview.installed && preview.update && !preview.modified && (
                  <Button variant="plain" className="ps-button" disabled={busy} onClick={() => setComparison(preview)}>
                    对比更改
                  </Button>
                )}
                {preview.installed && (
                  <Button variant="plain"
                    type="button"
                    className="ps-button"
                    disabled={busy}
                    onClick={() => setCopy({ id: preview.id.slice(0, 35) + '-copy' })}
                  >
                    另存为副本
                  </Button>
                )}
              </div>
            )}
          </div>
          <div className="ps-structured">
            <div className="ps-detail-header">
              <div className="ps-ident">
                <h2 id="persona-preview-title">{previewName}</h2>
                <code>{preview.id}.md</code>
              </div>
            </div>
            <dl className="ps-meta-grid">
              <div className="ps-meta-item">
                <dt>人格名称</dt>
                <dd>{previewName || '未配置'}</dd>
              </div>
              <div className="ps-meta-item">
                <dt>人格简介</dt>
                <dd>{previewDesc || '未配置'}</dd>
              </div>
              <div className="ps-meta-item">
                <dt>标签</dt>
                <dd>
                  {previewTags.length > 0 ? (
                    <div className="ps-tags">
                      {previewTags.map((t) => (
                        <span className="ps-tag" key={t}>
                          {t}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="ps-empty">未配置</span>
                  )}
                </dd>
              </div>
              <div className="ps-meta-item">
                <dt>唤醒词</dt>
                <dd>
                  {previewWakeWords.length > 0 ? (
                    <div className="ps-tags">
                      {previewWakeWords.map((w) => (
                        <span className="ps-tag ps-wake-tag" key={w}>
                          {w}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="ps-empty">未配置</span>
                  )}
                </dd>
              </div>
              {previewInterests.length > 0 && (
                <div className="ps-meta-item">
                  <dt>感兴趣的话题</dt>
                  <dd>
                    <div className="ps-tags">
                      {previewInterests.map((item) => (
                        <span className="ps-tag" key={item}>
                          {item}
                        </span>
                      ))}
                    </div>
                  </dd>
                </div>
              )}
              {hasGroupStyle && (
                <div className="ps-meta-item">
                  <dt>群插话偏好</dt>
                  <dd>
                    最近 {previewMeta?.activeWindowSec ?? 300} 秒内有 {previewMeta?.minRecentMessages ?? 3} 条消息时查看群聊
                  </dd>
                </div>
              )}
            </dl>
            {referenceImages.size > 0 && (
              <div className="ps-reference-images" role="group" aria-label="人设参考图">
                {Array.from(referenceImages, (url, index) => (
                  <img
                    key={url}
                    src={url}
                    alt={`${previewName}人设参考图 ${index + 1}`}
                    referrerPolicy="no-referrer"
                  />
                ))}
              </div>
            )}
            <div className="ps-body-card">
              <div className="ps-body-label">正文</div>
              <div className="ps-body-content">{previewBody}</div>
            </div>
            <details className="ps-raw-box">
              <summary>查看原始 Markdown</summary>
              <pre className="ps-raw">{preview.raw}</pre>
            </details>
          </div>
        </section>
      )}
      {comparison && <PersonaCompare card={comparison} close={() => setComparison(null)} saved={status => {
        updateStatus(comparison.id, status)
        void reload()
      }} />}
    </section>
  )
}
