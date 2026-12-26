import { indexChatPolicies } from '../../src/core/module/kernel/chat-policy.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempV2Dir } from '../helpers/v2-data.js'
import { bindInstances, emptyTree } from '../../src/core/config/canvas/tree.ts'
import { copySettings } from '../../src/core/config/canvas/clone.ts'
import { createModules } from '../../src/core/module/index.ts'
import { groupState } from '../../src/core/module/kernel/groups.ts'
import { compileCondition, createGroupAccess } from '../../src/core/module/kernel/group-access.ts'
import { withRenderTarget, withReplyActors } from '../../src/core/module/context/execution.ts'
import { Pipeline } from '../../src/core/pipeline/index.ts'
import { Session } from '../../src/core/pipeline/session.ts'
import * as filter from '../../packages/modules/filter/index.ts'

const eq = (field, value, op = 'eq') => ({ field, op, value })
const user = eq('userId', 'alice')
const platform = eq('platform', 'sandbox')
const treeFor = (...keys) => bindInstances(emptyTree(), keys.map(key => {
  const [id, instance = ''] = key.split('@')
  return { id, instance, uuid: randomUUID() }
}))
function add(tree, label, parentId = tree.rootId) {
  const id = randomUUID()
  tree.groups.push({ id, label, parentId, order: 20 + tree.groups.length, enabled: true })
  return id
}
const place = (tree, key, groupId) => {
  const [moduleId, instance = ''] = key.split('@')
  const row = tree.instances.find(r => r.moduleId === moduleId && r.instance === instance)
  row.groupId = groupId
  return row.id
}
const bot = { platform: 'sandbox', id: 'one', selfId: '987', status: 'online' }
const message = { platform: 'sandbox', botId: bot.id, type: 'group', channelId: '123', userId: 'alice', authority: 4 }

test('缺失字段在否定条件下仍未知，独立分支明确成立时才放行', () => {
  const known = new Set()
  const login = { platform: 'sandbox' }
  for (const rule of [user, { not: user }, eq('userId', 'alice', 'neq'), eq('userId', ['alice'], 'notIn')]) {
    assert.equal(compileCondition(rule, known)(login), undefined)
    assert.equal(compileCondition({ any: [rule, platform] }, known)(login), true)
    assert.equal(compileCondition({ all: [rule, platform] }, known)(login), undefined)
    assert.equal(compileCondition({ all: [rule, { not: platform }] }, known)(login), false)
  }
  assert.equal(compileCondition({ all: [user, { not: user }] }, known)(message), false)
  assert.equal(compileCondition(eq('authority', 4, 'gte'), known)(message), true)
  assert.equal(compileCondition(eq('userId', ['alice', 'bob'], 'in'), known)(message), true)
  for (const rule of [{}, { any: [] }, { all: [] }, { not: null }, { not: user, any: [platform] },
    eq('invalid', '1'), eq('authority', 9), eq('userId', 'a', 'gte'), { all: Array(300).fill(user) }])
    assert.throws(() => compileCondition(rule, known), /过滤条件无效/)
})

test('连接路径、根和插件路径取交集，频道绑定实例 UUID、登录账号及会话类型', () => {
  const tree = treeFor('gateway', 'filter', 'filter@channel', 'filter@user', 'app', 'other')
  const link = add(tree, '连接')
  const folder = add(tree, '应用')
  const child = add(tree, '子分组', folder)
  const adapterId = place(tree, 'gateway', link)
  place(tree, 'filter@channel', link)
  place(tree, 'filter@user', folder)
  place(tree, 'app', child)
  const channel = { adapterId, platform: bot.platform, selfId: bot.selfId, type: 'group', channelId: '123' }
  const rule = eq('channel', channel)
  const cfg = { modules: { filter: { enabled: true } }, ext: { filter: { rule: platform, instances: [
    { id: 'channel', config: { rule } }, { id: 'user', config: { rule: user } },
  ] } } }
  let state = groupState(tree)
  let selfId = bot.selfId
  const { allows, error } = createGroupAccess({ config: () => cfg, state: () => state,
    bot: () => ({ selfId }), instanceOf: () => 'gateway' })
  assert.ok(allows('app', message))
  assert.ok(allows('other', { ...message, userId: 'bob' }))
  assert.ok(!allows('app', { ...message, userId: 'bob' }))
  assert.ok(!allows('app', { ...message, actors: () => ['alice', 'bob'] }))
  for (const change of [{ type: 'private' }, { channelId: '456' }, { platform: 'qq' }, { channelId: undefined }])
    assert.ok(!allows('other', { ...message, ...change }))
  assert.equal(compileCondition({ not: rule }, state.identities)({ ...channel, selfId: 'changed' }), undefined)
  selfId = 'another'
  assert.ok(!allows('app', message))
  selfId = bot.selfId
  channel.guildId = 'guild'
  state = groupState(tree)
  const target = { platform: bot.platform, botId: bot.id, type: 'group', id: '123' }
  assert.ok(!allows('other', { target }))
  withReplyActors(target, ['alice'], () => 4, () => {
    assert.ok(allows('other', { target }))
    assert.ok(!allows('other', { target, guildId: 'another' }))
    assert.ok(!allows('other', { target: { ...target, id: '456' } }))
    assert.ok(!allows('other', { target: { ...target, botId: 'two' } }))
  }, 'guild')
  assert.ok(!allows('other', { target }))
  const copy = copySettings({ rule }, '', [{ key: 'rule' }], new Map(), true)
  assert.equal(copy.rule.value.pending, true)
  assert.throws(() => compileCondition(copy.rule, state.identities))
  assert.equal(channel.pending, undefined)
  tree.instances = tree.instances.filter(r => r.id !== adapterId)
  state = groupState(tree)
  assert.match(error('filter@channel'), /过滤条件无效/)
  tree.instances = tree.instances.filter(r => r.instance !== 'user')
  state = groupState(tree)
  assert.match(error('filter@user'), /映射/)
  assert.ok(!allows('other', message))
})

async function setup(t) {
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'canvas-access-'))
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const tree = treeFor('filter', 'probe', 'global', 'subscriptions')
  const branch = add(tree, '局部')
  place(tree, 'filter', branch)
  place(tree, 'probe', add(tree, '嵌套', branch))
  const pipeline = new Pipeline()
  let cfg = { modules: { subscriptions: { enabled: true }, filter: { enabled: true }, probe: { enabled: true }, global: { enabled: true } },
    ext: { filter: { rule: user } } }
  const log = [], warnings = []
  let probe, rootContext, subscriptionAccess
  const mods = createModules({
    version: 'test', getConfig: () => cfg, setConfig: next => { cfg = next },
    core: { pipeline, bot }, readGroups: () => tree,
    logger: { child: () => ({ info() {}, debug() {}, error() {}, warn: (...args) => warnings.push(args.join(' ')) }) },
    builtins: [{ ...filter, id: 'filter' },
      { id: 'subscriptions', apply(ctx) { subscriptionAccess = ctx.subscriptionAccess } },
      ...['probe', 'global'].map(id => ({ id, apply(ctx) {
      for (const event of ['message', 'login-added', 'guild-member-added', 'config'])
        ctx.on(event, () => { log.push(id + '/' + event) })
      if (id !== 'probe') { rootContext = ctx; return }
      probe = ctx
      ctx.command('echo').action(() => { log.push('command') })
      ctx.on('check', () => true)
      ctx.on('append', text => text + '!')
      ctx.renderer.register('voice', () => 'ok')
      ctx.tool(() => ({ name: 'demo', description: '测试', parameters: { type: 'object', properties: {} },
        execute: () => 'done' }))
    } }))],
  })
  t.after(() => mods.dispose())
  await mods.boot()
  assert.ok(probe, warnings.join('\n'))
  const set = rule => { cfg = { ...cfg, ext: { filter: { rule } } } }
  const session = userId => new Session({ bot, pipeline, type: 'group', userId, channelId: '123', content: '/echo' })
  return { mods, log, probe, rootContext, subscriptions: () => subscriptionAccess, tree, branch, set, pipeline, session, cfg: () => cfg }
}

test('同一事件逐实例分发，缺字段阻止上线通知，配置生命周期独立，移动即时生效', async t => {
  const { mods, log, tree, set, cfg } = await setup(t)
  await mods.emitAsync('message', message)
  await mods.emitAsync('guild-member-added', { ...message, userId: 'bob' })
  await mods.emitAsync('login-added', { bot })
  await mods.emitAsync('config', cfg(), cfg())
  assert.deepEqual(log.sort(), ['global/config', 'global/guild-member-added', 'global/login-added',
    'global/message', 'probe/config', 'probe/message'])
  log.length = 0
  assert.equal(await mods.claim('check', message), true)
  assert.equal(await mods.claim('check', { bot }), false)
  assert.equal(mods.filterSync('append', 'x', message), 'x!')
  assert.equal(await mods.filter('append', 'x', { bot }), 'x')
  set({ not: user })
  place(tree, 'filter', tree.rootId)
  await mods.refreshGroups()
  await mods.emitAsync('message', message)
  assert.deepEqual(log, [])
  set({ any: [] })
  assert.ok(!mods.accepts('global', message))
  assert.match(mods.status().find(m => m.id === 'filter').configError, /过滤条件无效/)
})

test('指令、工具及主动发送遵循分组限制，旧工具在执行前再次校验', async t => {
  const { mods, probe, pipeline, log, set, session, cfg } = await setup(t)
  await pipeline.dispatch(session('bob'))
  await pipeline.dispatch(session('alice'))
  assert.deepEqual(log, ['command'])
  assert.equal(mods.buildTools({ ...message, userId: 'bob' }).length, 0)
  set(eq('authority', 2, 'lte'))
  const mixed = { ...message, actors: () => ['alice', 'bob'],
    session: { ...message, authority: 1, participantRanks: [1, 4] } }
  assert.equal(mods.buildTools(mixed).length, 0)
  set(user)
  const [tool] = mods.buildTools(message)
  assert.equal(await tool.execute({}), 'done')
  assert.equal(probe.root.config.ext.filter, undefined)
  probe.root.update(current => {
    assert.equal(current.ext.filter, undefined)
    current.ext.filter = { rule: platform }
    return current
  })
  assert.deepEqual(cfg().ext.filter.rule, user)
  await assert.rejects(async () => probe.bots.get('one', 'sandbox').sendMessage('123', 'test'), /分组/)
  for (const [id, allowed] of [['alice', true], ['bob', false]]) {
    await withRenderTarget(session(id), async () => {
      assert.equal(probe.renderer.has('voice'), allowed)
      const output = await probe.renderer.renderOnly('<voice>secret</voice>')
      assert.equal(output.length, Number(allowed))
    })
  }
  set(eq('userId', 'bob'))
  assert.equal((await tool.execute({})).ok, false)
})

test('订阅中心单独核对来源和自身路径，普通插件不能查询其他实例的限制', async t => {
  const { mods, probe, rootContext, subscriptions, tree, branch } = await setup(t)
  const blocked = { ...message, userId: 'bob' }
  assert.throws(() => probe.subscriptionAccess, /without inject/)
  assert.throws(() => rootContext.subscriptionAccess, /without inject/)
  assert.equal(subscriptions()('global', blocked), true)
  assert.equal(subscriptions()('probe', blocked), false)
  const original = subscriptions()
  place(tree, 'filter', tree.rootId)
  await mods.refreshGroups()
  assert.equal(original('global', blocked), false)
  assert.equal(subscriptions()('global', blocked), false)
  assert.equal(subscriptions()('global', message), true)
})

test('合并回复在实际渲染时逐人复核权限，不跨频道或账号沿用身份', async t => {
  const { set, probe, session } = await setup(t)
  const origin = session('alice')
  set(eq('authority', 4, 'gte'))
  let rank = 4
  await withReplyActors(origin.target, ['alice', 'bob'], user => user === 'alice' ? 5 : rank, async () => {
    const render = data => withRenderTarget(data, () => probe.renderer.renderOnly('<voice>测试</voice>'))
    assert.equal((await render(origin)).length, 1)
    for (const change of [{ id: '456' }, { botId: 'other' }]) {
      const target = { ...origin.target, ...change }
      assert.equal((await render({ target, bot: { ...bot, id: target.botId } })).length, 0)
    }
    rank = 3
    assert.equal((await render(origin)).length, 0)
  })
})

test('串行事件在等待中撤销资格时跳过后续监听器，临时放开也不追加监听器', async t => {
  const { set, probe, mods, rootContext } = await setup(t)
  const calls = []
  const pass = eq('userId', 'alice')
  const deny = eq('userId', 'bob')
  for (const name of ['before-parse', 'before-send', 'serial-test', 'waterfall-test', 'filter-test']) {
    set(pass)
    probe.on(name, async () => { await Promise.resolve(); set(deny) })
    probe.on(name, () => { calls.push(name) })
    if (name === 'before-parse') await mods.emitAsync(name, message)
    if (name === 'before-send') await mods.claim(name, message)
    if (name === 'serial-test') await probe.serial(name, message)
    if (name === 'waterfall-test') await probe.waterfall(name, 'start', message)
    if (name === 'filter-test') await mods.filter(name, 'start', message)
  }
  set(deny)
  rootContext.on('opening', async () => { await Promise.resolve(); set(pass) })
  probe.on('opening', () => { calls.push('new') })
  await mods.claim('opening', message)
  assert.deepEqual(calls, [])
  await mods.claim('opening', message)
  assert.deepEqual(calls, ['new'])
})

test('等待渲染期间修改分组规则，丢弃迟到的内容且不再启动下一份渲染', async t => {
  const { set, probe, session } = await setup(t)
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  let attempts = 0
  probe.renderer.register('later', () => {
    attempts++
    started.resolve()
    return pending.promise
  })
  probe.renderer.register('later', () => { attempts++; return '第二份' })
  const output = withRenderTarget(session('alice'), () => probe.renderer.renderOnly('前<later/>后'))
  await started.promise
  set(eq('userId', 'bob'))
  pending.resolve('第一份')
  assert.equal((await output).map(row => row.attrs.content).join(''), '前后')
  assert.equal(attempts, 1)
})

test('根聊天跳过无过滤、仅过滤和含适配器的旁支，按树序递归选一条策略路径', () => {
  const tree = treeFor('chat', 'llm', 'persona', 'filter', 'filter@second', 'filter@third',
    'filter@only', 'adapter-another', 'persona@open', 'persona@locked', 'persona@alice',
    'llm@child', 'llm@other')
  const open = add(tree, '无条件')
  place(tree, 'persona@open', open)
  place(tree, 'filter@only', add(tree, '仅过滤器'))
  const locked = add(tree, '另一机器人')
  for (const key of ['filter', 'adapter-another', 'persona@locked']) place(tree, key, locked)
  const first = add(tree, '用户')
  for (const key of ['filter@second', 'persona@alice']) place(tree, key, first)
  place(tree, 'llm@child', add(tree, '子分支模型', first))
  const other = add(tree, '平台')
  for (const key of ['filter@third', 'llm@other']) place(tree, key, other)
  const state = groupState(tree)
  const instances = values => Object.entries(values).map(([id, config]) => ({ id, config, detached: true }))
  const model = name => ({ provider: 'fake', model: name })
  const ext = {
    filter: { rule: platform, instances: instances({ only: { rule: platform }, second: { rule: user }, third: { rule: platform } }) },
    persona: { personaId: 'home', instances: instances({
      open: { personaId: 'open' }, locked: { personaId: 'locked' }, alice: { personaId: 'alice' },
    }) },
    llm: { ...model('root'), instances: instances({ child: model('child'), other: model('other') }) },
  }
  const cfg = { modules: { filter: { enabled: true } }, ext }
  const live = new Map([...state.placement].map(([key, row]) =>
    [key, { instance: key.split('@')[1], moduleId: row.id, key, def: { scoped: true }, exports: {} }]))
  for (const rec of live.values()) {
    const config = ext[rec.moduleId]
    if (!['persona', 'llm'].includes(rec.moduleId)) continue
    const data = rec.instance ? config.instances.find(row => row.id === rec.instance).config : config
    const values = rec.moduleId === 'llm' ? { model: model(data.model) } : { personaId: data.personaId }
    rec.chatDefaults = { values, generation: Symbol() }
  }
  live.delete('adapter-another')
  const access = createGroupAccess({
    state: () => state, config: () => cfg, instanceOf() {}, bot: () => bot,
  })
  const select = indexChatPolicies(state, id => id === 'adapter-another', live)
  const resolve = (event, api) => {
    const choice = select('chat', event, access, api)
    return [choice.personaId, choice.model.model]
  }
  assert.deepEqual(resolve(message), ['alice', 'child'])
  assert.deepEqual(resolve(message, key => key === 'llm@child' && model('by-api')), ['alice', 'by-api'])
  assert.deepEqual(resolve({ ...message, userId: 'bob' }), ['home', 'other'])
  live.delete('llm@child')
  assert.deepEqual(resolve(message), ['alice', 'root'])
  live.delete('persona@alice')
  assert.deepEqual(resolve(message), ['home', 'other'])
  live.delete('llm@other')
  assert.deepEqual(resolve(message), ['home', 'root'])
})
