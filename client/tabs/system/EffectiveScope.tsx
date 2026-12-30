import React, { useEffect, useState } from '../../core/ui/react.ts'
import { Btn, Select } from '../../core/ui/ui.ts'
import { Dialog } from '../../affectui/Dialog.tsx'
import { groupRegistrations } from '../../core/canvas.ts'
import { post } from '../../core/api/api.ts'
import { groupPath, ruleSummary, scopeKey, scopedValues } from '../../../src/core/config/canvas/scope.ts'

const origins = {
  adapter: '适配器', global: '全局默认', room: '单个会话', off: '未启用', host: '宿主默认', chatDefault: '会话类型默认',
}

function Settings({ data, canvas, st, close, go }) {
  const tree = canvas?.tree
  const ids = new Set(data.instances)
  const selected = tree?.instances.filter(row => ids.has(row.id)) || []
  const registered = groupRegistrations(selected, st.modules || [])
  const groups = tree?.groups.filter(group => data.groups.includes(group.id)) || []
  const names = new Map(tree?.groups.map(g => [g.id, g.label]))
  const groupName = id => names.get(id) as string
  const filters = new Map<string, any>(tree?.instances.filter(r => r.moduleId === 'filter').map(r => [scopeKey(r), r]))
  const used = new Set(data.chats.flatMap(c => [c.personaSource, c.modelSource]))
  const additional = groups.filter(g => !used.has(g.id))
  const source = id => origins[id] || groupName(id) || '分组已变化'
  const origin = id => groupName(id) ?
    <button type="button" className="ab-scope-link" onClick={() => { close(); canvas.show(id) }}>{groupName(id)}</button> : source(id)
  const open = tab => { close(); go(tab) }
  const entry = data.stages?.find(s => !s.allowed)
  const blocked = entry ? '未通过 · ' + entry.label :
    !data.allowed ? '适配器或分组过滤器拦截' : data.chatAllowed === false ? '聊天权限受限' : ''
  return <>
    <div className="ab-scope-line">
      <div><b>{blocked || (data.admitted === undefined ? '未指定用户' : '会话准入通过')}</b>
        <small>{data.role}{data.role && ' · '}{data.allowed ? '入口过滤通过' : '入口过滤未通过'}</small></div>
      <Btn small onClick={() => open('access')}>查看权限</Btn>
    </div>
    {!data.chats.length && <small>当前没有匹配的聊天服务</small>}
    {data.chats.map(chat => {
      const persona = st.personas?.find(p => p.id === chat.personaId)
      const rows = chat.candidates.filter(row => row.group)
      const conflicts = rows.some((a, i) => rows.slice(i + 1).some(b =>
        ((a.persona && b.persona) || (a.model && b.model) || !data.independent) &&
        (a.group === b.group || !tree || (!groupPath(tree,a.group).includes(b.group) && !groupPath(tree,b.group).includes(a.group)))))
      return <div className="ab-scope-steps" key={chat.key}>
        {data.chats.length > 1 && <b>{chat.key}</b>}
        <div className="ab-scope-line"><span>人格 · {persona?.name || chat.personaId || '未启用'}</span>
          <small>{origin(chat.personaSource)}{data.fixed && chat.personaSource === 'adapter' && ' · 固定'}</small></div>
        <div className="ab-scope-line"><span>模型 · {[chat.provider,chat.model].filter(Boolean).join(' / ') ||
          (chat.modelSource === 'off' ? '未启用' : '未指定')}</span><small>{origin(chat.modelSource)}</small></div>
        {conflicts && <small>多个分组匹配，当前按{data.independent ? '人格和模型分别匹配' : '原有分组顺序'}选择。其他插件仍各自生效。</small>}
        {(rows.length > 1 || rows.some(row => !used.has(row.group))) && <details className="ab-scope-details">
          <summary>匹配的设置 · {rows.length}</summary>
          {rows.map(r => <div key={r.key}>{origin(r.group)} · {[r.persona, r.model].filter(Boolean).join(' / ')}</div>)}
        </details>}
      </div>
    })}
    {additional.length > 0 && <div className="ab-scope-line"><span>匹配分组</span>
      {additional.map(g => <React.Fragment key={g.id}>{origin(g.id)}</React.Fragment>)}</div>}
    {(data.stages?.length || data.filters?.length) > 0 && <details className="ab-scope-details">
      <summary>准入与过滤条件</summary>
      {data.stages?.map(step => <div className="ab-scope-line" key={step.label}>
        <span>{step.label}</span><small>{step.allowed ? '通过' : '未通过'}</small>
      </div>)}
      {data.filters?.map((step, i) => <div key={i} className="ab-scope-line">
        <div>{origin(step.group || tree?.rootId)}
          <small>{step.reason || ruleSummary(scopedValues(st.config, filters.get(step.key))?.rule)}</small></div>
        <small>{step.pass === null ? '信息不足' : step.pass ? '匹配' : '未匹配'}</small>
      </div>)}
      {data.filters?.length > 0 && <small>子分组还需同时满足上级条件。</small>}
    </details>}
    <details className="ab-scope-details">
      <summary>匹配 {selected.length} 份插件配置</summary>
      <small>注册 {registered.commands} 个命令、{data.tools} 个工具。执行时仍会核对用户权限。</small>
      {registered.list.map(r => <div className="ab-scope-line" key={r.instance.id}>
        <span>{r.label}</span><small>{origin(r.instance.groupId)}</small>
      </div>)}
    </details>
    <div className="ab-scope-line">
      <Btn small onClick={() => open('character:bindings')}>调整人格</Btn>
      <Btn small onClick={() => open('global')}>全局设置</Btn>
    </div>
  </>
}

export function EffectiveScope({ room, canvas, st, close, go }) {
  const members = new Map<string, any>()
  for (const msg of room.messages) if (!msg.outgoing && msg.userId) {
    members.delete(msg.userId)
    members.set(msg.userId, msg)
  }
  const options = Array.from(members.values()).reverse()
  const [sender, choose] = useState(options[0]?.userId || '')
  const msg = members.get(sender) || room.last
  const { platform, botId, selfId, type } = msg
  const guildId = msg.guildId || room.guildId
  const [result, setResult] = useState(null)
  const [retry, again] = useState(0)
  const key = JSON.stringify([room.key, sender, guildId, canvas?.tree?.revision, canvas?.tree?.configRevision, retry])
  const data = result?.key === key ? result.data : null
  useEffect(() => {
    const controller = new AbortController()
    const current = { platform, botId, selfId, room: room.id, type, guildId }
    void post('/permissions/effective', { current, userId: sender }, controller.signal)
      .catch(() => ({ message: '读取失败，请重试' }))
      .then(data => { if (!controller.signal.aborted) setResult({ key, data }) })
    return () => controller.abort()
  }, [key])
  return <Dialog open data-oa-dialog="" className="ab-scope-modal" title="当前生效设置" width={510}
    onOpenChange={next => { if (!next) close() }} closeButton closeLabel="关闭">
    <div className="ab-scope-stack">
      <small>{[room.name !== room.id && room.name, platform, room.id].filter(Boolean).join(' · ')}</small>
      {type !== 'private' && options.length > 0 && <Select ariaLabel="按发送者查看" value={sender}
        options={options.map(m => ({ value: m.userId, label: m.sender === m.userId ? m.userId : m.sender + ' · ' + m.userId }))}
        onChange={choose} />}
      {!data ? <small role="status">正在匹配…</small> : data.ok ?
        <Settings data={data} canvas={canvas} st={st} close={close} go={go} /> :
        <div className="ab-scope-line"><span>{data.message}</span><Btn small onClick={() => again(n => n + 1)}>重试</Btn></div>}
      <small>这里显示已保存的设置，历史处理记录见消息详情。</small>
    </div>
  </Dialog>
}
