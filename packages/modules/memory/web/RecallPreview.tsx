import React from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { bustCache } from '../../../../client/core/api/api.ts'
import { usePersonApi } from './person-api.ts'
import { timeAgo } from '../../../../client/core/ui/format.ts'
import { Btn, Card, Empty } from '../../../../client/core/ui/ui.ts'

export function RecallLog() {
  const { getCached } = usePersonApi()
  const [list, setList] = useState(null)
  const load = () => getCached('/memory/recalls?limit=10').then((r) => setList(r.list || []))
  useEffect(() => {
    load()
  }, [])
  return (
    <Card
      title="最近想起了什么"
      desc="每次回复前ta会按对方说的话翻记忆。这里能看到最近几次想起了哪几条、是因为哪几个词想起来的；想不起来的那次也会列出来。"
      right={
        <Btn
          small
          kind="ghost"
          onClick={() => {
            bustCache()
            load()
          }}
        >
          刷新
        </Btn>
      }
    >
      {!list ? (
        <Empty icon="⏳" text="加载中…" />
      ) : list.length === 0 ? (
        <Empty icon="🫧" text="还没有记录（重启后从头记）。" />
      ) : (
        <div className="ab-list">
          {list.slice(0, 10).map((r, i) => (
            <div key={i} className="ab-li">
              <div className="meta">
                {timeAgo(r.at)}
                <br />
                <span className="ab-small">
                  {String(r.where || '')
                    .replace(/^private:/, '私聊 ')
                    .replace(/^group:/, '群 ')}
                </span>
              </div>
              <div className="body">
                <div className="ab-muted ab-small">
                  {'「' + r.query.slice(0, 60) + (r.query.length > 60 ? '…' : '') + '」'}
                </div>
                {r.hits.length ? (
                  r.hits.map((x) => (
                    <div key={x.id} style={{ marginTop: 3 }}>
                      {'· ' + x.text}
                      <span className="ab-muted ab-small">
                        {'  ← ' + (x.why.join('、') || '—') + ' · ' + x.score}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="ab-muted" style={{ marginTop: 3 }}>
                    这次什么都没想起来
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

export function AssocPreview({ toast }) {
  const { get } = usePersonApi()
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState(null)
  const run = async () => {
    const text = q.trim()
    if (!text) {
      toast('先输入一句话', 'err')
      return
    }
    setBusy(true)
    try {
      const r = await get('/memory/assoc/preview?q=' + encodeURIComponent(text))
      if (!r.ok) {
        toast(r.message || '预览失败', 'err')
        setData(null)
        return
      }
      setData(r)
    } catch (e) {
      toast('预览失败：' + e.message, 'err')
    } finally {
      setBusy(false)
    }
  }
  const hopTag = (n) => (n ? (n === 1 ? '第 1 跳' : `第 ${n} 跳`) : '直接命中')
  return (
    <Card title="联想预览" desc="看看「A→B→C」实际会带出什么。这里只预览，不会把记忆算作被想起过。">
      <div className="ab-flex" style={{ gap: 8 }}>
        <FieldControl
          className="ab-input"
          style={{ flex: 1 }}
          placeholder="比如：睡不好、考试、做饭"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') run()
          }}
        />
        <Btn kind="primary" small disabled={busy} onClick={run}>
          {busy ? '查询中…' : '预览'}
        </Btn>
      </div>
      {data ? (
        <div style={{ marginTop: 10 }}>
          <div className="ab-note">{`${data.query}：直接命中 ${data.counts.direct} 条，1 跳 ${data.counts.hop1} 条，2 跳 ${data.counts.hop2} 条${data.counts.hop3 ? `，3 跳 ${data.counts.hop3} 条` : ''}（当前设置：${data.hops} 跳上限、最多 ${data.recall} 条）`}</div>
          {data.items.length === 0 ? (
            <Empty text="没想起相关的事" />
          ) : (
            <div>
              {data.items.map((it) => (
                <div key={it.id} className="ab-row" style={{ alignItems: 'flex-start' }}>
                  <div className="ab-label" style={{ flex: 1 }}>
                    <b>{it.text}</b>
                    <small>
                      {hopTag(it.hop) +
                        (it.hop ? `　分数 ${it.score}` : '') +
                        (it.why ? `　${it.why}` : '')}
                    </small>
                    {it.via ? (
                      <small className="ab-muted">
                        {'从「' +
                          ((data.items.find((x) => x.id === it.via) || {}).text || it.via) +
                          '」联想过来'}
                      </small>
                    ) : null}
                  </div>
                  <div className="ab-ctl">
                    <span className="ab-pm-tag">{hopTag(it.hop)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </Card>
  )
}
