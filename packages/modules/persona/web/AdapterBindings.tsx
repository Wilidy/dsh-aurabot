import React from '../../../../client/core/ui/react.ts'
import { Btn, Card, Empty } from '../../../../client/core/ui/ui.ts'
import { PersonaChoice } from '../../../../client/core/ui/PersonaChoice.tsx'
import { isHomeAccount } from '../../../../client/core/console-view.ts'
import { changeAdapterChat } from '../../../../client/tabs/system/adapter-chat-draft.ts'

import { AdapterPolicyOptions } from '../../../../client/tabs/system/AdapterPolicyOptions.tsx'
import { personaAssignments, scopeKey } from '../../../../src/core/config/canvas/scope.ts'

function Assignments({ canvas, cards, id, adapterId, rows, values, change }) {
  const { tree, openScope, busy, show } = canvas
  const options = { instance: id, adapterId, cards }
  return <div className="ab-scope-stack">
    <AdapterPolicyOptions values={values} change={change} />
    {rows.map(row => {
      const { group, channels, personaId, active, editable } = row
      const card = cards.find(c => c.id === personaId)
      const status = !active ? '已暂停' : values.personaId && values.personaMode !== 'default' ? '固定人格优先' :
        editable ? channels.length + ' 个会话' : '自定义条件'
      const filterRow = tree.instances.find(i => i.groupId === group.id && i.moduleId === 'filter')
      return <div className="ab-scope-line ab-assignment" key={group.id}>
        <div><strong>{card?.label || (personaId ? '已失效 · ' + personaId : '跟随上级')}</strong>
          <small>{group.label} · {status}</small></div>
        {editable && active && <Btn small disabled={busy} onClick={() => openScope({ ...options, assignment: row, filterRow })}>编辑</Btn>}
        <Btn small onClick={() => show(group.id)}>查看分组</Btn>
      </div>
    })}
    <div><Btn small disabled={busy || !adapterId || !cards.length}
      onClick={() => openScope(options)}>按会话分配人格</Btn></div>
  </div>
}

export function AdapterBindings({ st, navTabs, cards, draft, setDraft, canvas = undefined }) {
  // Navigation already resolves custom names, offline instances and duplicate accounts.
  const adapters = new Set(st.modules.filter(m => m.kind === 'adapter').map(m => m.id))
  const entries = navTabs.filter(tab => tab.ext && adapters.has(tab.ext) &&
    tab.id.startsWith('ext:') && !isHomeAccount({ instanceId: tab.ext }))
  if (!entries.length) return <Empty text="还没有配置适配器。添加机器人后，可以在这里绑定人格。" />
  return (
    <Card title="适配器绑定" desc="与适配器的「对话与回复」同步。保存后生效，不会更改全局默认人格。">
      {entries.map(tab => {
        const id = tab.id.slice(4)
        const name = tab.pageTitle || tab.label
        const connection = st.connections?.find(row => row.instanceId === id)
        const login = connection?.selfId || connection?.appId
        const detail = [connection?.platform, login && !name.includes(login) && login].filter(Boolean).join(' · ')
        const adapterId = canvas?.tree?.instances.find(r => scopeKey(r) === id)?.id
        const rows = adapterId ? personaAssignments(canvas.tree, st.config, adapterId, connection?.platform) : []
        const values = draft.adapterChat?.[id] || {}
        const change = patch => setDraft(prev => changeAdapterChat(prev, id, patch))
        const fallback = !values.personaId && cards.find(c => c.id === draft.persona?.current)?.label
        const hint = [detail && !name.toLowerCase().includes(detail.toLowerCase()) && detail, fallback && '全局默认 ' + fallback].filter(Boolean).join(' · ')
        return <div key={id} className="ab-adapter-persona">
          <PersonaChoice cards={cards} value={values.personaId} label={name} hint={hint}
            ariaLabel={name + ' 使用人格'} inherit="跟随分组或全局设置"
            onChange={personaId => change({ personaId })} />
          {adapterId && <details className="ab-scope-details"><summary>按会话分配{rows.length ? ' · ' + rows.length + ' 组' : ''}</summary>
            <Assignments canvas={canvas} cards={cards} id={id} adapterId={adapterId} rows={rows} values={values} change={change} />
          </details>}
        </div>
      })}
    </Card>
  )
}
