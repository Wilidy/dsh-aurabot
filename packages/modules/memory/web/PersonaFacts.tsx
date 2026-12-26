import { usePageEdit } from '../../../../client/core/ui/page-edits.ts'
import React from '../../../../client/core/ui/react.ts'
import { AreaControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { confirmAction } from '../../../../client/core/ui/dialog.ts'
import { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { usePersonApi } from './person-api.ts'
import { gistLevel, gistSource, memoryDate, memoryEnded } from '../../../../client/core/memory.ts'
import { Btn, Select, cx } from '../../../../client/core/ui/ui.ts'

export function RelatedMemories({ m }) {
  const { get } = usePersonApi()
  const [open, setOpen] = useState(false)
  const [list, setList] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    if (!open)
      return () => {
        alive = false
      }
    setList(null)
    setError('')
    get(
      '/memory/related?id=' +
        encodeURIComponent(m.id) +
        '&kind=' +
        encodeURIComponent(m.kind || ''),
    )
      .then((r) => {
        if (!alive) return
        if (!r.ok) setError(r.message || '相关记忆没读出来')
        else setList(r.list || [])
      })
      .catch((e) => {
        if (alive) setError(e.message)
      })
    return () => {
      alive = false
    }
  }, [open, m.id, m.text, m.related, m.at])
  return (
    <div className="ab-pm-related">
      {!open && (m.relatedItems || []).length ? (
        <div className="ab-muted">
          {m.relatedItems.map((r) => (
            <div key={r.id}>
              {'相关：' + r.text + (r.validityText ? '（' + r.validityText + '）' : '')}
            </div>
          ))}
        </div>
      ) : null}
      <Button variant="plain"
        type="button"
        className="ab-pm-link"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? '收起相关记忆' : '看看相关记忆'}
      </Button>
      {open ? (
        <div aria-live="polite">
          {error ? (
            <div className="ab-note err">{error}</div>
          ) : list === null ? (
            '查找中…'
          ) : !list.length ? (
            <div className="ab-muted">暂时没有相关的记忆</div>
          ) : (
            list.map((it) => (
              <article key={it.id}>
                <div className="text">{it.displayText || it.text}</div>
                <div className="ab-muted">
                  {[
                    it.reason,
                    memoryDate(it.saidAt || it.at),
                    it.chatId ? gistSource(it.chatId) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </article>
            ))
          )}
        </div>
      ) : null}
    </div>
  )
}

export function PersonaFact({ m, tiers = [], toast, onChanged, onDeleted, onEdited, onRestored }) {
  const { post } = usePersonApi()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(m.text || '')
  const [tierValue, setTierValue] = useState(m.tier)
  useEffect(() => {
    setText(m.text || '')
    setTierValue(m.tier)
  }, [m.text, m.tier])
  const save = async () => {
    if (!text.trim()) throw Error('事实内容不能为空')
    const r = await post('/memory/update', {
      id: m.id,
      text: text.trim(),
      ...(tierValue !== m.tier && tierValue !== undefined ? { tier: tierValue } : {}),
    })
    toast(r.ok ? '改好了' : r.message, r.ok ? 'ok' : 'err')
    if (!r.ok) return
    setEditing(false)
    if (onEdited) onEdited(m.id, text.trim())
    else await onChanged()
    return true
  }
  usePageEdit(editing && (text !== (m.text || '') || tierValue !== m.tier), {
    label: '事实记忆', save,
    discard() { setText(m.text || ''); setTierValue(m.tier); setEditing(false) },
  })
  const remove = async () => {
    if (!(await confirmAction('删除这条？'))) return
    const r = await post('/memory/delete', { id: m.id })
    toast(r.ok ? '删掉了' : r.message, r.ok ? 'ok' : 'err')
    if (r.ok) {
      if (onDeleted) onDeleted(m.id)
      else await onChanged()
    }
  }
  const restore = async () => {
    const r = await post('/memory/restore', { id: m.id })
    toast(r.ok ? '恢复了' : r.message, r.ok ? 'ok' : 'err')
    if (!r.ok) return
    if (onRestored) onRestored(m.id)
    else await onChanged()
  }
  const tierLabel =
    m.tierLabel ||
    { 4: '短暂', 1: '琐碎', 5: '小事', 2: '一般', 3: '重要', 0: '永久', core: '永久' }[m.tier] ||
    ''
  const tier =
    tierLabel + (m.tierDays !== null && m.tierDays !== undefined ? ` · ${m.tierDays}天` : '')
  const status = { hearsay: '听说', guess: '可能' }[m.status]
  return (
    <div className={cx('ab-pm-fact', memoryEnded(m) && 'old')}>
      <span
        className={cx('ab-pm-dot', m.tier !== undefined && m.tier !== 'core' && 't' + m.tier)}
        aria-hidden="true"
      />
      <div className="main">
        {editing ? (
          <div>
            <AreaControl
              className="ab-textarea"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                minHeight: 60,
                fontFamily: 'inherit',
              }}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="ab-flex" style={{ marginTop: 6 }}>
              {m.tier !== 'core' ? (
                <Select
                  ariaLabel="事实档位"
                  value={String(tierValue ?? '')}
                  options={[
                    ...(m.tier === undefined ? [{ value: '', label: '沿用原有遗忘方式' }] : []),
                    ...tiers.map((t) => ({
                      value: String(t.id),
                      label: t.label + (t.days === null ? '' : ' · ' + t.days + '天'),
                    })),
                  ]}
                  onChange={(value) => setTierValue(value === '' ? undefined : Number(value))}
                />
              ) : null}
              <Btn
                small
                kind="ghost"
                onClick={() => {
                  setText(m.text || '')
                  setTierValue(m.tier)
                  setEditing(false)
                }}
              >
                取消
              </Btn>
            </div>
          </div>
        ) : (
          <div className="text">{m.displayText || m.text}</div>
        )}
        {!editing ? (
          <div className="sub">
            <span>{m.validityText || memoryDate(m.saidAt || m.at)}</span>
            {Number.isFinite(m.strength) && (
              <span
                className="ab-muted ab-small"
                title="重要度表示基础权重，强度随时间衰减，提及相关内容时会恢复。"
              >
                基础重要度 {Math.round((m.importance ?? 0.5) * 100)}% · 当前强度{' '}
                {Math.round(m.strength * 100)}%
              </span>
            )}
            {tier ? <span className="ab-pm-tag">{tier}</span> : null}
            {status ? <span className="ab-pm-tag warn">{status}</span> : null}
            {memoryEnded(m) && m.supersededText ? (
              <span>{'现在是：' + m.supersededText}</span>
            ) : null}
          </div>
        ) : null}
        {!editing ? <RelatedMemories m={m} /> : null}
      </div>
      {!editing ? (
        <div className="ab-pm-acts">
          {memoryEnded(m) ? (
            <Button variant="plain" type="button" className="ab-pm-link" onClick={restore}>
              恢复
            </Button>
          ) : (
            <Button variant="plain" type="button" className="ab-pm-link" onClick={() => setEditing(true)}>
              改
            </Button>
          )}
          <Button variant="plain" type="button" className="ab-pm-link danger" onClick={remove}>
            删
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export function GistLine({ list, toast, onChanged, onDeleted, showFrom = false }) {
  const { post } = usePersonApi()
  const remove = async (g) => {
    if (!(await confirmAction('删除这条' + gistLevel(g) + '？'))) return
    const r = await post(g.kind === 'seen' ? '/memory/delete' : '/memory/gists/delete', {
      id: g.id,
    })
    toast(r.message, r.ok ? 'ok' : 'err')
    if (r.ok) {
      if (onDeleted) onDeleted(g.id)
      else await onChanged()
    }
  }
  let day = ''
  return (
    <div className="ab-pm-tl">
      {list.flatMap((g) => {
        const when = memoryDate(g.saidAt || g.at).split(' ')[0]
        const head =
          when !== day ? (
            <div key={'d' + g.id} className="ab-pm-tl-day">
              {when}
            </div>
          ) : null
        day = when
        return [
          head,
          <div key={g.id} className={cx('ab-pm-tl-item', Number(g.level) >= 2 && 'feel')}>
            <div className="main">
              <div className="text">{g.displayText || g.text}</div>
              <div className="from">
                {[
                  g.kind === 'seen' ? '看过的内容' : '',
                  ...(g.platforms || []),
                  showFrom && g.chatId ? gistSource(g.chatId) : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
              <RelatedMemories m={g} />
            </div>
            <div className="ab-pm-acts">
              <Button variant="plain" type="button" className="ab-pm-link danger" onClick={() => remove(g)}>
                删
              </Button>
            </div>
          </div>,
        ]
      })}
    </div>
  )
}
