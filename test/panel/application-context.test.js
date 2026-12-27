import { filterGroup } from '../helpers/canvas-filter.js'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context as CordisContext } from 'cordis'
import { Context } from '../../src/core/module/context/runtime.ts'
import { createPluginContext } from '../../src/core/module/context/plugin-context.ts'
import {
  bindApplication,
  linkServices,
  renderComponents,
} from '../../src/core/module/context/application.ts'
import { createModuleEvents } from '../../src/core/module/kernel/events.ts'
import { ServiceRegistry } from '../../src/core/service/registry.ts'
import { botCollection } from '../../src/core/bot/instance/registry.ts'
import { consumeTurnRequest } from '../../src/core/pipeline/turn-request.ts'
import { runCommandTool } from '../../src/core/module/kernel/command-tool.ts'
import { sessionOwner } from '../../src/core/llm/session-turn.ts'
import { Pipeline } from '../../src/core/pipeline/index.ts'

async function setup(t, bots = [], commandTool = undefined) {
  const components = new Map()
  const root = new Context()
  const services = new ServiceRegistry()
  const unlink = linkServices(root, services)
  const pipeline = new Pipeline()
  const unbind = bindApplication(pipeline, root)
  const events = createModuleEvents((_, event, error) => assert.fail(event + ': ' + error))
  const controller = new AbortController()
  const cleanups = new Set()
  const track = (fn) => {
    const off = () => {
      if (cleanups.delete(off)) return fn()
    }
    cleanups.add(off)
    return off
  }
  const ctx = await createPluginContext(
    {
      id: 'demo',
      signal: controller.signal,
      config: () => ({}),
      settings: () => ({}),
      has: () => false,
      use: () => null,
      on: (event, fn, options) => track(events.subscribe('demo', event, fn, options)),
      onDispose: track,
      later: (ms, fn) => {
        const timer = setTimeout(fn, ms)
        return track(() => clearTimeout(timer))
      },
    },
    {
      commandTool,
      pipeline,
      services,
      bots: botCollection(bots),
      components,
      hostContext: root,
      dispatch: events.dispatch,
    },
  )
  const stop = () => {
    controller.abort()
    for (const fn of [...cleanups].reverse()) fn()
  }
  t.after(async () => {
    stop()
    unbind()
    unlink()
    await root.stop()
  })
  return { root, ctx, pipeline, stop, components }
}

test('once survives a nonmatching event, unsubscribes before re-entry and obeys prepend', async (t) => {
  const { ctx } = await setup(t)
  const view = ctx.platform('nextchat').self('42')
  const hits = []
  const session = { platform: 'nextchat', selfId: '42', type: 'group' }
  ctx.on('tick', () => hits.push('all'))
  view.once(
    'tick',
    () => {
      hits.push('once')
      ctx.emit(session, 'tick')
    },
    true,
  )
  ctx.emit({ ...session, selfId: '43' }, 'tick')
  ctx.emit(session, 'tick')
  assert.deepEqual(hits, ['all', 'once', 'all', 'all'])
})

test('debounce coalesces the last arguments and supports manual and instance disposal', async (t) => {
  const { ctx, stop } = await setup(t)
  const calls = []
  const run = ctx.debounce((...args) => calls.push(args), 1)
  run('first')
  run('last', 2)
  await new Promise((resolve) => setTimeout(resolve, 12))
  run('cancel')
  run.dispose()
  run('after dispose')
  const other = ctx.debounce(() => calls.push('leak'), 1)
  other()
  stop()
  other()
  await new Promise((resolve) => setTimeout(resolve, 12))
  assert.deepEqual(calls, [['last', 2]])
})

test('Session selectors, option parsing and message matching run in the host pipeline', async (t) => {
  const { root, ctx, pipeline } = await setup(t)
  const session = {
    platform: 'nextchat',
    selfId: '42',
    userId: 'a',
    guildId: 'g',
    channelId: 'c',
    type: 'group',
    authority: 4,
  }
  const view = ctx.platform('nextchat').self('42').exclude(ctx.user('b'))
  const reference = root.platform('nextchat').self('42').exclude(root.user('b'))
  for (const s of [session, { ...session, userId: 'b' }, { ...session, selfId: '0' }])
    assert.equal(view.filter(s), reference.filter(s))
  view
    .command('lookup <name:string>', 'query')
    .option('limit', '-n <count:number>')
    .action(({ options }, name) => [options.limit, name])
  const found = await pipeline.dispatch({ ...session, content: '/lookup -n 3 "two words"' })
  assert.deepEqual(found.value, [3, 'two words'])
  view.match(/^hello (.*)$/, (_, captures) => 'hi ' + captures[1])
  assert.equal((await pipeline.dispatch({ ...session, content: 'hello world' })).value, 'hi world')
})

test('injected command follows provider removal and later reactivation', async (t) => {
  const { ctx, root, pipeline } = await setup(t)
  const seen = []
  ctx.inject(['example'], (child) => {
    seen.push(child.get('example').id)
    child.command('feature').action(() => 'yes')
    child.on('dispose', () => seen.push('off'))
  })
  const first = ctx.provide('example', { id: 1 })
  await root.lifecycle.flush()
  assert.equal((await pipeline.dispatch({ content: '/feature', authority: 1 })).value, 'yes')
  first()
  await root.lifecycle.flush()
  assert.equal((await pipeline.dispatch({ content: '/feature' })).handled, false)
  ctx.provide('example', { id: 2 })
  await root.lifecycle.flush()
  assert.deepEqual(seen, [1, 'off', 2])
})

test('component rendering uses the same application as plugin registration', async (t) => {
  const { ctx, pipeline, stop, components } = await setup(t)
  const off = ctx.component('demo-greet', (attrs) => 'Hello ' + attrs.name)
  assert.deepEqual([...components.values()], ['demo-greet'])
  const nodes = [{ type: 'demo-greet', attrs: { name: 'A' }, children: [] }]
  assert.equal(
    (await renderComponents(pipeline, nodes, { type: 'send' }))[0].attrs.content,
    'Hello A',
  )
  off()
  assert.equal(await renderComponents(pipeline, nodes, {}), nodes)
  assert.equal(components.size, 0)
  ctx.component('demo-greet', () => 'again')
  stop()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(components.size, 0)
})

test('set activates an earlier inject and isolated registrations remain separate', async (t) => {
  const { ctx, root } = await setup(t)
  const isolated = ctx.isolate('probe')
  const seen = []
  ctx.inject(['probe'], (child) => {
    seen.push(child.probe)
    child.on('dispose', () => seen.push('off'))
  })
  const off = isolated.set('probe', 'private')
  await root.lifecycle.flush()
  assert.equal(isolated.get('probe'), 'private')
  assert.equal(ctx.get('probe'), null)
  const stop = ctx.set('probe', 'public')
  await root.lifecycle.flush()
  assert.deepEqual(seen, ['public'])
  stop()
  await root.lifecycle.flush()
  assert.deepEqual(seen, ['public', 'off'])
  assert.equal(isolated.probe, 'private')
  off()
})

test('root, class plugins, ready and chained events use their public context', async (t) => {
  const { ctx, root } = await setup(t)
  assert.equal(ctx.root, ctx.root.root)
  assert.equal(ctx.root, ctx.app)
  assert.equal(ctx.root.bots, ctx.bots)
  assert.equal(ctx.platform('demo').root, ctx.root)
  const calls = []
  class Feature {
    constructor(child, config) {
      calls.push(config.name)
      child.on('ready', () => {
        calls.push('ready')
      })
      child.on('dispose', () => {
        calls.push('off')
      })
    }
  }
  const fork = ctx.plugin(Feature, { name: 'init' })
  await root.start()
  await root.lifecycle.flush()
  await fork.dispose()
  await root.lifecycle.flush()
  assert.deepEqual(calls, ['init', 'ready', 'off'])
  ctx.on('number', (x) => x + 1)
  ctx.on('number', (x) => x * 2)
  assert.equal(ctx.chain('number', 3), 8)
  assert.equal(await ctx.waterfall('number', 3), 8)
})

test('broadcast uses assigned channels, silent flags and original platform receipts', async (t) => {
  const sent = []
  const bot = {
    platform: 'demo',
    id: 'adapter',
    selfId: '42',
    status: 'online',
    sendMessage: async (id, message) => {
      sent.push([id, message])
      return ['receipt-' + id]
    },
  }
  const { ctx } = await setup(t, [bot])
  ctx.provide('database', {
    get: async () =>
      [
        ['open', '42', 0],
        ['quiet', '42', 4],
        ['other', '9', 0],
        ['unassigned', '', 0],
      ].map(([id, assignee, flag]) => ({
        platform: 'demo',
        botId: 'adapter',
        kind: 'group',
        id,
        assignee,
        flag,
      })),
  })
  assert.deepEqual(await ctx.broadcast('one'), ['receipt-open'])
  assert.deepEqual(await ctx.broadcast(['demo:quiet'], 'two', true), ['receipt-quiet'])
  assert.deepEqual(await ctx.broadcast(['demo:other'], 'three', true), [])
  assert.deepEqual(sent, [
    ['open', 'one'],
    ['quiet', 'two'],
  ])
})

test('native command registry, subcommands, option permissions and shortcuts share the dispatch path', async (t) => {
  const { ctx, pipeline } = await setup(t)
  const events = []
  ctx.on('command-added', (cmd) => events.push(cmd.name))
  const group = ctx.command('group', { authority: 1 })
  group
    .subcommand('.lookup <key:string>', '查找')
    .option('admin', '-a', { authority: 4 })
    .action(({ options }, key) => key + (options.admin ? '!' : ''))
    .shortcut('quick lookup', { args: ['alpha'] })
  const send = (content, authority = 1) =>
    pipeline.dispatch({ content, authority, type: 'private', isDirect: true })
  assert.deepEqual(events, ['group', 'group.lookup'])
  assert.equal(ctx.$commander.get('group.lookup').parent.name, 'group')
  assert.equal((await send('/group.lookup -a x', 4)).value, 'x!')
  assert.notEqual((await send('/group.lookup -a x')).value, 'x!')
  assert.equal((await send('quick lookup')).value, 'alpha')
  assert.equal(ctx.satori.bots, ctx.bots)
})

test('plugin contexts expose the host facilities of the Cordis 4 root', async (t) => {
  const { ctx, root } = await setup(t)
  assert.ok(root instanceof CordisContext)
  const keys = new Set([
    ...'reflect scope registry lifecycle baseDir filter app options waterfall chain before extend isolate intercept'.split(
      ' ',
    ),
  ])
  assert.equal(ctx.root, ctx.app)
  assert.equal(root[CordisContext.root], root)
  for (const key of keys) {
    assert.equal(typeof ctx[key], typeof root[key], key)
    assert.equal(ctx[key] == null, root[key] == null, key)
  }
  assert.equal('bot' in ctx, false)
})

test('model declarations made before database startup reach current and replacement drivers', async (t) => {
  const { ctx, root } = await setup(t)
  const tables = []
  ctx.model.extend('probe', { id: 'unsigned' }, { primary: 'id' })
  const off = ctx.provide('database', {
    extend(name) {
      tables.push(name)
    },
  })
  await root.lifecycle.flush()
  assert.deepEqual(tables, ['probe'])
  off()
  await root.lifecycle.flush()
  ctx.provide('database', {
    extend(name) {
      tables.push(name)
    },
  })
  await root.lifecycle.flush()
  assert.deepEqual(tables, ['probe', 'probe'])
})

test('派生和丛生子指令共享前缀、参数、权限、目录与卸载', async (t) => {
  const { ctx, pipeline } = await setup(t)
  const send = async (content, authority = 1) =>
    (await pipeline.dispatch({ content, authority })).value
  const first = ctx.command('消息.文本 <value:text>', '发送文字').action((_, v) => v)
  const second = ctx.command('消息/测试', '测试消息').action(() => 'ok')
  ctx.command('消息.管理', '管理', { authority: 4 }).action(() => 'admin')
  assert.equal(await send('消息'), '当前子指令有：\n文本：发送文字\n测试：测试消息')
  assert.match(await send('/消息', 4), /管理/)
  assert.equal(await send('文本 foo'), undefined)
  assert.equal(await send('消息.文本 a b'), 'a b')
  assert.equal(await send('/消息    文本 a b'), 'a b')
  assert.equal(await send('测试'), 'ok')
  assert.equal(await send('消息 测试'), 'ok')
  assert.equal(await send('/消息 测试'), 'ok')
  assert.equal(await send('/消息 管理'), undefined)
  assert.equal(await send('消息 管理', 4), 'admin')
  pipeline.setCommandOverrides(() => ({ '消息.测试': { disabledNames: ['测试'] } }))
  assert.equal(await send('测试'), undefined)
  assert.equal(await send('消息 测试'), 'ok')
  pipeline.config.commandPrefixes = ['!']
  assert.equal(await send('消息 测试'), undefined)
  assert.equal(await send('!消息 测试'), 'ok')
  first.dispose()
  second.dispose()
  assert.equal(await send('!消息'), undefined)
})
test('父指令动作只处理自身，子级优先处理剩余参数', async (t) => {
  const { ctx, pipeline } = await setup(t)
  const parent = ctx.command('foo [value:text]').action((_, v) => v || 'root')
  parent.subcommand('/bar <n:integer>').action((_, n) => n + 1)
  parent.subcommand('.baz').action(() => 'baz')
  const send = async (content) => (await pipeline.dispatch({ content })).value
  assert.equal(await send('foo'), 'root')
  assert.equal(await send('/foo hello'), 'hello')
  assert.equal(await send('bar 1'), 2)
  assert.equal(await send('foo bar 2'), 3)
  assert.equal(await send('foo baz'), 'baz')
  assert.equal(await send('baz'), undefined)
  assert.deepEqual(pipeline.parseCommand('/foo bar 3'), {
    prefix: '/',
    command: 'foo.bar',
    args: '3',
  })
  parent.dispose()
  assert.equal(await send('/foo'), undefined)
})

test('插件会话请求只消费一次，群与账号独立限频，私聊、自身和卸载后拒绝', async (t) => {
  const { ctx, pipeline, stop } = await setup(t)
  const s = {
    bot: { id: 'a', platform: 'qq', selfId: '100' },
    type: 'group',
    userId: '200',
    channelId: '42',
    content: '谁 @ 我了？',
  }
  const log = []
  ctx.middleware((session, next) => {
    log.push(ctx.requestTurn(session))
    return next()
  })
  pipeline.onLlm((session) => {
    log.push(consumeTurnRequest(session), consumeTurnRequest(session))
  })
  await pipeline.dispatch(s)
  assert.deepEqual(log, [true, true, false])
  assert.equal(ctx.requestTurn({ ...s }), false)
  assert.equal(ctx.requestTurn({ ...s, channelId: '43' }), true)
  assert.equal(ctx.requestTurn({ ...s, bot: { ...s.bot, id: 'b' } }), true)
  assert.equal(ctx.requestTurn({ ...s, channelId: '44', type: 'private' }), false)
  assert.equal(ctx.requestTurn({ ...s, channelId: '44', userId: '100' }), false)
  const later = Date.now() + 31000
  t.mock.method(Date, 'now', () => later)
  assert.equal(ctx.requestTurn({ ...s }), true)
  stop()
  assert.equal(ctx.requestTurn({ ...s, channelId: '45' }), false)
})

test('指令调用真实会话工具，动态验权、过滤器及作用域结束后拒绝', async (t) => {
  const bot = { platform: 'qq', id: 'a', selfId: '11111', status: 'online' }
  const target = { platform: 'qq', type: 'private', botId: 'a', id: '22222' }
  const s = {
    bot,
    target,
    platform: 'qq',
    selfId: bot.selfId,
    userId: '22222',
    messageId: '8',
    channelId: '22222',
    type: 'private',
    authority: 5,
    content: '/验收 官方余额',
  }
  let level = 5,
    call,
    hit = 0
  const cfg = { enabled: true }
  const { set, allows } = filterGroup('balance', bot)
  const balance = { key: 'balance', moduleId: 'balance', source: 'user', def: {}, tools: [
    { name: 'balance_now', description: '查余额', execute(args) { hit++; return { message: args.source } } },
  ] }
  const registry = createContributions(new Map([[balance.key, balance]]), () => cfg, assert.fail, assert.fail, allows)
  const invoke = (s, name, args) =>
    runCommandTool(
      s,
      name,
      args,
      () => cfg,
      (where) => {
        assert.deepEqual(where.actors(), ['22222'])
        assert.deepEqual(where.target, target)
        assert.equal(where.session.authority, 5)
        assert.equal(where.chat.chatId, 'private:22222#qq/a')
        assert.equal(where.session.messageId, '8')
        assert.equal(sessionOwner(where.sessionId), true)
        return registry.buildTools(where)
      },
      { read: () => level },
    )
  const { ctx, pipeline } = await setup(t, [bot], invoke)
  ctx.command('验收.官方余额').action(async (argv) => {
    call = argv.callTool
    assert.equal((await call('qq_api_call')).ok, false)
    set({ field: 'userId', op: 'eq', value: '44444' })
    assert.equal((await call('balance_now', { source: 'official' })).ok, false)
    set({ field: 'userId', op: 'eq', value: '22222' })
    assert.equal((await call('balance_now', { source: 'official' })).message, 'official')
    level = 1
    assert.equal((await call('balance_now')).ok, false)
  })
  await pipeline.dispatch(s)
  assert.equal(hit, 1)
  level = 5
  assert.equal((await call('balance_now')).ok, false)
  assert.equal((await invoke({ ...s, authority: 1 }, 'balance_now', {})).ok, false)
  assert.equal(
    (await invoke({ ...s, target: { ...target, id: '33333' } }, 'balance_now', {})).ok,
    false,
  )
  cfg.debug = true
  assert.equal((await invoke(s, 'balance_now', {})).ok, false)
  assert.equal(hit, 1)
})
