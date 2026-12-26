import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { canvasTree, writeSettings } from '../../src/core/config/state/files.ts'
import { normalize } from '../../src/core/config/index.ts'
import { roomKey } from '../../src/core/bot/room.ts'
import { canReadGroup, sharingPolicy } from '../../src/chat/memory-sharing.ts'
import { chatPolicy } from '../../src/core/module/context/chat-policy.ts'
import { savePersona } from '../../src/persona/personas.ts'

test('根聊天按纯配置分支顺序选人格和模型，独立聊天只沿自己的路径继承', async t => {
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'canvas-policy-'))
  const seen = []
  const fake = createFakeDsh({ brain: async ({ persona, text, toolNames }) => {
    seen.push({ persona, text, tools: toolNames.filter(name => name.endsWith('persona_supplement')) })
    return '<message>收到啦</message>'
  } })
  t.after(() => {
    fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  fake.ctx.llm.listModels = async () => ['fake-1', 'root-model', 'game-model', 'friend-model', 'api-model']
    .map(id => ({ id, name: id }))
  prepareStorage()
  for (const id of ['home', 'game', 'friend', 'other'])
    savePersona(id, { name: id, body: '专属设定' + id })
  const instances = values => Object.entries(values).map(([id, config]) =>
    ({ id, config, enabled: true, detached: true }))
  const model = name => ({ provider: 'fake', model: name })
  const match = (field, value) => ({ rule: { field, op: 'eq', value } })
  writeSettings({
    enabled: true, modules: { memory: { enabled: true }, filter: { enabled: true, baseEnabled: false },
      persona: { enabled: true }, llm: { enabled: true }, chat: { enabled: true } },
    persona: { current: 'home' },
    ext: {
      filter: { instances: instances({ game: match('platform', 'sandbox'), friend: match('userId', '10001') }) },
      persona: { personaId: 'home', instances: instances({
        game: { personaId: 'game' }, friend: { personaId: 'friend' }, other: { personaId: 'other' },
      }) },
      llm: { ...model('root-model'), instances: instances({ game: model('game-model'), friend: model('friend-model') }) },
      chat: { instances: instances({ other: {} }) },
    },
    owners: [{ platform: 'sandbox', userId: '10001' }],
    inboundAccess: { groups: [{ platform: 'sandbox', id: 'room' }] },
    group: { proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
    chat: { maxInputWaitSec: 1 },
  }, {})
  const rootId = canvasTree().rootId
  const move = change => canvasTree(change, canvasTree().revision)
  const groups = {}
  for (const label of ['game', 'friend', 'other']) {
    const tree = move({ type: 'add', parentId: rootId, label })
    groups[label] = tree.groups.find(row => row.label === label).id
    for (const row of tree.instances.filter(row => row.instance === label))
      move({ type: 'move', id: row.id, groupId: groups[label] })
  }
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const debug = () => JSON.stringify({ seen: seen.map(row => row.persona.slice(0, 80)), logs: fake.logs.slice(-12) })
  for (const row of canvasTree().instances.filter(row => row.instance)) {
    const key = row.moduleId + '@' + row.instance
    assert.ok(app.modules.running(key), key + ' ' + debug())
  }
  let state
  for (let i = 0; i < 120; i++) {
    state = (await fake.call('/sandbox/status')).json()
    if (state.connected) break
    await delay(100)
  }
  assert.ok(state.connected, debug())
  const view = async () => (await fetch(state.url + '/_sandbox/state')).json()
  const mention = '@' + (await view()).self.name + ' '
  const change = edit => app.modules.changeGroup(edit, canvasTree().revision)
  async function check(text, userId, role, selected, other = 'root-model') {
    const start = seen.length
    const response = await fetch(state.url + '/_sandbox/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'group', channelId: 'room', userId, userName: userId, text: mention + text }),
    })
    assert.ok(response.ok)
    const turns = () => fake.turns.filter(row => row.inputText.includes(text))
    for (let i = 0; i < 180 && turns().length < 2; i++) await delay(100)
    assert.equal(turns().length, 2, debug())
    const actual = turns().map(turn => {
      const model = fake.agents.get(turn.sessionId).events.findLast(event => event.type === 'model/selection')?.data.model
      const index = fake.turns.indexOf(turn)
      return [seen[index].persona.match(/专属设定(\w+)/)?.[1], model]
    })
    assert.deepEqual(actual.sort(), [[role, selected], ['other', other]].sort(), debug())
    assert.ok(seen.slice(start).every(row => row.tools.length === 1), debug())
  }
  const bot = app.bots.list().find(row => row.platform === 'sandbox')
  const target = { platform: 'sandbox', botId: bot.id, type: 'group', id: 'room' }
  await check('第一次问候', '10001', 'game', 'game-model')
  const memory = app.modules.use('memory')
  const routes = (sender, self = bot.selfId) => app.hub.matchingPersonas(target, self, sender).sort()
  const policy = (instance, userId = '10001') => app.modules.chatInstances().find(row => (row.instance || '') === instance)
    .policy({ bot, target, type: 'group', channelId: target.id, userId })
  const score = () => memory.affinityOf('10001', target).score
  assert.deepEqual(routes('10001'), ['game', 'other'])
  assert.deepEqual(routes('10001', 'stale-login'), [])
  const shared = sharingPolicy(normalize({
    owners: [{ platform: 'sandbox', botId: bot.id, userId: '10001' }],
    inboundAccess: { groups: [{ platform: 'sandbox', botId: bot.id, id: target.id }] },
  }), app.hub)
  const canShare = (persona, user = '10001') => canReadGroup(shared,
    roomKey({ ...target, type: 'private', id: user }), roomKey(target), bot.selfId, persona)
  const game = policy('')
  await chatPolicy.run(game, async () => {
    assert.deepEqual(routes('10001'), ['game'])
    assert.equal(canShare('game'), true)
    assert.equal(canShare('game', '10002'), false)
    assert.equal(canShare('other'), false)
    await memory.setAffinity('10001', 71, '游戏人格', target)
    assert.equal(score(), 71)
  })
  await chatPolicy.run(policy('other'), async () => {
    assert.deepEqual(routes('10001'), ['other'])
    assert.notEqual(score(), 71)
    await memory.setAffinity('10001', 82, '另一个人格', target)
    assert.equal(score(), 82)
  })
  chatPolicy.run({ ...game, account: { ...game.account, selfId: 'old-login' } }, () =>
    assert.throws(score, /登录账号已更改/))
  await change({ type: 'move', id: groups.friend, groupId: rootId, before: groups.game })
  await check('第二次问候', '10001', 'friend', 'friend-model')
  assert.deepEqual(routes('10001'), ['friend', 'other'])
  assert.deepEqual(routes('10002'), ['game', 'other'])
  chatPolicy.run(policy(''), () => {
    assert.equal(canShare('game'), false)
    assert.equal(canShare('friend'), false)
  })
  assert.equal(chatPolicy.run(policy('other'), () => canShare('other')), true)
  assert.notEqual(chatPolicy.run(policy(''), score), 71)
  assert.equal(chatPolicy.run(policy('', '10002'), score), 71)
  assert.equal(chatPolicy.run(policy('other'), score), 82)
  await check('第三次问候', '10002', 'game', 'game-model')
  const friendModel = canvasTree().instances.find(row => row.moduleId === 'llm' && row.instance === 'friend')
  await change({ type: 'move', id: friendModel.id, groupId: groups.other })
  await check('第四次问候', '10001', 'friend', 'root-model', 'friend-model')
  const preference = app.modules.services.get('llm').config.model
  const before = fake.turns.slice(-2).map(row => row.sessionId).sort()
  preference.set(target, bot.selfId, model('api-model'))
  assert.equal(preference.get(target, bot.selfId)?.model, 'api-model')
  await check('第五次问候', '10001', 'friend', 'api-model', 'friend-model')
  assert.deepEqual(fake.turns.slice(-2).map(row => row.sessionId).sort(), before)
  await change({ type: 'update', id: groups.friend, enabled: false })
  for (const id of ['home', 'friend']) {
    const deletion = (await fake.call('/persona/delete', { id })).json()
    assert.equal(deletion.ok, false)
    assert.match(deletion.message, /对应分组/)
  }
  await check('第六次问候', '10001', 'game', 'game-model', 'friend-model')
  await change({ type: 'update', id: groups.game, enabled: false })
  await check('第七次问候', '10001', 'home', 'api-model', 'friend-model')
  const secondary = () => app.modules.chatInstances().find(row => row.instance === 'other').service('llm').config.model
  const previousModel = secondary()
  assert.equal(previousModel.get(target, bot.selfId), null)
  previousModel.set(target, bot.selfId, model('game-model'))
  previousModel.setEffort(target, bot.selfId, model('game-model'), 'xhigh')
  assert.equal(previousModel.get({ ...target, id: 'another' }, bot.selfId), null)
  assert.equal(previousModel.get(target, 'another-login'), null)
  const current = () => app.modules.chatInstances().find(row => row.instance === 'other').policy({ bot, target, userId: '10001' })
  assert.equal(current().model.reasoningEffort, 'xhigh')
  await check('另一份偏好', '10001', 'home', 'api-model', 'game-model')
  await change({ type: 'update', id: groups.other, enabled: false })
  await change({ type: 'update', id: groups.other, enabled: true })
  assert.equal(secondary().get(target, bot.selfId).reasoningEffort, 'xhigh')
  await check('重新启动', '10001', 'home', 'api-model', 'game-model')
  secondary().set(target, bot.selfId, null)
  await check('恢复分组模型', '10001', 'home', 'api-model', 'friend-model')
  app.modules.services.get('llm').config.model.set(target, bot.selfId, null)
  await check('恢复默认', '10001', 'home', 'root-model', 'friend-model')
})
