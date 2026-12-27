import * as React from 'react'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { setPath } from '../../../../client/core/ui/format.ts'
import { Btn, Row } from '../../../../client/core/ui/ui.ts'

export function GroupFields({ f, draft }) {
  return <>
    <Row label="没人叫时主动插话" hint="没人叫它、也没在聊天时，偶尔加入话题。">
      {f.sw('group.proactiveEnabled', {
        on: draft.group.proactiveEnabled !== false,
        title: '没人叫时主动插话',
      })}
    </Row>
    <Row label="聊起来后继续回应" hint="根据参与者、引用和当前对话续接；等某人发图或回答时也会留意。">
      {f.sw('group.engagedEnabled', {
        on:
          typeof draft.group.engagedEnabled === 'boolean'
            ? draft.group.engagedEnabled
            : draft.group.interjectChance > 0,
        title: '聊起来后继续回应',
      })}
    </Row>
    <Row label="主动接话概率" hint="群里出现新的公开话题时，按此概率交给主模型决定是否参与。">
      {f.percent('group.interjectChance')}
    </Row>
    <Row
      label="最多连续接话几次"
      hint="聊起来后，没有人再次叫它时，最多继续回应几次。0 表示不继续接话。"
    >
      {f.range('group.engagedMax', 0, 10, 1, (v) => v + ' 次')}
    </Row>
  </>
}

export function TriggerFields({ f, draft, setDraft }) {
  return <>
    {[
      ['private', '私聊消息'],
      ['mention', '群里 @ 机器人'],
      ['quote', '群里引用机器人'],
      [
        'name',
        '群里叫人格卡唤醒词',
        '使用当前分组命中的人格卡唤醒词。未配置唤醒词时不按名字触发。',
      ],
      ['forwardName', '转发记录也能按名字唤醒', '需开启人格卡唤醒词。关闭后，转发消息只检查发送者的附言。'],
      ['poke', '戳一戳机器人'],
    ].map(([key, label, hint]) => (
      <Row key={key} label={label} hint={hint}>
        {f.sw('chat.triggers.' + key, {
          on: draft.chat?.triggers?.[key] ?? true,
          title: label,
        })}
      </Row>
    ))}
    <Row label="@ 了别人时忽略名字唤醒" hint="同时提到唤醒词并 @ 别人时，按普通群消息处理。">
      {f.sw('group.ignoreAtOthers')}
    </Row>
    <Row
      label="每小时必回上限"
      hint="一个群里一小时内因被 @、引用、叫名字而必回的次数最多这么多，超过就不回（主人说话不受限，也不计入）；小时一过自动恢复。0 = 不限"
    >
      {f.range('group.mustMaxPerHour', 0, 100, 5, (v) => (v === 0 ? '不限' : v + ' 次'))}
    </Row>
    <Row label="免打扰" hint="开启时段内，群里只有主人的消息能触发回复。">
      <div className="ab-quiet-period">
        <div className="ab-time-pair">
          <FieldControl
            className="ab-input"
            type="time"
            aria-label="免打扰开始时间"
            value={draft.group.guestQuietFrom || ''}
            data-empty={!draft.group.guestQuietFrom || undefined}
            onChange={(e) => setDraft(setPath(draft, 'group.guestQuietFrom', e.target.value || null))}
          />
          <span className="ab-muted ab-small">至</span>
          <FieldControl
            className="ab-input"
            type="time"
            aria-label="免打扰结束时间"
            value={draft.group.guestQuietTo || ''}
            data-empty={!draft.group.guestQuietTo || undefined}
            onChange={(e) => setDraft(setPath(draft, 'group.guestQuietTo', e.target.value || null))}
          />
        </div>
        <div className="ab-quiet-status">
          <span className="ab-muted ab-small">
            {draft.group.guestQuietFrom && draft.group.guestQuietTo && draft.group.guestQuietFrom !== draft.group.guestQuietTo ? '已启用' : '未启用'}
          </span>
          <Btn
            small
            disabled={!draft.group.guestQuietFrom && !draft.group.guestQuietTo}
            onClick={() =>
              setDraft(
                setPath(setPath(draft, 'group.guestQuietFrom', null), 'group.guestQuietTo', null),
              )
            }
          >
            清空时段
          </Btn>
        </div>
      </div>
    </Row>
  </>
}

export function MessageFields({ f, draft, waitChoice = null }) {
  return <>
    <Row label="私聊回复前等待" hint="默认跟随语速，从基础停顿开始，按对方近期连发间隔逐渐调整。选择立即提交会跳过等待和完整度判断。">
      {waitChoice ?? f.select('chat.inputWait.mode', [
        { value: 'adaptive', label: '跟随语速' },
        { value: 'fixed', label: '固定等待' },
        { value: 'off', label: '立即提交' },
      ])}
    </Row>
    {draft.chat?.inputWait?.mode !== 'off' && <>
      <Row label="基础停顿" hint="默认 5 秒。跟随语速时在 1～15 秒内调整。">
        {f.range('chat.inputWait.quietSec', 1, 15, 0.5, (v) => v + ' 秒')}
      </Row>
      <Row label="话没说完时等待" hint="从最后一条消息算起，不与基础停顿叠加。低于基础停顿时按基础停顿计算。">
        {f.range('chat.inputWait.incompleteSec', 1, 30, 0.5, (v) => v + ' 秒')}
      </Row>
      <Row label="完整度阈值" hint="低于此分数时多等一会儿。引子、连续短句和缺少说明的转发也会多等。">
        {f.num('chat.inputWait.threshold', { min: 0, max: 1, step: 0.05 })}
      </Row>
    </>}
    <Row label="整轮合并最长等待" hint="群聊和私聊共用的上限。从本轮第一条消息开始计时，连续补充也不会超过这个上限。">
      {f.range('chat.maxInputWaitSec', 30, 90, 1, (v) => v + ' 秒')}
    </Row>
    <Row
      label="相邻步骤去重阈值"
      hint="按步骤发送时比较前后两步正文的字面相似度。达到阈值就保留后一步。默认 0.45，越高越少合并，设为 1 仅去掉完全重复的内容。"
    >
      {f.num('chat.dupSimilarity', { min: 0, max: 1, step: 0.05 })}
    </Row>
  </>
}

export function rhythmFields({ f, draft, setDraft }) {
  return [
    <Row key="cd" label="两次主动插话的间隔">
      {f.range('group.cooldownSec', 0, 600, 10, (v) => v + ' 秒')}
    </Row>,
    <Row key="mph" label="每小时最多主动插话">
      {f.range('group.maxPerHour', 0, 30, 1, (v) => v + ' 次')}
    </Row>,
    <Row
      key="qh"
      className="ab-field-pair"
      label="不主动说话的时段"
      hint="暂停主动插话和继续接话；被 @ 等仍按规则回复，模块不受影响。起止相同表示不限制。"
    >
      <FieldControl
        className="ab-input sm"
        aria-label="不主动说话的开始小时"
        type="number"
        min={0}
        max={23}
        value={draft.group.quietHours[0]}
        onChange={(e) =>
          setDraft(
            setPath(draft, 'group.quietHours', [
              Number(e.target.value),
              draft.group.quietHours[1],
            ]),
          )
        }
      />
      <span className="ab-muted">点 到</span>
      <FieldControl
        className="ab-input sm"
        aria-label="恢复主动说话的小时"
        type="number"
        min={0}
        max={23}
        value={draft.group.quietHours[1]}
        onChange={(e) =>
          setDraft(
            setPath(draft, 'group.quietHours', [
              draft.group.quietHours[0],
              Number(e.target.value),
            ]),
          )
        }
      />
      <span className="ab-muted">点</span>
    </Row>,
    <Row key="bm" label="短时间内最多回复">
      {f.range('group.burstMax', 1, 20, 1, (v) => v + ' 次')}
    </Row>,
    <Row key="bw" label="回复次数统计时长">
      {f.range('group.burstWindowSec', 30, 600, 30, (v) => Math.round(v / 6) / 10 + ' 分钟')}
    </Row>,
  ]
}

export function detailFields(f) {
  return [
    <Row
      key="sh"
      label="新会话先补看聊天记录"
      hint="新会话第一次回复前，先读取这个聊天的近期记录。默认开启。"
    >
      {f.sw('chat.seedHistory')}
    </Row>,
    <Row
      key="tt"
      label="一轮最多等多久（分钟）"
      hint="模型或工具卡住时，超过这么多分钟就强制放开，后面的消息正常开新一轮；不然会一直哑着。填 0 不兜底。默认 30"
    >
      {f.num('chat.turnTimeoutMinutes', { min: 0, max: 180 })}
    </Row>,
  ]
}
