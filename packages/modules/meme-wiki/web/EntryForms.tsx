import React, { useState } from '../../../../client/core/ui/react.ts'
import { AreaControl, FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { get, post } from '../../../../client/core/api/api.ts'
import { Btn, Card, Row } from '../../../../client/core/ui/ui.ts'

export const SOURCE_LABEL: Record<string, string> = {
  cloud: '云端词库',
  manual: '手动添加',
  model: '模型录入',
  import: '本地导入',
  builtin: '内置示例',
  'cnmeme.wiki': 'cnmeme.wiki',
  萌娘百科: '萌娘百科',
}

export function EntryForms({ toast, onAdded }) {
  const [newTitle, setNewTitle] = useState('')
  const [newAliases, setNewAliases] = useState('')
  const [newSummary, setNewSummary] = useState('')
  const [adding, setAdding] = useState(false)

  const [onlineQuery, setOnlineQuery] = useState('')
  const [onlineHits, setOnlineHits] = useState(
    null as Array<{ title: string; summary: string; source: string; url?: string }> | null,
  )
  const [onlineBusy, setOnlineBusy] = useState(false)

  async function addManual(event?: React.FormEvent) {
    event?.preventDefault()
    if (!newTitle.trim() || !newSummary.trim() || adding) return
    setAdding(true)
    try {
      const res = await post('/meme-wiki/entry', {
        title: newTitle.trim(),
        aliases: newAliases.trim(),
        summary: newSummary.trim(),
      })
      if (!res?.ok) throw new Error(res?.message || '添加失败')
      setNewTitle('')
      setNewAliases('')
      setNewSummary('')
      toast?.(`已添加词条「${res.entry.title}」`, 'ok')
      await onAdded()
    } catch (err) {
      toast?.(err instanceof Error ? err.message : '添加词条失败', 'err')
    } finally {
      setAdding(false)
    }
  }

  async function testOnlineLookup(event: React.FormEvent) {
    event.preventDefault()
    if (!onlineQuery.trim() || onlineBusy) return
    setOnlineBusy(true)
    try {
      const res = await get('/meme-wiki/online?q=' + encodeURIComponent(onlineQuery.trim()))
      setOnlineHits(Array.isArray(res?.entries) ? res.entries : [])
    } catch (err) {
      toast?.(err instanceof Error ? err.message : '联机查梗失败', 'err')
    } finally {
      setOnlineBusy(false)
    }
  }

  return (
    <>
      <Card
        title="手动新增词条"
        desc="自定义群内黑话、内部梗或覆盖云端释义（手工词条在云端同步时不会被覆盖）。"
      >
        <form onSubmit={(e) => void addManual(e)} style={{ display: 'grid', gap: 10 }}>
          <Row label="词条名称">
            <FieldControl
              className="ab-input"
              placeholder="例如：群内黑话名"
              value={newTitle}
              maxLength={96}
              onChange={(e) => setNewTitle(e.target.value)}
            />
          </Row>
          <Row label="别名（可选）" hint="多个别名用逗号分隔。">
            <FieldControl
              className="ab-input"
              placeholder="例如：缩写1, 同义词2"
              value={newAliases}
              maxLength={256}
              onChange={(e) => setNewAliases(e.target.value)}
            />
          </Row>
          <Row label="词条释义">
            <AreaControl
              className="ab-textarea wide"
              rows={3}
              placeholder="简要说明这个梗的来源与用法"
              value={newSummary}
              maxLength={1000}
              onChange={(e) => setNewSummary(e.target.value)}
            />
          </Row>
          <div>
            <Btn
              kind="primary"
              small
              disabled={adding || !newTitle.trim() || !newSummary.trim()}
              onClick={() => void addManual()}
            >
              {adding ? '保存中…' : '添加词条'}
            </Btn>
          </div>
        </form>
      </Card>

      <Card
        title="联机查梗测试"
        desc="模拟模型调用 aura-tool-lookup_meme，依次查询本地模糊库、cnmeme.wiki 与萌娘百科。"
      >
        <form className="ab-flex" style={{ gap: 8 }} onSubmit={(e) => void testOnlineLookup(e)}>
          <FieldControl
            className="ab-input"
            style={{ flex: '1 1 220px' }}
            placeholder="输入想测的热梗，例如：鱼灾、电子榨菜、dzzc"
            value={onlineQuery}
            onChange={(e) => setOnlineQuery(e.target.value)}
          />
          <Button variant="plain" type="submit" className="ab-btn" disabled={!onlineQuery.trim() || onlineBusy}>
            {onlineBusy ? '查询中…' : '测试查询'}
          </Button>
        </form>
        {onlineHits && (
          <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
            {onlineHits.length === 0 ? (
              <p className="ab-muted">未找到相关词条。</p>
            ) : (
              onlineHits.map((hit) => (
                <div
                  key={hit.title + hit.source}
                  className="ab-meme-entry"
                >
                  <div className="ab-flex" style={{ gap: 8, alignItems: 'center' }}>
                    <strong>{hit.title}</strong>
                    <span className="ab-chip">{SOURCE_LABEL[hit.source] || hit.source}</span>
                    {hit.url && (
                      <a href={hit.url} target="_blank" rel="noreferrer" className="ab-small">
                        查看来源 ↗
                      </a>
                    )}
                  </div>
                  <div style={{ lineHeight: 1.55 }}>{hit.summary}</div>
                </div>
              ))
            )}
          </div>
        )}
      </Card>
    </>
  )
}
