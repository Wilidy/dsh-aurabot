import React from '../../../../client/core/ui/react.ts'
import { AreaControl, FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { timeAgo } from '../../../../client/core/ui/format.ts'
import { PERSON_FIELDS } from '../../../../client/core/memory.ts'
import { Btn, Card, cx } from '../../../../client/core/ui/ui.ts'

export function PersonaAffinity({ affinityScore, p, affScore, setAffScore, affReason, setAffReason }) {
  const affinityPct = Math.max(0, Math.min(100, ((affinityScore + 100) / 200) * 100))
  const affinityEvents = [...(p.affinityEvents || [])].reverse()
  return (
    <Card
      title="好感度"
      desc="范围 -100 ~ 100（默认 60；0 以下为讨厌；-100~-90 与 90~100 呈非均匀逼近，极难抵达）。每条横向记录代表一次变化。"
      right={
        <span
          className={cx('ab-aff-pill', affinityScore < 0 && 'neg', affinityScore >= 75 && 'high')}
        >
          {`${affinityScore} · ${p.affinityLabel || '友善'}`}
        </span>
      }
    >
      <div className="ab-aff-bar" aria-label={`好感度 ${affinityScore}`}>
        <div className="ab-aff-zone-neg" />
        <div className="ab-aff-tick" style={{ left: '5%' }} title="-90" />
        <div className="ab-aff-tick mid" style={{ left: '50%' }} title="0" />
        <div className="ab-aff-tick" style={{ left: '95%' }} title="90" />
        <div
          className={cx('ab-aff-marker', affinityScore < 0 && 'neg')}
          style={{ left: `${affinityPct}%` }}
        />
      </div>
      <div className="ab-aff-scale">
        <span>-100</span>
        <span>-90</span>
        <span>0（分界）</span>
        <span>90</span>
        <span>100</span>
      </div>
      <div className="ab-flex" style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <FieldControl
          className="ab-input sm"
          type="number"
          min={-100}
          max={100}
          step={1}
          aria-label="好感度数值"
          value={affScore}
          disabled={Boolean(p.noMemory && !p.isOwner)}
          onChange={(e) => setAffScore(e.target.value)}
        />
        <FieldControl
          className="ab-input"
          style={{ flex: '1 1 160px', minWidth: 0 }}
          placeholder="调整原因（可选）"
          aria-label="好感度调整原因"
          value={affReason}
          disabled={Boolean(p.noMemory && !p.isOwner)}
          onChange={(e) => setAffReason(e.target.value)}
        />
      </div>
      {affinityEvents.length ? (
        <div className="ab-aff-events" style={{ marginTop: 12 }}>
          {affinityEvents.slice(0, 30).map((ev, idx) => {
            const positive = Number(ev.delta) > 0
            const negative = Number(ev.delta) < 0
            const deltaText = positive ? `+${ev.delta}` : String(ev.delta)
            return (
              <div
                key={`${ev.at}-${idx}`}
                className={cx('ab-aff-strip', positive && 'pos', negative && 'neg')}
              >
                <span className="ab-aff-delta">{deltaText}</span>
                <span className="ab-aff-range">{`${ev.from} → ${ev.to}`}</span>
                <span className="ab-aff-reason">{ev.reason || '互动变化'}</span>
                <span className="ab-aff-time">{ev.at ? timeAgo(ev.at) : ''}</span>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="ab-muted ab-small" style={{ marginTop: 10 }}>
          还没有好感度变化记录（默认初始 60）。
        </div>
      )}
    </Card>
  )
}

export function PersonaEditor({ editing, form, setForm, p, toast, tagInput, setTagInput }) {
  const traits = [
    ['birthday', '生日'],
    ['style', '说话方式'],
    ['persona', '性格'],
    ['handle', '怎么相处'],
  ]
  return editing ? (
    <Card title="编辑印象">
      <div className="ab-pm-form">
        {PERSON_FIELDS.map(([key, label]) => (
          <label key={key} className={key === 'text' ? 'full' : ''}>
            {label}
            <AreaControl
              className="ab-textarea"
              rows={key === 'text' ? 3 : 2}
              value={form[key]}
              onChange={(e) => setForm({ ...form, [key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <div className="ab-pm-trait" style={{ marginTop: 10 }}>
        <div className="k">标签（最多 8 个，每个 8 字）</div>
        <div className="ab-flex" style={{ flexWrap: 'wrap', gap: 6 }}>
          {form.tags.map((t) => (
            <Btn
              key={t}
              small
              onClick={() => setForm({ ...form, tags: form.tags.filter((x) => x !== t) })}
            >
              {t + ' ×'}
            </Btn>
          ))}
          {['喜欢', '讨厌']
            .filter((t) => !(p.isOwner && t === '讨厌'))
            .map((t) => (
              <Btn
                key={t}
                small
                onClick={() => {
                  const rest = form.tags.filter((x) => x !== '喜欢' && x !== '讨厌')
                  if (!form.tags.includes(t) && rest.length >= 8)
                    return toast('标签已满', 'err')
                  setForm({
                    ...form,
                    tags: form.tags.includes(t)
                      ? form.tags.filter((x) => x !== t)
                      : [...rest, t],
                  })
                }}
              >
                {t}
              </Btn>
            ))}
          <FieldControl
            className="ab-input sm"
            style={{ minWidth: 0, maxWidth: '100%' }}
            value={tagInput}
            placeholder="新标签"
            maxLength={16}
            onChange={(e) => setTagInput(e.target.value)}
          />
          <Btn
            small
            onClick={() => {
              const t = tagInput.trim()
              if (
                !t ||
                [...t].length > 8 ||
                form.tags.includes(t) ||
                form.tags.length >= 8 ||
                (p.isOwner && t === '讨厌')
              )
                return toast('标签重复、过长或已满', 'err')
              setForm({
                ...form,
                tags: [
                  ...form.tags.filter(
                    (x) => !(['喜欢', '讨厌'].includes(t) && ['喜欢', '讨厌'].includes(x)),
                  ),
                  t,
                ],
              })
              setTagInput('')
            }}
          >
            添加
          </Btn>
        </div>
      </div>
    </Card>
  ) : (
    <div className="ab-pm-traits">
      {traits.map(([key, label]) => (
        <div key={key} className="ab-pm-trait">
          <div className="k">{label}</div>
          <div className={cx('v', !p[key] && 'empty')}>{p[key] || '还不了解'}</div>
        </div>
      ))}
    </div>
  )
}
