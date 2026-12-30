import css from './panel.css'
import React, { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { get } from '../../../../client/core/api/api.ts'
import { MoodHistory } from '../../../../client/core/ui/MoodHistory.tsx'
import { setPath } from '../../../../client/core/ui/format.ts'
import { ModOff, modOn } from '../../../../client/core/nav.ts'
import { AccountFace } from '../../../../client/core/ui/AccountFace.tsx'
import { Btn, Card, Row, Seg, useField } from '../../../../client/core/ui/ui.ts'
import {
  buildBotMoodRows,
  readStoredMoodBotKey,
  writeStoredMoodBotKey,
} from '../../../../client/core/ui/bot-mood.ts'

import {
  DEFAULT_EMOTIONS as EMOTION_DEFAULTS,
  EMOTION_KEY_RE,
  MAX_EMOTIONS,
} from '../../../../src/persona/emotions.ts'

function EmotionEditor({ value, onChange, disabled = false }) {
  const list = Array.isArray(value) && value.length ? value : EMOTION_DEFAULTS
  const setItem = (i, patch) =>
    onChange(list.map((item, j) => (j === i ? { ...item, ...patch } : item)))
  const remove = (i) => onChange(list.filter((_, j) => j !== i))
  const move = (i, step) => {
    const j = i + step
    if (j < 0 || j >= list.length) return
    const next = list.slice()
    ;[next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }

  const add = () => {
    const used = new Set(list.map((item) => item.key))
    let n = list.length + 1
    while (used.has('emotion' + n)) n += 1
    onChange([
      ...list,
      {
        key: 'emotion' + n,
        label: '新情绪',
        icon: '💭',
        valence: 0.2,
        arousal: 0.5,
      },
    ])
  }
  return (
    <div>
      <div className="ab-small ab-muted summary">
        可自定义 1 至 {MAX_EMOTIONS} 种情绪。正负决定感受倾向，强弱决定表达力度。改名会沿用原有记录。
      </div>
      {list.map((item, i) => (
        <div key={item.key || 'e' + i} className="ab-note summary">
          <div className="ab-flex emotion-heading">
            <span className="ab-muted ab-small emotion-index">{String(i + 1)}</span>
            <FieldControl
              className="ab-input sm icon-input"
              value={item.icon || ''}
              data-empty={!item.icon || undefined}
              maxLength={4}
              title="图标（可留空）"
              disabled={disabled}
              onChange={(e) => setItem(i, { icon: e.target.value })}
            />
            <FieldControl
              className="ab-input sm emotion-name"
              value={item.label || ''}
              data-empty={!item.label || undefined}
              maxLength={8}
              title="显示名字，最多 8 个字"
              disabled={disabled}
              onChange={(e) => setItem(i, { label: e.target.value })}
            />
            <Btn small disabled={disabled || i === 0} onClick={() => move(i, -1)}>
              上移
            </Btn>
            <Btn small disabled={disabled || i === list.length - 1} onClick={() => move(i, 1)}>
              下移
            </Btn>
            <Btn
              small
              kind="ghost"
              disabled={disabled || list.length <= 1}
              onClick={() => remove(i)}
            >
              删除
            </Btn>
          </div>
          <div className="ab-flex emotion-scales">
            <span className="ab-muted ab-small scale-label">正负</span>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.1}
              className="emotion-slider"
              value={Number(item.valence) || 0}
              disabled={disabled}
              onChange={(e) => setItem(i, { valence: Number(e.target.value) })}
            />
            <span className="ab-muted ab-small scale-value">
              {(Number(item.valence) || 0).toFixed(1)}
            </span>
            <span className="ab-muted ab-small scale-label">强弱</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.1}
              className="emotion-slider"
              value={Number(item.arousal) || 0}
              disabled={disabled}
              onChange={(e) => setItem(i, { arousal: Number(e.target.value) })}
            />
            <span className="ab-muted ab-small scale-value">
              {(Number(item.arousal) || 0).toFixed(1)}
            </span>
          </div>
          <div className="ab-flex emotion-key">
            <span className="ab-muted ab-small key-label">键名</span>
            <FieldControl
              className="ab-input sm key-input"
              value={item.key || ''}
              maxLength={24}
              title="模型对齐用：小写字母开头，1~24 位（a-z 0-9 _ -）"
              disabled={disabled}
              onChange={(e) => {
                const key = String(e.target.value || '').trim()
                if (!EMOTION_KEY_RE.test(key)) return
                if (list.some((other, j) => j !== i && other.key === key)) return
                setItem(i, { key })
              }}
            />
            <span className="ab-muted ab-small">（模型对齐用，一般不用改）</span>
          </div>
        </div>
      ))}
      <div className="ab-flex editor-actions">
        <Btn small disabled={disabled || list.length >= MAX_EMOTIONS} onClick={add}>
          ＋ 添加一项
        </Btn>
        <Btn
          small
          kind="ghost"
          disabled={disabled}
          onClick={() => onChange(EMOTION_DEFAULTS.map((item) => ({ ...item })))}
        >
          恢复默认情绪
        </Btn>
      </div>
    </div>
  )
}

function Mood({ st, draft, setDraft }) {
  const f = useField(draft, setDraft)

  const moodEnabled = modOn(st, 'mood')
  const [fetchedMoodBots, setFetchedMoodBots] = useState(null)
  const [selectedBotKey, setSelectedBotKey] = useState(readStoredMoodBotKey)

  useEffect(() => {
    if (!moodEnabled) return
    let alive = true
    get('/mood/bots')
      .then((res) => {
        if (alive && res?.ok && Array.isArray(res.bots)) setFetchedMoodBots(res.bots)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [moodEnabled, st.connections, st.mood, st.moodBots])

  if (!moodEnabled) return <ModOff name="心情" />
  const botRows = buildBotMoodRows(st, draft, fetchedMoodBots)
  const selectedBot = botRows.find((row) => row.key === selectedBotKey) || botRows[0] || null
  const chooseBot = (key: string) => {
    setSelectedBotKey(key)
    writeStoredMoodBotKey(key)
  }

  const botSelectorCard =
    !botRows.length || !selectedBot ? null : (
      <Card title="查看机器人心情" className="ab-mood-bot-card">
        <Seg
          tabs={{ label: '选择要查看心情的机器人' }}
          value={selectedBot.key}
          onChange={chooseBot}
          options={botRows.map(row => ({
            value: row.key,
            label: [row.displayName, row.platformText, row.displayId, row.statusText, '心情值 ' + row.mood.value].join(' · '),
          }))}
          cards={(_, index) => {
            const row = botRows[index]
            return <>
              <AccountFace row={row} />
              <span className="ab-mood-bot-chip-text">
                <b title={row.displayName}>{row.displayName}</b>
                <small title={row.platformText + ' · ' + row.displayId}>{row.platformText + ' · ' + row.displayId}</small>
              </span>
              <span className="ab-mood-bot-score">{row.mood.value}</span>
            </>
          }}
        />
        <div className="ab-mood-bot-context">
          <span>
            当前机器人：<b>{selectedBot.displayName}</b>
            <small className="ab-muted">
              {'（' + selectedBot.platformText + ' · ' + selectedBot.displayId + '）'}
            </small>
          </span>
          <span>
            当前人格：<b>{selectedBot.personaName}</b>
          </span>
          <span className="ab-muted ab-small">{selectedBot.statusText}</span>
        </div>
        {selectedBot.sharedPersonaPeers.length > 0 ? (
          <div className="ab-note ab-mood-shared-note" role="status">
            {'与 ' +
              selectedBot.sharedPersonaPeers.map((peer) => peer.displayName).join('、') +
              ' 共用人格「' +
              selectedBot.personaName +
              '」。心情随人格共享，原因和历史仅在各自账号保留。'}
          </div>
        ) : null}
      </Card>
    )

  const emotionSource = selectedBot ? selectedBot.mood : st.mood?.affect || st.mood || {}
  const affect = selectedBot ? selectedBot.mood.affect : st.mood?.affect
  const emotionItems = Array.isArray(emotionSource.emotionsItems) ? emotionSource.emotionsItems : []
  const topEmotion = emotionSource.emotionTop || null
  const active = emotionItems.filter((item) => item.value >= 0.02).sort((a, b) => b.value - a.value)
  const indicators = [
    ['精力', affect?.energy],
    ['压力', affect?.pressure],
    ['活跃度', affect?.activation],
    ['满足感', affect?.satisfaction],
  ].filter(([, value]) => Number.isFinite(value))
  const emotionCard = (
    <Card title="此刻的情绪" desc="只显示当前有明显感受的情绪。每种强度独立计算，可以同时出现。">
      {topEmotion ? (
        <div className="ab-small summary">
          <b>{(topEmotion.icon || '💭') + ' ' + topEmotion.label}</b>
          <span className="ab-muted">{' · 现在最明显'}</span>
        </div>
      ) : (
        <div className="ab-small ab-muted summary">现在没什么明显的情绪（平平常常）。</div>
      )}
      {active.map((item) => (
        <div
          key={item.key}
          className="ab-flex emotion-score"
        >
          <span className="ab-small meter-label">
            {(item.icon || '💭') + (item.label || item.key)}
          </span>
          <div className="ab-mood meter-fill">
            <i style={{ width: Math.round((item.value || 0) * 100) + '%' }} />
          </div>
          <span className="ab-muted ab-small scale-value">
            {Math.round((item.value || 0) * 100) + '%'}
          </span>
        </div>
      ))}
      <Card
        title="自定义情绪"
        collapsible
        defaultOpen={false}
        className="ab-fold-sub"
        desc="情绪名称也用于主动私聊的话题选择。"
      >
        <EmotionEditor
          value={
            draft.mood && Array.isArray(draft.mood.emotions) && draft.mood.emotions.length
              ? draft.mood.emotions
              : EMOTION_DEFAULTS
          }
          onChange={(list) => setDraft(setPath(draft, 'mood.emotions', list))}
        />
      </Card>
    </Card>
  )
  const moodCard = (
    <Card
      title="心情状态"
      desc="聊天会影响心情，工作会消耗精力。休息后各项状态会逐渐恢复。"
    >
      <div className="ab-flex summary">
        <b>{emotionSource.label || '平平常常'}</b>
        <span className="ab-muted">{(emotionSource.value ?? 60) + ' / 100'}</span>
        {emotionSource.reason ? (
          <span className="ab-muted ab-small">
            {selectedBot?.sharedPersonaPeers.length ? '· 本账号最近的感受 ' : '· 因为'}
            {emotionSource.reason}
          </span>
        ) : null}
      </div>
      <div className="ab-mood">
        <i style={{ width: Math.max(4, emotionSource.value ?? 60) + '%' }} />
      </div>
      {indicators.length > 0 && (
        <dl className="affect-stats">
          {indicators.map(([label, value]) => (
            <div key={label}>
              <dt className="ab-muted ab-small">{label}</dt>
              <dd>{Math.round(Number(value))}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="ab-mood-options">
        <Row label="多久回到平常" hint="每过这段时间，心情与平常值的差距缩小一半。情绪强度也会减半。">
          {f.range('mood.halfLifeHours', 0.5, 24, 0.5, (v) => v + ' 小时')}
        </Row>
        <Row label="平常是多少" hint="没有新互动时，心情值会逐渐回到这里。默认 60。">
          {f.range('mood.base', 10, 90, 1, (v) => v + ' / 100')}
        </Row>
      </div>
      <MoodHistory bot={selectedBot} />
    </Card>
  )

  return (
    <div className="ab-grid ab-mood-panel">
      <style>{css}</style>
      {botSelectorCard}
      {moodCard}
      {emotionCard}
    </div>
  )
}

export { EMOTION_DEFAULTS, EMOTION_KEY_RE, EmotionEditor, Mood }
