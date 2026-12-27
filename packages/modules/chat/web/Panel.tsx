import * as React from 'react'
import { GroupFields, TriggerFields, MessageFields, rhythmFields, detailFields } from './ReplyFields.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { useState } from 'react'
import styles from './panel.css'
import {
  chatSettingsKey,
  roomSettings,
  roomSettingsDiff,
} from '../../../../src/chat/policy/room-settings.ts'
import { useConversations } from '../../../../client/core/ui/use-conversations.ts'
import { Btn, Card, Row, Seg, Select, useField } from '../../../../client/core/ui/ui.ts'

function Group({ draft, setDraft, st }) {
  const [section, setSection] = useState('all')
  const platforms = [
    ...new Set<string>([
      'sandbox',
      ...(st.connections || []).map((row) => row.platform).filter(Boolean),
    ]),
  ]
  const [platform, setPlatform] = useState('sandbox')
  const [channel, setChannel] = useState('')
  const [editing, setEditing] = useState('')
  const directory = useConversations(section === 'single' ? platform : '')
  const options = directory.rows.map(row => ({
    value: chatSettingsKey({ platform, type: row.kind, id: row.id }),
    label: row.name || row.id,
    desc: (row.kind === 'private' ? '私聊' : row.kind === 'channel' ? '频道' : '群聊') + ' · ' + row.id,
  }))
  const key = options.some(o => o.value === channel) ? channel : ''
  const profiles = draft.chatRooms || {}
  const label = (key) => {
    const option = options.find(o => o.value === key)
    return option ? platform + ' / ' + option.label + ' · ' + option.desc : JSON.parse(key).join(' / ')
  }
  const update = (next) =>
    setDraft({
      ...draft,
      chatRooms: { ...profiles, [editing]: roomSettingsDiff(draft, next) },
    })
  const remove = (key: string) => {
    const remaining = { ...profiles }
    delete remaining[key]
    setDraft({ ...draft, chatRooms: remaining })
    setEditing('')
  }
  if (editing) {
    return (
      <div className="ab-grid ab-chat-settings">
        <style>{styles}</style>
        <div className="ab-flex">
          <Btn small onClick={() => setEditing('')}>
            返回会话列表
          </Btn>
          <strong>{label(editing)}</strong>
          <div className="ab-spacer" />
          <Btn small disabled={!profiles[editing]} kind="danger" onClick={() => remove(editing)}>
            删除独立配置
          </Btn>
        </div>
        <ChatSettingsForm perRoom draft={roomSettings(draft, editing)} setDraft={update} />
      </div>
    )
  }
  return (
    <div className="ab-grid ab-chat-settings">
      <style>{styles}</style>
      <Seg
        value={section}
        onChange={setSection}
        options={[
          { value: 'all', label: '共用设置' },
          { value: 'single', label: '单个会话' },
        ]}
      />
      {section === 'all' ? (
        <ChatSettingsForm draft={draft} setDraft={setDraft} />
      ) : (
        <Card
          title="单独配置会话"
          desc="选择平台和群聊、频道或私聊。未改动的配置跟随共用设置。"
        >
          <form
            className="ab-binding-form"
            onSubmit={(event) => {
              event.preventDefault()
              if (!key) return
              if (!Object.hasOwn(profiles, key))
                setDraft({ ...draft, chatRooms: { ...profiles, [key]: {} } })
              setEditing(key)
              setChannel('')
            }}
          >
            <div className="ab-conversation-field">
              平台
              <Select ariaLabel="平台" value={platform}
                options={platforms.map(id => ({ value: id, label: id === 'sandbox' ? '沙盒' : id }))}
                onChange={id => { setPlatform(id); setChannel('') }} />
            </div>
            <div className="ab-conversation-field">
              会话
              <Select ariaLabel="选择会话" value={key} options={options} onChange={setChannel}
                width="100%" disabled={!options.length}
                placeholder={directory.loading ? '正在读取…' : options.length ? '选择群聊、频道或私聊' : '暂无可用会话'} />
            </div>
            <Btn small disabled={directory.loading} onClick={directory.refresh}>刷新</Btn>
            <Button variant="plain" type="submit" className="ab-btn primary" disabled={!key}>
              {key && Object.hasOwn(profiles, key) ? '编辑会话' : '添加会话'}
            </Button>
          </form>
          {directory.message && <small role="alert">{directory.message}</small>}
          {Object.keys(profiles).length > 0 && <p className="ab-muted ab-small">删除后请保存设置。该会话将恢复共用设置，聊天记录会保留。</p>}
          {Object.keys(profiles).map((key) => (
            <Row key={key} label={label(key)}>
              <Btn small kind="danger" onClick={() => remove(key)}>删除</Btn>
              <Btn small onClick={() => setEditing(key)}>
                配置
              </Btn>
            </Row>
          ))}
        </Card>
      )}
    </div>
  )
}

function ChatSettingsForm({ draft, setDraft, perRoom = false }) {
  const f = useField(draft, setDraft)

  const more = (title, items) =>
    items.length ? (
      <Card
        title={(title || '更多设置') + '（' + items.length + ' 项）'}
        collapsible
        className="ab-fold-sub"
      >
        {items}
      </Card>
    ) : null
  return (
    <div className="ab-grid">
      <Card
        title={perRoom ? '本会话的接话设置' : '群聊通用设置'}
        desc="允许 AI 聊天的群默认按这些规则接话；单个群另有设置的项目优先。"
      >
        <div className="ab-grp-row">
          <GroupFields f={f} draft={draft} />
        </div>
        {draft.group.interjectChance === 0 ? (
          <div className="ab-note warn">
            概率为 0，不会主动插话；想继续接话，可以单独打开「聊起来后继续回应」。
          </div>
        ) : null}
      </Card>
      <Card
        title="哪些消息会触发 AI 回复"
        desc="只在允许聊天的会话生效。关闭戳一戳后，适配器仍可接收通知。"
      >
        <div className="ab-grp-row">
          <TriggerFields f={f} draft={draft} setDraft={setDraft} />
        </div>
      </Card>
      <Card
        title="一条消息怎么变成回复"
        desc="群聊优先参考发言人的连发节奏，样本不足时参考本群。以下私聊设置不影响群聊。"
      >
        <div className="ab-grp-row">
          <MessageFields f={f} draft={draft} />
        </div>
      </Card>
      {more('接话节奏与时段', rhythmFields({ f, draft, setDraft }))}
      {more('回复与发送明细', detailFields(f))}
      {more(
        '文件与媒体',
        [
          <Row label="单条消息最多接收的图片数（张）">
            {f.num('media.maxImages', { min: 1, max: 16 })}
          </Row>,
          !perRoom && <Row key="cache" label="缓存平台媒体" hint="图片和语音保存到本机，沉默时也可稍后查看。关闭后停止新增和读取，原缓存到期清理。">{f.sw('media.cacheEnabled')}</Row>,
          !perRoom && <Row key="large" label="同时缓存视频和附件" hint="仍受单文件上限限制。">{f.sw('media.cacheLarge')}</Row>,
          !perRoom && <Row key="hours" label="媒体保留时间（小时）" hint="默认 6 小时，容量不足时可能提前清理。">{f.num('media.cacheHours', { min: 6, max: 720 })}</Row>,
          !perRoom && <Row key="gb" label="每个登录账号的缓存容量（GB）">{f.num('media.cacheGB', { min: 1, max: 1024 })}</Row>,
          !perRoom && (
            <Row
              key="d"
              label="单个文件大小上限（MB）"
              hint="发送与接收文件共用此上限，包括图片及插件通过框架下载的文件。"
            >
              {f.num('files.maxMB', { min: 1, max: 2048 })}
            </Row>
          ),
        ].filter(Boolean),
      )}
    </div>
  )
}

export { Group }
