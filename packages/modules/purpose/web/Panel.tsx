import styles from './panel.css'
import { onlineOwnerTargets } from '../../../../src/core/bot/owner-targets.ts'
import {
  accountSettings,
  privateContacts,
  proactiveAccountKey,
} from '../../../../src/chat/proactive-settings.ts'
import { ownerChoices } from '../../../../client/core/ui/bot-account.ts'
import { modOn } from '../../../../client/core/nav.ts'
import React, { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { get, post } from '../../../../client/core/api/api.ts'
import {
  Btn,
  Card,
  FieldSaved,
  Row,
  MultiSelect,
  Select,
  useField,
} from '../../../../client/core/ui/ui.ts'
import { PACING_PRESETS, PurposeStatus } from './Activity.tsx'

export function SpeakUp({ st, draft, setDraft, toast }) {
  const more = (title, items) =>
    items.length ? (
      <Card
        title={(title || '更多设置') + '（' + items.length + ' 项）'}
        collapsible
        defaultOpen
        className="ab-fold-sub"
      >
        {items}
      </Card>
    ) : null
  const [closedReminders, setClosedReminders] = useState(() => new Set())
  const [selected, setSelected] = useState('')
  const [detail, setDetail] = useState(null)
  const targets = onlineOwnerTargets(draft.owners || [], st.connections || [])
  const choices = ownerChoices(targets, st.connections || [])
  const key = choices.some((option) => option.value === selected) ? selected : ''
  const target = key ? JSON.parse(key) : undefined
  const accountKey = target && proactiveAccountKey(target)
  const settings = target && accountSettings(draft, target)
  const savedRoot = React.useContext(FieldSaved) as Record<string, any>
  const savedSettings = target ? accountSettings(st.config, target) : undefined
  function change(settings) {
    if (!accountKey) return
    setDraft({
      ...draft,
      speakUp: {
        ...draft.speakUp,
        accounts: { ...draft.speakUp?.accounts, [accountKey]: settings },
      },
    })
  }
  const f = useField({ speakUp: settings || {} }, (patch) => change(patch.speakUp))
  const contacts = target
    ? privateContacts(draft.inboundAccess, target).filter(
        (id) =>
          !targets.some(
            (t) => t.platform === target.platform && t.botId === target.botId && t.id === id,
          ),
      )
    : []
  useEffect(() => {
    let active = true
    if (key)
      get('/panel/purpose/status?target=' + encodeURIComponent(key))
        .then((r) => {
          if (active && r.ok) setDetail({ key, purpose: r.purpose })
        })
        .catch(() => {})
    return () => {
      active = false
    }
  }, [key, st])
  const current = detail?.key === key ? detail.purpose : null
  const reminders = [
    ...(current?.reminders || []).map((r) => ({
      ...r,
      category: r.repeat === 'daily' ? '每天' : r.repeat === 'weekly' ? '每周' : '预约提醒',
      closePath: '/purpose/reminder/close',
    })),
    ...(current?.intentions || []).map((r) => ({
      ...r,
      category: r.mode === 'remind' ? '已答应提醒' : r.mode === 'supervise' ? '监督跟进' : '待复看念头',
      closePath: '/purpose/intention/close',
    })),
  ]
    .sort((a, b) => a.at - b.at)
    .filter((r) => !closedReminders.has(JSON.stringify([key, r.id])))
  const closeReminder = async ({ id, closePath }) => {
    const r = await post(closePath, { id, target }).catch(() => ({
      ok: false,
      message: '关闭失败',
    }))
    toast(r.message, r.ok === false ? 'err' : 'ok')
    if (r.ok) setClosedReminders((prev) => new Set(prev).add(JSON.stringify([key, id])))
  }
  const scopedSaved = target ? { ...savedRoot, speakUp: savedSettings } : savedRoot
  return (
    <FieldSaved.Provider value={scopedSaved}>
      <div className="ab-grid ab-purpose-panel">
        <style>{styles}</style>
        <Card title="联系主人的机器人">
          <Select
            ariaLabel="联系主人的机器人"
            showIdentity
            value={key}
            width="min(100%, 32rem)"
            onChange={setSelected}
            placeholder={choices.length ? '选择机器人与主人账号' : '暂无可联系主人的在线机器人'}
            disabled={!choices.length}
            options={choices}
          />
          <div className="ab-flex" style={{ marginTop: 12, gap: 10, flexWrap: 'wrap' }}>
            <span className="ab-muted ab-small">
              {current
                ? '今天已尝试主动搭话 ' + current.count + ' 次'
                : key
                  ? '正在读取会话'
                  : choices.length ? '请选择机器人和主人' : '请先在全局设置中绑定已接入的机器人和主人。'}
            </span>
            <Btn
              small
              disabled={!target || !st.purpose?.available || !settings.enabled}
              onClick={async () => {
                const r = await post('/panel/purpose/run', { target })
                toast(r.message, r.ok ? 'ok' : 'err')
              }}
            >
              现在就让ta来找我
            </Btn>
          </div>
        </Card>
        {target && (
          <Card
            title="联系节奏"
            className="ab-proactive-timing"
            desc="以下设置仅用于所选机器人。可套用一种节奏，再微调时间。"
          >
            <Row label="允许此账号主动私聊">{f.sw('speakUp.enabled')}</Row>
            <Row label="联系节奏预设">
              <Select
                ariaLabel="联系节奏预设"
                value={
                  PACING_PRESETS.find(({ label, ...values }) =>
                    Object.entries(values).every(([k, v]) => settings[k] === v),
                  )?.label || ''
                }
                options={[
                  { value: '', label: '自定义节奏', disabled: true },
                  ...PACING_PRESETS.map((p) => ({
                    value: p.label,
                    label: p.label,
                    desc: '空闲 ' + p.idleMinutes + ' 分钟 · 每日 ' + p.maxPerDay + ' 次',
                  })),
                ]}
                onChange={(name) => {
                  const preset = PACING_PRESETS.find((p) => p.label === name)
                  if (preset) {
                    const { label, ...values } = preset
                    change({ ...settings, ...values })
                  }
                }}
              />
            </Row>
            <Row label="建议间隔（分钟）" hint="距离上次聊天不足这个时间时，会提醒模型尽量不要打扰你，由模型决定是否开口。">
              {f.num('speakUp.idleMinutes', { min: 0, max: 1440 })}
            </Row>
            <Row label="两次之间隔（分钟）" hint="在这个范围里随机">
              <span className="ab-quantity">
                {f.num('speakUp.minIntervalMinutes', { min: 5 })}
              </span>
              至
              <span className="ab-quantity">
                {f.num('speakUp.maxIntervalMinutes', { min: 5 })}
              </span>
            </Row>
            <Row
              label="每天最多（次）"
              hint="每位联系人单独计算尝试次数，填 0 表示不限。今天已聊过时，机器人会根据人格决定是否继续联系。"
            >
              {f.num('speakUp.maxPerDay', { min: 0, max: 20 })}
            </Row>
            <Row
              label="允许联系的时段（小时）"
              hint="24 点表示午夜。起止相同表示全天都可以联系。小闹钟按约定时间触发。"
            >
              <span className="ab-quantity">
                {f.num('speakUp.awakeFrom', { min: 0, max: 23 })}
              </span>
              至
              <span className="ab-quantity">{f.num('speakUp.awakeTo', { min: 1, max: 24 })}</span>
            </Row>
          </Card>
        )}
        {target && (
          <Card title="话题选择" collapsible defaultOpen>
            <Row label="启动后等待（分钟）" hint="首次安排主动私聊前的等待时间。">
              {f.num('speakUp.initialDelayMinutes', { min: 1, max: 720 })}
            </Row>
            <Row label="最少素材数">{f.num('speakUp.minMaterials', { min: 0, max: 20 })}</Row>
            <Row label="候选话题数">{f.num('speakUp.maxCandidates', { min: 3, max: 10 })}</Row>
          </Card>
        )}
        {target && (
          <Card title="找谁" desc="主人以外，还可以主动联系这个机器人私聊白名单中的用户。">
            {contacts.length ? (
              <MultiSelect
                ariaLabel="主动联系的用户"
                value={settings.allow}
                options={contacts.map((id) => ({ value: id, label: id }))}
                onChange={(allow) => change({ ...settings, allow })}
              />
            ) : (
              <span className="ab-muted">暂无可选联系人。请先在私聊白名单添加具体用户。</span>
            )}
          </Card>
        )}
        {target && (
          <Card
            title="预约与自主计划"
            desc="预约、周期问候和自主计划到点后，模型结合人格和最近的聊天决定是否发送。宽泛的提醒允许在聊天中提前完成，监督会根据最新进展跟进，最多发送三次。"
          >
            <Row
              label="启用预约与自主计划"
              hint="明确预约会提示模型优先履约。近期聊过、尚未回复等情况仅作为建议。"
            >
              {f.sw('speakUp.reminderEnabled')}
            </Row>
            <Row
              label="轻声追问"
              hint="机器人问了你一句，15～40 分钟内未收到回复时，可以在这个私聊追问一次。"
            >
              {f.sw('speakUp.nudge')}
            </Row>
            <Row label="最多保留（条）" hint="每类各自的待办上限，最多 10 条">
              {f.num('speakUp.reminderLimit', { min: 1, max: 10 })}
            </Row>
            {more('更多设置', [
              <Row
                key="rr"
                label="触发失败时保留提醒"
                hint="普通预约每 5 分钟重试，最多保留 15 分钟。提醒或监督失败后分别隔 5、10 分钟重试，最多两次，不超过截止时间。关闭后失败即停止。"
              >
                {f.sw('speakUp.reminderRetry')}
              </Row>,
            ])}
            {reminders.length ? (
              <div style={{ marginTop: 10 }}>
                {reminders.map((r) => (
                  <div
                    key={r.id}
                    className="ab-flex"
                    style={{
                      alignItems: 'flex-start',
                      gap: 12,
                      padding: '9px 0',
                      borderTop: '1px solid var(--ab-line)',
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <b>{r.atText}</b> · {r.category}
                      <div
                        className="ab-small"
                        style={{ marginTop: 3, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                      >
                        {r.note}
                        {r.completeWhen && <div>结束条件 · {r.completeWhen}</div>}
                        {r.mode && <div>下次复查 · {new Date(r.nextAt).toLocaleString()} · 已提醒 {r.deliveries || 0} 次</div>}
                      </div>
                    </div>
                    <Btn small kind="ghost" onClick={() => closeReminder(r)}>
                      关闭
                    </Btn>
                  </div>
                ))}
              </div>
            ) : (
              <div className="ab-muted ab-small" style={{ marginTop: 10 }}>
                当前没有预约或待复看的念头。
              </div>
            )}
          </Card>
        )}
        {target && st.purpose?.available && (
          <PurposeStatus key={key} target={target} toast={toast} showMood={modOn(st, 'mood')} />
        )}
      </div>
    </FieldSaved.Provider>
  )
}
