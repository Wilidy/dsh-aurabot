import React from '../../../../client/core/ui/react.ts'
import { Card, Empty } from '../../../../client/core/ui/ui.ts'
import { PersonaChoice } from '../../../../client/core/ui/PersonaChoice.tsx'
import { isHomeAccount } from '../../../../client/core/console-view.ts'
import { changeAdapterChat } from '../../../../client/tabs/system/adapter-chat-draft.ts'

export function AdapterBindings({ st, navTabs, cards, draft, setDraft }) {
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
        const detail = [connection?.platform, connection?.selfId || connection?.appId].filter(Boolean).join(' · ')
        return <PersonaChoice key={id} cards={cards} value={draft.adapterChat?.[id]?.personaId}
          label={name} hint={detail && !name.includes(detail) ? detail : ''}
          ariaLabel={name + ' 使用人格'} inherit="跟随分组或全局设置"
          onChange={personaId => setDraft(prev => changeAdapterChat(prev, id, { personaId }))} />
      })}
    </Card>
  )
}
