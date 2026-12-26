import { writeFileSync } from 'node:fs'
import * as voice from '../../packages/modules/voice/index.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempV2Dir } from '../helpers/v2-data.js'
import { bindInstances, emptyTree } from '../../src/core/config/canvas/tree.ts'
import { createModules } from '../../src/core/module/index.ts'
import { renderComponents } from '../../src/core/module/context/application.ts'
import { wrapAdapterBot } from '../../src/core/bot/instance/bot.ts'
import { createSendEvents } from '../../src/core/bot/send-events.ts'
import { Pipeline } from '../../src/core/pipeline/index.ts'

async function setup(t) {
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'canvas-xml-'))
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const pipeline = new Pipeline()
  const contexts = {}
  const warnings = [], requests = [], sent = [], receipts = [], before = []
  const tree = bindInstances(emptyTree(), ['speaker', 'speaker@game', 'speaker@work', 'sender', 'sender@game'].map(key => {
    const [id, instance = ''] = key.split('@')
    return { id, instance, uuid: randomUUID() }
  }))
  const game = { id: randomUUID(), parentId: tree.rootId, label: '游戏', order: 5, enabled: true }
  const work = { ...game, id: randomUUID(), label: '工作', order: 6 }
  tree.groups.push(game, work)
  for (const row of tree.instances) {
    if (row.instance === 'game') row.groupId = game.id
    if (row.instance === 'work') row.groupId = work.id
  }
  const bot = wrapAdapterBot({
    id: 'one', selfId: '123', platform: 'sandbox', status: 'online', supports: () => true,
    async sendMessage(id, payload) {
      sent.push(payload)
      return { id: String(sent.length) }
    },
  }, {
    allowed: () => true,
    transform: (nodes, _, event) => renderComponents(pipeline, nodes, event),
    events: createSendEvents(async (_, event) => {
      before.push(event)
      if (event.target.id === 'change') event.elements = [{ type: 'voice', attrs: { text: 'new' } }]
      return event.target.id === 'cancel'
    }, (_, event) => receipts.push(event)),
  })
  const cfg = {
    modules: { speaker: { enabled: true }, sender: { enabled: true } },
    ext: { speaker: { instances: [{ id: 'game' }, { id: 'work' }] }, sender: { instances: [{ id: 'game' }] } },
  }
  const modules = createModules({
    ctx: {}, core: { pipeline }, getConfig: () => cfg, readGroups: () => tree,
    logger: { child: () => ({ info() {}, debug() {}, error() {}, warn: (...args) => warnings.push(args.join(' ')) }) },
    version: 'test',
    builtins: ['speaker', 'sender'].map(id => ({
      id, reusable: true,
      apply(ctx) {
        contexts[ctx.instanceId] = ctx
        if (id === 'sender') {
          ctx.on('fire', () => bot.sendMessage('channel', '<voice>hello</voice>'))
          return
        }
        return { unregister: ctx.renderer.register('voice', async (attrs, children) => {
          requests.push([ctx.instanceId, attrs.text ?? children[0].attrs.content])
          await Promise.resolve()
          return { type: 'voice', attrs: { url: 'file:///' + ctx.instanceId } }
        }) }
      },
    })),
  })
  t.after(() => modules.dispose())
  await modules.boot()
  assert.equal(Object.keys(contexts).length, 5, warnings.join('\n'))
  return { contexts, modules, game, tree, bot, requests, sent, receipts, before, warnings }
}

test('根聊天调用一次，子组聊天按根到子顺序调用两次，不调用兄弟组', async t => {
  const { modules, sent, receipts, before, requests } = await setup(t)
  await modules.emitAsync('fire')
  assert.equal(before.length, 2)
  assert.equal(requests.length, 3)
  assert.deepEqual(sent.map(nodes => nodes[0].attrs.url), ['file:///speaker', 'file:///speaker', 'file:///speaker@game'])
  assert.deepEqual(receipts.map(r => r.elements), sent)
  assert.deepEqual(receipts.map(r => r.messageId), ['1', '2', '3'])
})

test('聊天插件公开 quote，不把旧版 reply 别名作为 XML 渲染器', async () => {
  const { rendererInfo } = await import('../../src/core/module/kernel/renderers.ts')
  const result = rendererInfo({ source: 'builtin', moduleId: 'chat', def: {} }, [])
  assert.deepEqual(result.reply, ['message', 'text', 'img', 'file', 'quote'])
})

test('先审查再渲染，取消时不产生合成请求，缺少渲染器时整段静默丢弃', async t => {
  const { modules, bot, requests, sent, receipts, contexts } = await setup(t)
  await bot.sendMessage('cancel', '<voice>secret</voice>')
  assert.deepEqual(requests, [])
  await bot.sendMessage('change', 'old')
  assert.deepEqual(requests, [['speaker', 'new']])
  modules.use('speaker').unregister()
  contexts.speaker.component('draw', () => { requests.push('draw') })
  await bot.sendMessage('channel', '<voice>secret<draw/></voice>')
  assert.equal(receipts.length, 1)
  assert.equal(sent.length, 1)
  await bot.sendMessage('channel', 'plain<voice>secret</voice>')
  assert.deepEqual(sent[1], [{ type: 'text', attrs: { content: 'plain' } }])
  assert.equal(requests.length, 1)
})

test('纯渲染不发送，单段模式预检零个或多个渲染器，父级停用后旧上下文失效', async t => {
  const { modules, game, bot, requests, sent, before, contexts } = await setup(t)
  const child = contexts['sender@game'].renderer
  const root = contexts.sender.renderer
  const voice = '<voice>hello</voice>'
  await assert.rejects(child.renderOnly(voice, { singleVoice: true }), /匹配 2/)
  assert.equal(requests.length, 0)
  assert.equal((await root.renderOnly(voice, { singleVoice: true })).length, 1)
  assert.equal((await child.renderOnly(voice)).length, 2)
  let blocked = false
  root.register('probe', async () => {
    await assert.rejects(bot.sendMessage('channel', 'must not escape'), /不能发送/)
    blocked = true
    return 'ok'
  })
  await root.renderOnly('<probe/>')
  assert.ok(blocked)
  assert.equal(before.length + sent.length, 0)
  game.enabled = false
  await modules.refreshGroups()
  await assert.rejects(async () => child.renderOnly(voice), /停止/)
  modules.use('speaker').unregister()
  await assert.rejects(root.renderOnly(voice, { singleVoice: true }), /匹配 0/)
})

test('内置语音可多开，真实注册随分组回收，服务调用沿用调用者的渲染范围', async t => {
  const previous = process.env.AURABOT_DATA_DIR
  const dir = tempV2Dir(join(tmpdir(), 'canvas-speaker-'))
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const file = join(dir, 'audio.wav')
  writeFileSync(file, Buffer.from('test'))
  const game = { id: randomUUID(), label: '游戏', order: 3, enabled: true }
  const tree = bindInstances(emptyTree(), ['voice', 'caller'].flatMap(id =>
    ['', 'game'].map(instance => ({ id, instance, uuid: randomUUID() }))))
  tree.groups.push({ ...game, parentId: tree.rootId })
  for (const row of tree.instances) if (row.instance) row.groupId = game.id
  const cfg = {
    modules: { voice: { enabled: true }, caller: { enabled: true }, bridge: { enabled: true } },
    ext: { voice: { instances: [{ id: 'game' }] }, caller: { instances: [{ id: 'game' }] } },
    voice: { enabled: true },
  }
  const observations = {}, calls = [], warnings = []
  const modules = createModules({
    ctx: {}, core: { pipeline: new Pipeline() }, getConfig: () => cfg, readGroups: () => tree,
    logger: { child: () => ({ info() {}, debug() {}, error() {}, warn: (...args) => warnings.push(args.join(' ')) }) },
    version: 'test',
    initialServices: {
      'local-scripts': {
        active: slot => slot === 'tts',
        call: (slot, { text }) => {
          calls.push([slot, text])
          return file
        },
      },
    },
    builtins: [
      { ...voice, id: 'voice' },
      { id: 'bridge', apply(ctx) {
        ctx.provide('tts', {
          render: text => ctx.renderer.renderOnly(ctx.h('voice', { text })),
        })
      } },
      { id: 'caller', reusable: true, apply(ctx) {
        ctx.on('probe', async () => {
          observations[ctx.instanceId] = (await ctx.tts.render('仅渲染')).map(node => node.attrs.url)
        })
      } },
    ],
  })
  t.after(() => modules.dispose())
  await modules.boot()
  await modules.emitAsync('probe')
  const url = 'base64://dGVzdA=='
  assert.deepEqual(observations, { caller: [url], 'caller@game': [url, url] }, warnings.join(' | '))
  assert.deepEqual(calls, Array(3).fill(['tts', '仅渲染']))
  assert.equal(modules.services.has('voice'), false)
  tree.groups.find(g => g.id === game.id).enabled = false
  await modules.refreshGroups()
  assert.equal(modules.running('voice@game'), null)
  assert.equal(modules.status().find(m => m.id === 'voice').instances?.find(i => i.id === 'game')?.renderers, undefined)
  tree.groups.find(g => g.id === game.id).enabled = true
  await modules.refreshGroups()
  await modules.emitAsync('probe')
  assert.equal(calls.length, 6, warnings.join(' | '))
})

test('纯渲染继承原会话的目标和权限，不泄漏会话方法或消息历史', async t => {
  const { bot, contexts, modules, sent } = await setup(t)
  const sender = contexts.sender
  let view
  sender.renderer.register('review', (_attrs, _children, data) => {
    view = data
    return 'ok'
  })
  sender.on('room', () => sender.renderer.renderOnly('<review/>'))
  const target = { type: 'group', platform: bot.platform, botId: bot.id, id: 'room' }
  await modules.emitAsync('room', {
    bot, target, platform: bot.platform, type: 'group', channelId: target.id,
    userId: 'user', authority: 1, content: 'secret', send() {},
  })
  assert.deepEqual(view.target, target)
  assert.equal(view.authority, 1)
  assert.equal(view.userId, 'user')
  for (const key of ['bot', 'send', 'content']) assert.equal(view[key], undefined)
  await sender.renderer.renderOnly('<review/>')
  assert.equal(view.target, undefined)
  assert.equal(sent.length, 0)
})

test('渲染中移走发送者或注销渲染器，已失效的回调不能投递', async t => {
  const { bot, contexts, modules, sent, game } = await setup(t)
  let off
  off = contexts.sender.renderer.register('drop', () => {
    off()
    return 'removed'
  })
  await bot.sendMessage('channel', '<drop/>')
  assert.equal(sent.length, 0)
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  contexts.sender.renderer.register('wait', async () => {
    started.resolve()
    await resume.promise
    return 'stale'
  })
  const pending = modules.runAs('sender@game', () => bot.sendMessage('channel', '<wait/>'))
  await started.promise
  game.enabled = false
  await modules.refreshGroups()
  resume.resolve()
  await assert.rejects(pending, /重新加载|停止/)
  assert.equal(sent.length, 0)
})

test('两份发送者和两份语音同在根组时发送四段，同级调整顺序不重复注册', async t => {
  const { modules, tree, sent, requests } = await setup(t)
  const [a, b] = tree.instances
  for (const row of tree.instances) {
    if (row.instance === 'game') row.groupId = tree.rootId
  }
  b.order = 7
  await modules.refreshGroups()
  await modules.emitAsync('fire')
  assert.equal(sent.length, 4)
  assert.deepEqual(requests.map(r => r[0]), ['speaker', 'speaker', 'speaker@game', 'speaker@game'])
  const old = modules.use('speaker')
  a.order = 8
  await modules.refreshGroups()
  assert.equal(modules.use('speaker'), old)
  await modules.emitAsync('fire')
  assert.equal(sent.length, 8)
  assert.deepEqual(requests.slice(4).map(r => r[0]), ['speaker@game', 'speaker@game', 'speaker', 'speaker'])
})
