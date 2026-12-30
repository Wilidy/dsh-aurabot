import test from 'node:test'
import assert from 'node:assert/strict'
import { changeAdapterChat } from '../../client/tabs/system/adapter-chat-draft.ts'
import { isPanelTabChange } from '../../client/core/plugin-tabs.ts'

test('人格分配只改选中的实例，恢复继承不丢失模型和群聊设置', () => {
  const id = 'adapter-onebot@second'
  const current = { model: { provider: 'test', model: 'model' }, timeContext: false,
    chat: { inputWait: { quietSec: 3 } }, group: { enabled: false } }
  const draft = { persona: { current: 'default' }, adapterChat: {
    'adapter-onebot': { personaId: 'other' }, [id]: current,
  } }
  const changed = changeAdapterChat(draft, id, { personaId: 'new' })
  assert.equal(changed.adapterChat['adapter-onebot'].personaId, 'other')
  assert.equal(changed.persona.current, 'default')
  assert.equal(changed.adapterChat[id].personaId, 'new')
  assert.equal(current.personaId, undefined)
  const restored = changeAdapterChat(changed, id, { personaId: '' })
  assert.deepEqual(restored.adapterChat[id], current)
  assert.equal(changeAdapterChat(restored, 'adapter-onebot', { personaId: '' }).adapterChat['adapter-onebot'], undefined)
  assert.ok(isPanelTabChange('character', 'character:bindings', []))
})
