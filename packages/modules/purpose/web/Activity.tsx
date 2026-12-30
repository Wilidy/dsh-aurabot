import React, { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { get, post } from '../../../../client/core/api/api.ts'
import { Btn, Card, Row } from '../../../../client/core/ui/ui.ts'

const skipLabels = {
  'rest-day': '今天暂停主动闲聊',
  'already-chatted': '今天已经聊过，取消寒暄',
  'awaiting-reply': '上次搭话尚未收到回复',
  quiet: '处于静默时段',
  'daily-max': '达到当天的次数上限',
  'owner-active': '刚刚聊过',
  'waiting-inbound': '等对方先来消息',
  'no-motive': '没有新的话题',
  'topic-closed': '话题已经结束',
  materials: '可用素材不足',
  'no-candidate': '暂无合适的话题',
}

const outcomes = {
  pending: '正在考虑',
  sent: '已发送',
  silent: '决定暂不打扰',
  failed: '生成失败',
  'delivery-failed': '发送失败',
  interrupted: '已中断',
}

const phaseNames = {
  ready: '惦记中',
  later: '稍后再想',
  fulfilled: '已回应',
  waiting: '等对方开口',
  dropped: '已放下',
  noted: '只做记录',
  working: '继续工作',
  expired: '已过期',
}

const EMOTION_ICONS = {
  curious: '🤔',
  excited: '🤩',
  lonely: '😔',
  envious: '😒',
  worried: '😟',
  proud: '😌',
  affectionate: '🥰',
  bored: '😐',
  amused: '😄',
  content: '😊',
}


const PACING_PRESETS = [
  {
    label: '轻声问候',
    idleMinutes: 180,
    minIntervalMinutes: 180,
    maxIntervalMinutes: 360,
    maxPerDay: 1,
  },
  {
    label: '日常陪伴',
    idleMinutes: 40,
    minIntervalMinutes: 60,
    maxIntervalMinutes: 180,
    maxPerDay: 3,
  },
  {
    label: '常来聊天',
    idleMinutes: 10,
    minIntervalMinutes: 30,
    maxIntervalMinutes: 90,
    maxPerDay: 6,
  },
]

function PurposeStatus({ target, toast, showMood }) {
  const [d, setD] = useState(null)
  const [busy, setBusy] = useState('')
  const [preview, setPreview] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    let pending = false
    const load = async () => {
      if (pending || controller.signal.aborted || (typeof document !== 'undefined' && document.hidden)) return
      pending = true
      try {
        const url =
          '/panel/purpose/status' + (target ? '?target=' + encodeURIComponent(JSON.stringify(target)) : '')
        const result = await get(url, controller.signal)
        if (!controller.signal.aborted && result.ok) setD(result)
      } finally {
        pending = false
      }
    }
    load()
    const timer = setInterval(load, 10000)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', load)
    return () => {
      controller.abort()
      clearInterval(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', load)
    }
  }, [])
  const p = d && d.purpose
  if (!p) return null
  const s = p.status || {}
  const motives = (s.motives || []).slice(0, 3)
  const dailyMax = s.dailyMax ?? p.dailyMax
  return (
    <Card
      title="本次会话的活动"
      collapsible
      defaultOpen
      desc="查看当前账号在这个私聊中准备的话题和最近的活动。"
    >
      {p.enabled && (
        <Row label="今日尝试">
          <span>
            {s.countToday ?? p.count ?? 0}
            {dailyMax > 0 ? ' / ' + dailyMax : ''} 次
          </span>
        </Row>
      )}
      {p.enabled && s.lastSkip?.at && skipLabels[s.lastSkip.reason] && (
        <Row label="上次跳过">
          <span className="ab-muted ab-small">
            {new Date(s.lastSkip.at).toLocaleString()} · {skipLabels[s.lastSkip.reason]}
          </span>
        </Row>
      )}
      {p.enabled && motives.length > 0 ? (
        <Row label="最近惦记的事">
          <div style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            {motives.map((m) => (
              <details key={m.id} style={{ paddingBlock: 4 }}>
                <summary style={{ cursor: 'pointer' }}>
                  {m.text}{' '}
                  <span className="ab-muted ab-small">
                    {' '}
                    · {m.phase === 'ready' && !m.strength ? '尚未到时间' : phaseNames[m.phase]}
                  </span>
                </summary>
                <div className="ab-muted ab-small">
                  {m.when} · {m.reason}
                  {m.due > m.at && <> · {new Date(m.due).toLocaleString()} 后适合提起</>}
                </div>
              </details>
            ))}
          </div>
        </Row>
      ) : null}
      {p.enabled && showMood ? (
        <Row label="上一轮的情绪">
          <span className="ab-muted ab-small">
            {s.lastEmotionLabel
              ? (EMOTION_ICONS[s.lastEmotion] || '💭') +
                ' ' +
                s.lastEmotionLabel +
                (s.lastEmotionText ? ' · ' + s.lastEmotionText : '')
              : '还没有记录'}
          </span>
        </Row>
      ) : null}
      {p.enabled && s.lastText ? (
        <div className="ab-note" style={{ marginBlock: 6, overflowWrap: 'anywhere' }}>
          {'上次说：「' + s.lastText + '」'}
        </div>
      ) : null}
      {p.enabled && (s.nextFireText || s.lastOutcome) ? (
        <Row
          label="下次考虑"
          hint={
            outcomes[s.lastOutcome]
              ? '上轮' + outcomes[s.lastOutcome] + (s.lastPurpose ? '（' + s.lastPurpose + '）' : '')
              : ''
          }
        >
          <span className="ab-muted ab-small">{s.nextFireText || '待排'}</span>
        </Row>
      ) : null}
      <div className="ab-flex" style={{ marginTop: 10 }}>
        <Btn
          small
          disabled={!target || !p.available || !p.enabled || !!busy}
          onClick={async () => {
            setBusy('preview')
            setPreview(null)
            try {
              const r = await post('/panel/purpose/preview', { target })
              setPreview(r)
              if (!r.ok) toast(r.message || '没成功', 'err')
            } catch (e) {
              toast(e.message)
            } finally {
              setBusy('')
            }
          }}
        >
          {busy === 'preview' ? '预览中…' : '预览这一轮（不发送）'}
        </Btn>
      </div>
      {preview && preview.ok && preview.result ? (
        <div className="ab-note" style={{ marginTop: 8 }}>
          {(() => {
            const r = preview.result
            const head =
              r.selected && r.selected.text
                ? '这轮会想说：「' + r.selected.text + '」'
                : '这轮没选出目的（素材还不够，或都试过了）'
            return (
              <div style={{ overflowWrap: 'anywhere' }}>
                {head}
                {r.selected?.reason && <div className="ab-muted ab-small">{r.selected.reason}</div>}
              </div>
            )
          })()}
        </div>
      ) : null}
    </Card>
  )
}

export { PACING_PRESETS, PurposeStatus }
