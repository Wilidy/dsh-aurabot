import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

test('首页私聊走沙盒，空档案可收发，同群共享记录，私聊按角色隔离', async t => {
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'companion-'))
  const fake = createFakeDsh({ brain: async () => { await delay(130); return '<message>收到了</message><message>这是第二条回复</message>' } })
  t.after(async () => {
    await fake.dispose()
    if (previous == null) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const call = async (path, data) => (await fake.call(path, data, { 'content-type': 'application/json' })).json()
  let state
  for (let i = 0; i < 120; i++) {
    state = await call('/sandbox/status')
    if (state.connected) break
    await delay(100)
  }
  assert.ok(state.connected)
  const cfg = (await call('/panel/config')).config
  assert.ok(!cfg.owners?.length && !cfg.debug)
  const { model } = await call('/modules/tool-catalog?view=model')
  assert.equal(model.offline, false)
  assert.ok(model.resident.some(t => t.name === 'aura-tool-load_tools'))
  assert.ok(model.groups.some(group => group.instance === 'chat' &&
    ['media', 'task_collaborate', 'task_inquire'].every(name => group.names.includes(name))))
  assert.ok(![...model.resident, ...model.groups].some(item => item.input || item.output || item.execute))
  const { tools } = await call('/modules/tool-catalog')
  for (const name of ['aura-tool-load_tools', 'aura-tool-media', 'aura-tool-task_inquire']) {
    const item = tools.find(tool => tool.name === name)
    assert.ok(item?.readOnly && item.input?.properties && item.output, name)
  }
  const tree = await call('/modules/tree')
  assert.deepEqual(tree.groups.map(row => row.id), [tree.rootId])
  assert.ok(tree.instances.every(row => row.groupId === tree.rootId))
  const created = await call('/modules/tree/edit', {
    revision: tree.revision, change: { type: 'add', parentId: tree.rootId, label: '服务' },
  })
  assert.ok(created.ok, created.message)
  const services = created.groups.find(row => row.label === '服务')
  const voice = tree.instances.find(row => row.moduleId === 'voice')
  const moved = await call('/modules/tree/edit', {
    revision: created.revision, change: { type: 'move', id: voice.id, groupId: services.id },
  })
  assert.ok(moved.ok, moved.message)
  const setServices = async enabled => {
    const change = { type: 'update', id: services.id, enabled }
    const result = await call('/modules/tree/edit', { revision: (await call('/modules/tree')).revision, change })
    assert.ok(result.ok, result.message)
    assert.equal(result.instances.find(row => row.moduleId === 'voice').enabled, true)
    const list = (await call('/modules')).list
    assert.equal(!!list.find(row => row.id === 'voice').running, enabled)
    assert.ok(!list.some(row => row.id === 'chat'))
    assert.equal(app.modules.chatInstances().length, 1)
  }
  await setServices(false)
  await setServices(true)
  const history = '/companion/history'
  const start = await call(history)
  assert.deepEqual(start.messages, [])
  assert.equal((await call('/companion/say', { text: ' ' })).ok, false)
  const reading = call(history + '?after=' + start.revision)
  const sent = await call('/companion/say', { text: '你好，今天过得怎么样？', userId: 'other' })
  assert.ok(sent.ok, sent.message)
  assert.equal(sent.message.userId, 'admin')
  assert.equal(sent.message.kind, 'private')
  const snapshot = await reading
  assert.equal(snapshot.messages[0].id, sent.message.id)
  let page = snapshot
  let thinking = false
  for (let n = 0; n < 8 && !page.messages?.some(m => m.direction === 'out'); n++) {
    if (page.thinking) {
      thinking = true
      assert.equal((await call(history + '?role=guest')).thinking, false)
    }
    page = await call(history + '?after=' + page.revision)
  }
  assert.ok(thinking, '真实模型轮次应发出思考状态')
  assert.equal(page.thinking, false)
  assert.ok(page.messages?.some(m => m.direction === 'out' && m.content.includes('收到了')), JSON.stringify(page))
  assert.equal(page.delivering, true)
  assert.equal((await call(history + '?role=guest')).delivering, false)
  for (let n = 0; n < 5 && page.delivering; n++) page = await call(history + '?after=' + page.revision)
  assert.equal(page.delivering, false)
  assert.equal(page.messages.at(-1).content.includes('这是第二条回复'), true)
  const sandbox = await (await fetch(state.url + '/_sandbox/history?kind=private')).json()
  assert.deepEqual(sandbox.messages, page.messages)
  await fetch(state.url + '/_sandbox/send', { method: 'POST', body: JSON.stringify({ text: '仅在群里', kind: 'group' }) })
  assert.ok(!(await call(history)).messages.some(m => m.kind === 'group'))
  const say = (role, kind) => call('/companion/say', { text: 'inspect', role, kind, channelId: 'ignored' })
  assert.equal((await say('unknown', 'group')).ok, false)
  assert.equal((await say('user', 'external')).ok, false)
  const group = await say('guest', 'group')
  assert.equal(group.message.channelId, 'sandbox-1')
  assert.equal(group.message.userId, 'guest')
  assert.ok((await call(history + '?kind=group&role=other')).messages.some(m => m.id === group.message.id))
  assert.deepEqual((await call(history + '?role=guest')).messages, [])
  const privateMessage = await say('user', 'private')
  assert.equal(privateMessage.message.userId, 'user')
  assert.equal((await call(history + '?role=user')).messages[0].id, privateMessage.message.id)
  assert.ok(!(await call(history)).messages.some(m => m.id === privateMessage.message.id))
  assert.equal((await call('/companion/clear', {})).ok, false)
  assert.equal((await call('/companion/clear', { kind: 'private', role: 'invalid' })).ok, false)
  const live = await call(history)
  const waiting = call(history + '?after=' + live.revision)
  assert.equal((await call('/companion/clear', { kind: 'private', role: 'admin' })).ok, true)
  const empty = await waiting
  assert.notEqual(empty.revision, live.revision)
  assert.ok(empty.epoch)
  assert.deepEqual(empty.messages, [])
  assert.equal((await call(history + '?role=user')).messages[0].id, privateMessage.message.id)
  assert.ok((await call(history + '?kind=group')).messages.some(m => m.id === group.message.id))
  assert.ok((await call('/companion/clear', { kind: 'group', role: 'guest' })).ok)
  assert.deepEqual((await call(history + '?kind=group&role=other')).messages, [])
})
