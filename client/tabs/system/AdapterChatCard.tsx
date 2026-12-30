import React, { useState } from '../../core/ui/react.ts'
import { Disclosure } from '../../openaffectui/ui/Disclosure'
import { Surface } from '../../openaffectui/ui/Surface'
import { Btn, Card, FieldDefaults, FieldSaved, Row, Select, useField } from '../../core/ui/ui.ts'
import { PersonaChoice } from '../../core/ui/PersonaChoice.tsx'
import { ScopedModelFields } from '../../../packages/modules/llm/web/Panel.tsx'
import { GroupFields, TriggerFields, MessageFields, rhythmFields, detailFields } from '../../../packages/modules/chat/web/ReplyFields.tsx'
import { RoomReplySettings, SharedMediaSettings } from '../../../packages/modules/chat/web/Panel.tsx'
import styles from '../../../packages/modules/chat/web/panel.css'
import { adapterChatPatch, type AdapterChat } from '../../../src/core/config/adapter-chat.ts'
import { replyChanges, replyDraft, splitReplies } from './adapter-reply-draft.ts'

const inherit = '跟随分组或全局设置'

function reset(custom, onClick) {
  return custom
    ? <Btn small onClick={onClick}>恢复继承</Btn>
    : <small className="ab-muted">{inherit}</small>
}

export function AdapterChatCard({ instance, personas, draft, setDraft, initialOpen, saved, account, platforms }) {
  const [open, setOpen] = useState(initialOpen)
  return (
    <Surface id="ab-adapter-chat" tabIndex={-1} className="ab-card">
      <Disclosure inline className="ab-adapter-dialogue" open={open} onOpenChange={setOpen}
        title={<strong>对话与回复（4 项）</strong>}>
        <div className="ab-adapter-dialogue-sections">
          <DialogueSections account={account} platforms={platforms} instance={instance} personas={personas} draft={draft}
            setDraft={setDraft} initialOpen={initialOpen} saved={saved} />
        </div>
      </Disclosure>
    </Surface>
  )
}

function DialogueSections({ account, platforms, instance, personas, draft, setDraft, initialOpen, saved }) {
  const values: AdapterChat = draft.adapterChat?.[instance] ?? {}
  const change = (patch: Partial<AdapterChat>) => setDraft(prev => {
    const adapterChat = { ...prev.adapterChat }
    const { chat, group, ...settings } = { ...adapterChat[instance], ...patch }
    const next = adapterChatPatch(settings)
    if (group && Object.keys(group).length) next.group = group
    if (chat && Object.keys(chat).length) next.chat = chat
    if (Object.keys(next).length) adapterChat[instance] = next
    else delete adapterChat[instance]
    return { ...prev, adapterChat }
  })
  const persona = (cfg, id) => personas?.find(card => card.id === (id || cfg.persona?.current))
  const card = persona(draft, values.personaId)
  const base = replyDraft(draft, card)
  const current = replyDraft(draft, card, values)
  const previous = saved?.adapterChat?.[instance]
  const baseline = replyDraft(saved || draft, persona(saved || draft, previous?.personaId), previous)
  const update = next => change(replyChanges(base, current, next, values))
  const f = useField(current, update)
  const fields = { f, draft: current, setDraft: update }
  const { group, triggers, calls, messages } = splitReplies(values)
  const waitChoice = <Select<NonNullable<AdapterChat['waitMode']> | ''> ariaLabel="私聊回复前等待"
    value={values.waitMode ?? ''}
    options={[{ value: '', label: inherit }, { value: 'adaptive', label: '跟随语速' },
      { value: 'fixed', label: '固定等待' }, { value: 'off', label: '立即提交' }]}
    onChange={mode => change({ waitMode: mode || undefined })} />

  return <>
    <Card title="对话设置" collapsible defaultOpen={initialOpen}
      desc="仅对这份适配器生效。保存后从下一轮对话开始使用，会话中单独指定的模型仍然优先。"
      right={reset(values.model || values.personaId || values.timeContext !== undefined,
        () => change({ model: undefined, personaId: undefined, timeContext: undefined }))}>
      <ScopedModelFields scope="适配器" inherit={inherit} values={values.model ?? {}}
        change={patch => change({ model: { ...values.model, ...patch } })} />
      <PersonaChoice cards={personas} value={values.personaId} inherit={inherit}
        onChange={personaId => change({ personaId })} />
      <Row label="提供当前时间" hint="每轮对话向模型提供本机时间。">
        <Select ariaLabel="提供当前时间" value={values.timeContext === undefined ? '' : String(values.timeContext)}
          options={[{ value: '', label: inherit }, { value: 'true', label: '开启' }, { value: 'false', label: '关闭' }]}
          onChange={value => change({ timeContext: value === '' ? undefined : value === 'true' })} />
      </Row>
      <Card title="单个会话" collapsible defaultOpen={false} className="ab-fold-sub"
        desc="按平台和会话保存，同平台的机器人共享。只覆盖单独修改的项目。">
        <RoomReplySettings draft={draft} setDraft={setDraft} current={current}
          platform={account?.platform || (platforms?.length === 1 && platforms[0] !== '*' ? platforms[0] : '')}
          botId={account?.id || ''} />
      </Card>
    </Card>
    <style>{styles}</style>
    <FieldDefaults.Provider value={base}>
      <FieldSaved.Provider value={baseline}>
        <Card title="回复触发" collapsible defaultOpen={false}
          desc="仅影响当前机器人允许聊天的会话。单个会话有独立设置时，优先使用该会话的规则。"
          right={reset(calls || Object.keys(triggers).length, () => change({ group, chat: messages }))}>
          <TriggerFields {...fields} />
        </Card>
        <Card title="群聊接话" collapsible defaultOpen={false}
          desc="控制机器人何时主动加入群聊，以及聊起来后还能继续接话多少次。"
          right={reset(Object.keys(group).length, () => change({ group: triggers }))}>
          <GroupFields {...fields} />
          <Row label="最少群消息数（条）" hint="统计时段内达到这个条数后，才考虑主动加入一般闲聊。未修改时跟随人格。">
            {f.num('group.minRecentMessages', { min: 0, max: 9999 })}
          </Row>
          <Row label="群消息统计时段（秒）" hint="从当前消息往前统计。未修改时跟随人格。">
            {f.num('group.activeWindowSec', { min: 30, max: 86400 })}
          </Row>
          {rhythmFields(fields)}
        </Card>
        <Card title="消息处理" collapsible defaultOpen={false}
          desc="私聊可以等待对方说完再回复。群聊会自动参考发言节奏，两者共用整轮合并的等待上限。"
          right={reset(values.waitMode || Object.keys(messages).length,
            () => change({ waitMode: undefined, chat: calls ? { triggers: calls } : undefined }))}>
          <MessageFields {...fields} waitChoice={waitChoice} />
          {detailFields(f)}
          <Card title="文件与媒体（全局）" collapsible defaultOpen={false} className="ab-fold-sub"
            desc="以下限制和缓存设置对所有适配器生效。">
            <FieldSaved.Provider value={saved}>
              <SharedMediaSettings draft={draft} setDraft={setDraft} />
            </FieldSaved.Provider>
          </Card>
        </Card>
      </FieldSaved.Provider>
    </FieldDefaults.Provider>
  </>
}
