import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createChatEngines } from '../../packages/app/runtime/chat-engine.ts'
import { createChatFacade } from '../../src/core/module/context/chat-facade.ts'
import { roomKey } from '../../src/core/bot/room.ts'
import { withBotRef } from '../../src/core/bot/target-scope.ts'
import { runPlugin } from '../../src/core/module/context/execution.ts'
import { chatPolicy } from '../../src/core/module/context/chat-policy.ts'

test('同一登录在不同适配器与分组读取各自的联系状态，停用和重载不回退', async () => {
  const bots = ['home', 'work'].map(id => ({ platform: 'qq', id, selfId: 'same', status: 'online' }))
  const bind = key => {
    const life = new AbortController()
    return { key, uuid: key, instance: key.split('@')[1], lifetime: life.signal, run: fn => fn(), stop: () => life.abort() }
  }
  const bindings = [bind('chat'), bind('chat@work')]
  const host = {
    nearestChat: key => key === 'reader' ? 'chat@work' : 'chat',
    accepts: (key, input) => input.userId !== 'denied',
  }
  const engines = createChatEngines({
    registry: { get: id => bots.find(bot => bot.id === id), list: () => bots },
    instances: () => bindings, modules: () => host, log: { info() {} },
    getConfig: () => ({ owners: [{ platform: 'qq', userId: 'alex' }] }),
    ownerChat: () => 'private:alex#qq/home',
    create(bot, scope, binding) {
      const at = (binding.instance ? 10 : 0) + (scope.botId === 'work' ? 2 : 1)
      return {
        scope, lastBotToOwner: { at, text: String(at) }, lastOwnerChatAt: at,
        lastPrivateAt: () => at, dispose() {},
        async read(wait) {
          await wait
          return engines.router.lastOwnerChatAt
        },
      }
    },
  })
  try {
    for (const bot of bots) for (const binding of bindings) engines.hubFor(bot, binding)
    const reader = createChatFacade({ hub: engines.router }, fn => runPlugin({ key: 'reader' }, fn))
    assert.equal(engines.router.lastOwnerChatAt, 1)
    assert.equal(reader.lastOwnerChatAt, 11)
    assert.equal(withBotRef(bots[1], () => reader.lastBotToOwner.text), '12')
    assert.equal(withBotRef(bots[0], () => reader.lastPrivateAt('alex')), 11)
    assert.equal(reader.lastPrivateAt('denied'), 0)
    assert.equal(chatPolicy.run({ chatUuid: 'chat' }, () => reader.lastOwnerChatAt), 0)
    const hub = engines.hubFor(bots[1], bindings[1])
    assert.equal(await hub.read(), 12)
    const old = hub.read()
    bindings[1].stop()
    assert.equal(reader.lastOwnerChatAt, 0)
    bindings[1] = bind('chat@work')
    engines.hubFor(bots[1], bindings[1])
    assert.equal(await old, 0)
    const pending = engines.hubFor(bots[1], bindings[1]).read()
    bots[1].selfId = 'other'
    assert.equal(await pending, 0)
  } finally {
    engines.router.dispose()
  }
})

test('尚未接入机器人时，人物墙可以查询空的聊天历史', () => {
  const engines = createChatEngines({
    registry: { list: () => [] },
    create: () => assert.fail(),
    log: { info() {} },
  })
  const hub = Object.defineProperties({}, Object.getOwnPropertyDescriptors(engines.router))
  const facade = createChatFacade({ hub })
  assert.deepEqual(facade.chatLogDays(), [])
  assert.deepEqual(facade.chatLogOf('2026-11-28'), [])
  assert.equal(facade.chatLogRevision(), 0)
})

test('插件的会话时间线排除已撤回消息及其他机器人的流水', () => {
  const target = { platform: 'matrix', botId: 'home', type: 'private', id: 'alex' }
  const room = roomKey(target)
  const rows = [
    { chatId: room, text: '可见', selfId: 'bot', personaId: 'persona' },
    { chatId: room, text: '其他人格', selfId: 'bot', personaId: 'other' },
    { chatId: room, text: '换号', selfId: 'other', personaId: 'persona' },
    { chatId: room, text: '身份未知' },
    { chatId: room, text: '撤回', forgottenAt: 1 },
    { chatId: roomKey({ ...target, botId: 'work' }), text: '另一账号' },
  ]
  const bot = { platform: 'matrix', id: 'home' }
  const engine = createChatEngines({
    registry: { get: () => bot },
    log: { info() {} },
    create: () => ({
      chatLogOf: () => rows.splice(0),
      turnRunning: () => false,
      chatLogRevision: () => 0,
      roomArrival: () => 7,
    }),
  })
  const timeline = engine.timeline.read(target, 'bot', 'persona')
  assert.equal(timeline.arrival, 7)
  assert.deepEqual(timeline.messages.map((row) => row.text), ['可见'])
})

test('插件创建后接入和移除引擎，聊天状态和本轮发起人随宿主更新', () => {
  const core = {}
  const chat = createChatFacade(core)
  assert.equal(chat.available, false)
  assert.deepEqual(chat.turnSenders('s'), [])
  core.hub = {
    lastOwnerChatAt: 5,
    lastBotToOwner: { at: 9, text: '收到' },
    turnSenders: () => ['a'],
    speakersOf: () => ['a', 'b'],
  }
  assert.equal(chat.available, true)
  assert.deepEqual(chat.turnSenders('s'), ['a'])
  assert.deepEqual(chat.speakersOf('s'), ['a', 'b'])
  assert.equal(chat.lastOwnerChatAt, 5)
  assert.equal(chat.lastBotToOwner.text, '收到')
  core.hub = undefined
  assert.equal(chat.available, false)
  assert.equal(chat.lastOwnerChatAt, 0)
  assert.deepEqual(chat.speakersOf('s'), [])
})

test('每个机器人一个对话引擎，按房间键和会话路由', () => {
  const qq = { platform: 'qq', id: 'adapter-onebot', selfId: '1', status: 'online' }
  const tg = { platform: 'telegram', id: 'work', selfId: 'tg-bot', status: 'online' }
  const bots = [qq, tg]
  const made = []
  const create = (bot, scope) => {
    const calls = []
    const hub = {
      bot,
      scope,
      calls,
      sendText: (chatId, text) => {
        calls.push(['send', chatId, text])
        return true
      },
      onMessage: (session) => calls.push(['in', session.userId]),
      chatOfSession: (id) => (id === `${bot().platform}-s` ? 'x' : ''),
      turnSendersAllOwner: (id) => {
        calls.push(['owner', id])
        return scope.platform === 'qq'
      },
      onSessionEvent: () => calls.push(['event']),
      busy: () => false,
      dispose: () => calls.push(['dispose']),
    }
    made.push(hub)
    return hub
  }
  const engines = createChatEngines({
    registry: {
      get: (id, platform) => bots.find((b) => b.id === id && b.platform === platform),
      list: () => bots,
    },
    create,
    log: { info() {} },
  })
  const hub = engines.router
  const qqRoom = roomKey({ platform: 'qq', botId: qq.id, type: 'private', id: '42' })
  hub.sendText(qqRoom, 'hi')
  assert.equal(hub.sendText('private:42', 'legacy'), undefined)
  const tgRoom = roomKey({ platform: 'telegram', botId: 'work', type: 'private', id: '7' })
  assert.equal(tgRoom, 'private:7#telegram/work')
  hub.sendText(tgRoom, 'yo')
  hub.onMessage({ bot: tg, userId: '7' })
  assert.equal(made.length, 2)
  assert.deepEqual(made[0].scope, { platform: 'qq', botId: qq.id })
  assert.deepEqual(made[0].calls, [['send', qqRoom, 'hi']])
  assert.deepEqual(made[1].calls, [
    ['send', tgRoom, 'yo'],
    ['in', '7'],
  ])
  assert.equal(hub.turnSendersAllOwner('telegram-s'), false)
  assert.equal(hub.turnSendersAllOwner('qq-s'), true)
  hub.onSessionEvent({ id: 'z' }, {})
  assert.equal(
    made.every((h) => h.calls.some((c) => c[0] === 'event')),
    true,
  )
  hub.dispose()
  assert.equal(
    made.every((h) => h.calls.some((c) => c[0] === 'dispose')),
    true,
  )
})

test('沙盒先接入也不接管后台任务，指定沙盒的请求不会改投真实账号', async () => {
  const sandbox = { platform: 'sandbox', id: 'test', status: 'online' }
  const bots = [sandbox]
  const target = { platform: 'sandbox', botId: 'test', type: 'private', id: 'admin' }
  const room = roomKey(target)
  const calls = []
  const { router } = createChatEngines({
    registry: {
      list: () => bots,
      get: (id, platform) => bots.find((b) => b.id === id && b.platform === platform),
    },
    log: { info() {} },
    create: (_, scope) => ({
      scope,
      onMessage: () => calls.push('message:' + scope.platform),
      runSystemTurn: async () => calls.push('system:' + scope.platform),
      runSubagentTurn: async () => calls.push('subagent:' + scope.platform),
      subagentFor: () => async () => calls.push('plugin:' + scope.platform),
      systemSessionCooldown: () => scope.platform,
      runTurnInChat: () => calls.push('proactive:' + scope.platform),
    }),
  })
  router.onMessage({ bot: sandbox })
  await assert.rejects(router.runSystemTurn('autotelic', '复盘', 'test'), /非沙盒/)
  assert.equal(router.systemSessionCooldown('autotelic'), null)
  assert.throws(() => router.subagentFor('plugin')(), /聊天引擎/)
  bots.push({ platform: 'qq', id: 'live', status: 'online' })
  await assert.rejects(router.runRoomSystemTurn(room, 'test', 'title', 'prompt'), /沙盒/)
  await assert.rejects(router.runSystemTurn('test', 'title', 'prompt', { roomTarget: target }), /沙盒/)
  assert.equal((await router.runTurnInChat(room, 'test')).ok, false)
  assert.equal(router.roomSystemCooldown(room, 'test'), null)
  assert.equal(router.systemSessionCooldown('autotelic'), 'qq')
  await router.runSystemTurn('autotelic', '自驱', 'test')
  await router.runSubagentTurn('test', 'title', 'prompt')
  await router.subagentFor('plugin')()
  bots.pop()
  await assert.rejects(router.runSystemTurn('autotelic', '复盘', 'test'), /非沙盒/)
  assert.deepEqual(calls, ['message:sandbox', 'system:qq', 'subagent:qq', 'plugin:qq'])
})

test('冷启动只为映射命中的账号和实例创建引擎，重载淘汰上一代回调', async () => {
  const bots = ['a', 'b'].map(id => ({ platform: 'qq', id, selfId: id, status: 'online' }))
  const created = []
  const disposed = []
  const binding = (instance, controller = new AbortController()) => ({
    instance, uuid: instance || 'base', lifetime: controller.signal, run: fn => fn(),
  })
  const old = new AbortController()
  const instances = [binding(''), binding('game', old)]
  const room = 'group:123#qq/b'
  const gate = Promise.withResolvers()
  const engines = createChatEngines({
    registry: { get: id => bots.find(bot => bot.id === id), list: () => bots },
    instances: () => instances,
    openStore: instance => ({
      accountForSession: id => id === 'saved' && instance === 'game' ? { platform: 'qq', botId: 'b' } : null,
    }),
    create(bot, scope, owner) {
      created.push([bot().id, owner.uuid])
      return {
        bot, scope,
        dispose: () => disposed.push(owner),
        chatOfSession: id => id === 'saved' && owner.instance === 'game' ? room : '',
        sessions: () => ({ [room]: { sessionId: owner.uuid } }),
        async pending() {
          await gate.promise
          return engines.ofRoom(room)
        },
      }
    },
    log: { info() {} },
  })
  assert.equal(engines.router.chatOfSession('unknown'), '')
  assert.deepEqual(created, [])
  assert.equal(engines.router.chatOfSession('saved'), room)
  assert.deepEqual(created, [['b', 'game']])
  const pending = engines.list()[0].pending()
  old.abort()
  assert.equal(disposed.length, 1)
  assert.equal(engines.list().length, 0)
  instances[1] = binding('game')
  assert.equal(engines.router.chatOfSession('saved'), room)
  gate.resolve()
  assert.equal(await pending, undefined)
  assert.deepEqual(engines.router.sessions(), {})
  assert.equal(engines.instanceSessions().game[room].sessionId, 'game')
  engines.router.dispose()
  assert.equal(disposed.length, 2)
})

test('回合内续办只进入原代聊天，普通入站不限制匹配的聊天实例', async () => {
  const bot = { platform: 'qq', id: 'one' }
  const binding = (uuid, lifetime) => ({ uuid, lifetime, run: fn => fn() })
  const life = new AbortController()
  const root = binding('home', life.signal)
  const other = binding('work', new AbortController().signal)
  const next = binding('home', new AbortController().signal)
  const engines = createChatEngines({
    registry: { get: () => bot },
    log: { info() {} },
    create: () => ({
      async resume() {
        await Promise.resolve()
        assert.equal(engines.canContinue({ ...root }), true)
        assert.equal(engines.canContinue(other), false)
        life.abort()
        assert.equal(engines.canContinue(root), false)
        assert.equal(engines.canContinue(next), false)
      },
      dispose() {},
    }),
  })
  await engines.hubFor(bot, root).resume()
  assert.equal(engines.canContinue(next), true)
  assert.equal(engines.canContinue(other), true)
})
