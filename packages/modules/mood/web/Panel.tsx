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

const EMOTION_DEFAULTS = [
  { key: 'happy', label: '开心', icon: '😄', valence: 0.8, arousal: 0.8 },
  { key: 'warm', label: '亲近', icon: '🥰', valence: 0.7, arousal: 0.4 },
  { key: 'calm', label: '平静', icon: '😊', valence: 0.1, arousal: 0.3 },
  { key: 'down', label: '低落', icon: '😔', valence: -0.6, arousal: 0.25 },
  { key: 'annoyed', label: '烦躁', icon: '😠', valence: -0.7, arousal: 0.75 },
]

const EMOTION_KEY_RE = /^[a-z][a-z0-9_-]{0,23}$/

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
        label: '新心情',
        icon: '💭',
        valence: 0.2,
        arousal: 0.5,
      },
    ])
  }
  return (
    <div>
      <div className="ab-small ab-muted summary">
        这些就是她「能有的情绪」。删掉某项后她不会再出现这种心情；改名字只影响显示与措辞，不影响已经记下的数据。正负（-1
        难过 ~ +1 开心）和强弱（0 平淡 ~ 1 强烈）决定怎么说这句话。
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
        <Btn small disabled={disabled || list.length >= 24} onClick={add}>
          ＋ 添加一项
        </Btn>
        <Btn
          small
          kind="ghost"
          disabled={disabled}
          onClick={() => onChange(EMOTION_DEFAULTS.map((item) => ({ ...item })))}
        >
          恢复出厂五项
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
              '」：人格相同，但心情数据独立。'}
          </div>
        ) : null}
      </Card>
    )

  const emotionSource = selectedBot ? selectedBot.mood : st.mood || {}
  const emotionItems = Array.isArray(emotionSource.emotionsItems) ? emotionSource.emotionsItems : []
  const topEmotion = emotionSource.emotionTop || null
  const emotionCard = (
    <Card
      title="此刻的情绪"
      desc="每种心情现在的强弱；会随时间淡去（下面「多久回到平常」就是它的半衰期），最近发生的事最明显。这一栏和上面的心情数值是同一份状态：数值是她整体高不高兴，这些是她具体在为什么情绪起伏。"
    >
      {topEmotion ? (
        <div className="ab-small summary">
          <b>{(topEmotion.icon || '💭') + ' ' + topEmotion.label}</b>
          <span className="ab-muted">{' · 现在最明显'}</span>
        </div>
      ) : (
        <div className="ab-small ab-muted summary">现在没什么明显的情绪（平平常常）。</div>
      )}
      {emotionItems.map((item) => (
        <div
          key={item.key}
          className="ab-flex emotion-score"
          data-faint={(item.value || 0) <= 0.02 || undefined}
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
        title="心情项"
        collapsible
        className="ab-fold-sub"
        desc="她有哪些情绪、各叫什么、偏正还是偏负、强还是弱。目的引擎判素材情绪、提示词里的措辞强弱，都按这张表走。"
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
      title="心情"
      desc="由对话主模型在回复末尾自动附带内部 <mood ... /> 标签实时更新一维心情分与五个主情绪态（零额外回合、不发给对方），随时间按半衰期慢慢回到平常。心情好时话多、更爱发表情和语音；低落或烦躁时话少、回得慢。"
    >
      <div className="ab-flex summary">
        <b>{emotionSource.label || '平平常常'}</b>
        <span className="ab-muted">{(emotionSource.value ?? 60) + ' / 100'}</span>
        {emotionSource.reason ? (
          <span className="ab-muted ab-small">{'· 因为' + emotionSource.reason}</span>
        ) : null}
      </div>
      <div className="ab-mood">
        <i style={{ width: Math.max(4, emotionSource.value ?? 60) + '%' }} />
      </div>
      <div className="ab-mood-options">
        <Row label="多久回到平常" hint="半衰期，心情数值和下面每种情绪都用它">
          {f.range('mood.halfLifeHours', 0.5, 24, 0.5, (v) => v + ' 小时')}
        </Row>
        <Row label="平常是多少" hint="基线：没人说话时心情会慢慢往这个值靠（默认 60）">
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
