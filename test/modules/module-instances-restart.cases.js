import { tempV2Dir } from '../helpers/v2-data.js'
import { modelPreferences } from '../../packages/modules/llm/selection.ts'
import { targetOfRoom } from '../../src/core/bot/room.ts'
import { registerModuleRoutes } from '../../packages/app/panel/system/modules.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Schema } from '../../src/core/config/shape/schema.ts'
import { setTimeout as delay } from 'node:timers/promises'

export function registerRestartTests({ fixture, state, multiModuleSource }) {
  test('改实例配置 → 只重启那个实例；删实例 → 停掉它', async (t) => {
    const f = fixture(t)
    await f.modules.boot()

    const key = '__aurabot_instances_' + randomUUID()
    const s = state(t, f.modules, key)
    f.write('multi', multiModuleSource(key))
    f.setExt({
      multi: {
        enabled: true,
        tag: 'base',
        instances: [
          { id: 'second', config: { tag: 'two' } },
          { id: 'third', config: { tag: 'three' } },
        ],
      },
    })
    await f.modules.sync()
    assert.deepEqual(
      s.get().runs.map((run) => run.tag),
      ['base', 'two', 'three'],
    )
    const disposedBefore = s.get().disposed
    const startedBefore = s.get().runs.length

    f.setExt({
      multi: {
        ...f.config().ext.multi,
        instances: [
          { id: 'second', config: { tag: 'two-changed' } },
          { id: 'third', config: { tag: 'three' } },
        ],
      },
    })
    await f.modules.sync()

    assert.deepEqual(
      s
        .get()
        .runs.slice(startedBefore)
        .map((run) => run.tag),
      ['two-changed'],
    )
    assert.deepEqual(f.modules.instances('multi').sort(), ['second', 'third'])
    assert.ok(s.get().disposed > disposedBefore, '改配置要真的卸掉旧实例')

    f.setExt({
      multi: {
        ...f.config().ext.multi,
        instances: [{ id: 'second', config: { tag: 'two-changed' } }],
      },
    })
    await f.modules.sync()
    assert.deepEqual(f.modules.instances('multi'), ['second'])
    assert.equal(f.modules.hasRoute('/aurabot/api/ext/multi/i/third/who'), false)
  })

  test('没声明 reusable 的插件：配置里写了 instances 也不起额外实例', async (t) => {
    const f = fixture(t)
    await f.modules.boot()

    const key = '__aurabot_instances_' + randomUUID()
    const s = state(t, f.modules, key)
    f.write('multi', multiModuleSource(key, { reusable: false }))
    f.setExt({
      multi: { enabled: true, tag: 'base', instances: [{ id: 'second', config: { tag: 'two' } }] },
    })

    await f.modules.sync()

    assert.deepEqual(
      s.get().runs.map((run) => run.tag),
      ['base'],
    )
    assert.deepEqual(f.modules.instances('multi'), [])
    assert.equal(f.modules.hasRoute('/aurabot/api/ext/multi/i/second/who'), false)
  })

  test('实例名写坏了（重复 / 非法）：忽略脏数据，主实例照常跑', async (t) => {
    const f = fixture(t)
    await f.modules.boot()

    const key = '__aurabot_instances_' + randomUUID()
    const s = state(t, f.modules, key)
    f.write('multi', multiModuleSource(key))
    f.setExt({
      multi: {
        enabled: true,
        tag: 'base',
        instances: [
          { id: 'ok', config: { tag: 'ok' } },
          { id: 'ok', config: { tag: 'dup' } },
          { id: 'bad name', config: { tag: 'bad' } },
          null,
          { config: { tag: 'nameless' } },
        ],
      },
    })

    await f.modules.sync()

    assert.deepEqual(
      s.get().runs.map((run) => run.tag),
      ['base', 'ok'],
    )
    assert.deepEqual(f.modules.instances('multi'), ['ok'])
  })

  test('Schema 统一启动、热读、面板与实例更新，保留继承关系', async (t) => {
    const sessions = new Map()
    const plugin = {
      id: 'sample',
      reusable: true,
      config: Schema.object({
        options: Schema.object({ limit: Schema.natural().min(1), delay: Schema.natural() }),
        token: Schema.string().role('secret'),
      }),
      apply(ctx, config) {
        sessions.set(ctx.instanceId, { ctx, config })
      },
    }
    const f = fixture(
      t,
      {
        sample: {
          options: { limit: '2', delay: '5' },
          token: 'main',
          instances: [{ id: 'two', config: {} }],
        },
      },
      [plugin],
    )
    await f.modules.boot()
    const { ctx: main, config } = sessions.get('sample')
    const { ctx: two } = sessions.get('sample@two')
    assert.deepEqual(config, main.config)
    assert.equal(config.options.limit, 2)
    assert.equal(two.config.token, '')
    config.options.limit = 100
    assert.equal(main.config.options.limit, 2)
    two.updateConfig((current) => ({ options: { delay: String(current.options.delay + 1) } }))
    assert.deepEqual(f.config().ext.sample.instances[0].config, { options: { delay: 6 } })
    main.updateConfig({ options: { limit: '8' } })
    assert.deepEqual(two.config.options, { limit: 8, delay: 6 })
    const before = structuredClone(f.config().ext)
    assert.throws(() => two.updateConfig({ token: 'other', options: { limit: 0 } }), /limit/)
    assert.deepEqual(f.config().ext, before)
    const invalid = structuredClone(before)
    invalid.sample.instances[0].config.options.delay = 'bad'
    assert.throws(() => f.modules.normalizeSettings(before, invalid, { sample: {} }), /delay/)
    const valid = structuredClone(before)
    valid.sample.instances[0].config.options.delay = '7'
    f.modules.normalizeSettings(before, valid, { sample: {} })
    assert.deepEqual(valid.sample.instances[0].config, { options: { delay: 7 } })
    f.setExt(invalid)
    assert.deepEqual(two.config.options, { limit: 8, delay: 6 })
    assert.deepEqual(two.config.options, { limit: 8, delay: 6 })
    assert.equal(f.warnings.filter((w) => w.includes('delay')).length, 1)
    f.setExt(valid)
    assert.equal(two.config.options.delay, 7)
  })

  test('必需服务按实例启停，冲突插件等待原提供者退出', async (t) => {
    const providers = ['original', 'replacement'].map((id) => ({
      id,
      apply(ctx) {
        ctx.provide('translator', { id })
        return { id }
      },
    }))
    const events = []
    const app = {
      id: 'consumer',
      inject: ['translator'],
      apply(ctx) {
        const { id } = ctx.require('translator')
        events.push('start:' + id)
        ctx.on('dispose', () => events.push('stop:' + id))
        return { id }
      },
    }
    const f = fixture(t, {}, [app, ...providers])
    await f.modules.boot()
    assert.equal(f.modules.use('consumer').id, 'original')
    assert.match(
      f.modules.status().find((m) => m.id === 'replacement').error,
      /original.*replacement/,
    )
    f.config().modules.original = { enabled: false }
    f.modules.stop('original')
    assert.equal(f.modules.has('consumer'), false)
    assert.match(f.modules.status().find((m) => m.id === 'consumer').error, /translator/)
    await f.modules.sync()
    assert.equal(f.modules.use('consumer').id, 'replacement')
    assert.deepEqual(events, ['start:original', 'stop:original', 'start:replacement'])
    f.config().modules.replacement = { enabled: false }
    await f.modules.sync()
    assert.equal(f.modules.services.has('translator'), false)
    assert.equal(f.modules.has('consumer'), false)
  })

  test('复用适配器复制所选账号的非敏感参数，新实例停用且不复制连接凭据', async t => {
    const { canvasCatalog, writeSettings, cloneCanvasGroup } = await import('../../src/core/config/state/files.ts')
    const { prepareStorage } = await import('../../src/core/store/layout.ts')
    const previous = process.env.AURABOT_DATA_DIR
    process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'canvas-copy-'))
    t.after(() => {
      if (previous === undefined) delete process.env.AURABOT_DATA_DIR
      else process.env.AURABOT_DATA_DIR = previous
    })
    prepareStorage()
    const routes = new Map()
    const id = 'adapter-test'
    const source = { endpoint: 'local-second', token: 'fixture-second' }
    const def = {
      id,
      kind: 'adapter',
      reusable: true,
      defaults: {},
      settings: [
        { key: 'endpoint', type: 'string' },
        { key: 'token', type: 'password' },
      ],
    }
    const range = { mode: 'allow', channels: ['777'], private: false }
    let cfg = {
      adapterRanges: { [id + '@second']: range },
      ext: {
        [id]: {
          endpoint: 'local-first',
          token: 'fixture-first',
          instances: [{ id: 'second', enabled: true, config: source }],
        },
      },
    }
    writeSettings(cfg, {})
    registerModuleRoutes({
      http: { route: (key, fn) => routes.set(key, fn), readBody: (req) => req.body },
      mods: {
        status: () => [def],
        cloneGroup(request) {
          const result = cloneCanvasGroup(request, new Map([[id, {
            adapter: true, reusable: def.reusable, fields: def.settings,
          }]]))
          cfg = result.raw
          return result.summary
        },
      },
      getConfig: () => cfg,
    })
    const copy = (instance) => {
      const tree = canvasCatalog()
      const uuid = tree.instances.find(row => row.instance === instance)?.id
      return routes.get('/modules/instance/copy')({ method: 'POST',
        headers: { 'content-type': 'application/json' }, body: { id, instance, uuid, revision: tree.revision } })
    }
    const result = await copy('second')
    assert.deepEqual(Object.keys(result).sort(), ['instance', 'ok'])
    const row = cfg.ext[id].instances.find((item) => item.id === result.instance)
    assert.equal(row.enabled, false)
    assert.deepEqual(row.config, { endpoint: source.endpoint })
    assert.equal(row.detached, true)
    assert.equal(source.token, 'fixture-second')
    assert.match(row.id, /^[0-9a-f-]{36}$/)
    assert.deepEqual(cfg.modules[id].instanceBotIds, [id + '@' + row.id])
    const copyRange = cfg.adapterRanges[id + '@' + row.id]
    assert.deepEqual(copyRange, range)
    copyRange.channels.push('888')
    assert.deepEqual(range.channels, ['777'])
    row.config.endpoint = 'changed'
    assert.equal(source.endpoint, 'local-second')
    assert.equal((await copy('missing')).ok, false)
    def.reusable = false
    assert.equal((await copy('second')).ok, false)
    assert.equal(cfg.ext[id].instances.length, 2)
  })

  test('聊天与后台思考按目标机器人选模型，同号会话可通过房间键找到实例', async () => {
    const { createSessionModels } = await import('../../packages/modules/chat/session/models.ts')
    const selection = (model) => ({ provider: 'fixture', model })
    const file = join(tempV2Dir(join(tmpdir(), 'chat-pref-')), 'chat-models.json')
    const models = modelPreferences(file, async () => [])
    const first = targetOfRoom('private:42#qq/first')
    const second = { ...first, botId: 'second' }
    models.set(first, 'bot-a', selection('one'))
    models.set(second, 'bot-b', selection('two'))
    const { targetModel } = createSessionModels({
      dsh: {}, getConfig: () => ({ model: selection('global') }),
      hooks: { model: (_, chat) => {
        const target = targetOfRoom(chat.chatId)
        return models.get(target, target.botId === 'first' ? 'bot-a' : 'bot-b')
      } },
    })
    assert.equal(targetModel({ chatId: 'private:42#qq/first', kind: 'private', userId: '42' }).model, 'one')
    const thinking = { kind: 'system', chatId: 'system:job', roomTarget: second }
    assert.equal(targetModel(thinking).model, 'two')
    models.set(second, 'bot-b', selection('person'))
    assert.equal(targetModel(thinking).model, 'person')
  })

  test('同号偏好与档位按模型实例、平台、登录账号和会话类型独立保存，失效引用不能覆盖', async () => {
    const root = tempV2Dir(join(tmpdir(), 'chat-select-'))
    const file = join(root, 'chat-models.json')
    const target = targetOfRoom('group:42#qq/satori')
    const choice = { provider: 'p', model: 'a' }
    let active = true
    let finish
    const initial = modelPreferences(file, () => new Promise(resolve => { finish = resolve }), () => active)
    initial.set(target, '100', choice)
    initial.setEffort(target, '100', choice, 'xhigh')
    const pending = initial.list()
    active = false
    finish([choice])
    assert.deepEqual(await pending, [])
    assert.equal(initial.get(target, '100'), null)
    assert.throws(() => initial.set(target, '100', null), /已卸载/)
    const models = modelPreferences(file, async () => [])
    assert.deepEqual(models.get(target, '100'), { ...choice, reasoningEffort: 'xhigh' })
    assert.equal(models.get(target, '101'), null)
    assert.equal(models.get({ ...target, platform: 'telegram' }, '100'), null)
    assert.equal(models.get({ ...target, type: 'private' }, '100'), null)
    assert.equal(modelPreferences(join(root, 'other.json'), async () => []).get(target, '100'), null)
    assert.throws(() => models.setEffort(target, '100', choice, 'not valid'), /无效/)
    models.set(target, '100', { ...choice, model: 'b' })
    assert.throws(() => models.setEffort(target, '100', choice, 'high'), /已更改/)
    assert.equal(models.get(target, '100').reasoningEffort, undefined)
    await models.list()
    assert.equal(models.get(target, '100'), null)
  })

  test('重载撤销旧实例的等待并重新注册声明式工具', async (t) => {
    const { Pipeline } = await import('../../src/core/pipeline/index.ts')
    const { Session } = await import('../../src/core/pipeline/session.ts')
    const pipeline = new Pipeline()
    const f = fixture(t, {}, [], { pipeline })
    f.write(
      'weather',
      `
    import { defineTool, Schema } from 'aurabot'
    export const inject = ['tools']
    export function apply(ctx) {
      ctx.tools.define(defineTool({
        name: 'weather_forecast', description: '天气',
        args: Schema.object({ city: Schema.string().required(), days: Schema.number().default(3) }),
        run: ({ city, days }) => city + days,
      }))
      ctx.command('picture').action(async ({ session }) => {
        const reply = await session.prompt(60000, { question: '请发图', elements: true })
        if (reply) await session.send(reply[0].type)
      })
    }`,
    )
    await f.modules.boot()
    const [tool] = f.modules.buildTools({})
    assert.deepEqual(tool.parameters.required, ['city'])
    assert.equal(await tool.execute({ city: '上海' }), '上海3')
    assert.equal((await tool.execute({})).ok, false)

    const sent = []
    const bot = {
      id: 'bot',
      selfId: 'test',
      platform: 'sandbox',
      sendPrivateMessage: async (_, value) => {
        sent.push(value)
        return 'ok'
      },
    }
    const message = (content, elements) =>
      new Session({ bot, userId: 'a', channelId: 'a', type: 'private', content, elements, pipeline })
    await pipeline.dispatch(message('/picture'))
    assert.deepEqual(sent, ['请发图'])
    await f.modules.reload('weather')
    assert.equal(f.modules.buildTools({}).length, 1)
    await pipeline.dispatch(message('', [{ type: 'image', attrs: { url: 'first' } }]))
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(sent, ['请发图'])
    await pipeline.dispatch(message('/picture'))
    await pipeline.dispatch(message('', [{ type: 'image', attrs: { url: 'second' } }]))
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(sent, ['请发图', '请发图', 'image'])
  })
}
