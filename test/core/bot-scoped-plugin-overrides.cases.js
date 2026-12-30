import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { testDatabase } from '../helpers/database.js'
import { hostCtx } from '../helpers/chat-facade.js'
import { normalize } from '../../src/core/config/index.ts'
import { botKey } from '../../src/core/bot/instance/registry.ts'
import { Schema } from '../../src/core/config/shape/schema.ts'
import { Pipeline } from '../../src/core/pipeline/index.ts'
import * as voiceMod from '../../packages/modules/voice/index.ts'
import * as moodMod from '../../packages/modules/mood/index.ts'
import { apply as applyMemory } from '../../packages/modules/memory/index.ts'

export function registerOverridesTests({ makeKernelFixture, silent }) {
  test('同人格共享当前心情，两个 bot 的语音队列、心情来源和记忆分库隔离', async (t) => {
    const botA = { platform: 'qq', botId: '60001', adapterInstance: 'adapter-onebot' }
    const botB = { platform: 'qq', botId: '60002', adapterInstance: 'adapter-onebot@b' }
    const keyA = botKey(botA.platform, botA.botId)

    const localCalls = []
    const f = makeKernelFixture(t, {
      builtins: [
        {
          id: 'fake-local',
          name: 'Fake Local',
          apply(ctx) {
            ctx.provide('local-scripts', {
              active: (name) => name === 'tts',
              async call(_name, payload) {
                localCalls.push(payload)
                const targetDir = ctx.tempDir('fake-tts')
                mkdirSync(targetDir, { recursive: true })
                const file = join(
                  targetDir,
                  `${payload.bot?.botId || 'default'}-${localCalls.length}.wav`,
                )
                writeFileSync(file, Buffer.from('RIFF0000WAVEfmt '))
                return { file }
              },
            })
          },
        },
        { ...voiceMod, id: 'voice' },
        { ...moodMod, id: 'mood' },
      ],
      initialConfig: {
        voice: { enabled: true, engine: 'edge', voice: 'zh-CN-XiaoyiNeural' },
        mood: { enabled: true },
        persona: {
          active: 'shared-persona',
          bindings: [
            { platform: 'qq', botId: '60001', persona: 'shared-persona' },
            { platform: 'qq', botId: '60002', persona: 'shared-persona' },
          ],
        },
        botOverrides: {
          voice: {
            [keyA]: {
              adapterInstance: botA.adapterInstance,
              platform: botA.platform,
              botId: botA.botId,
              config: { voice: 'zh-CN-YunxiNeural' },
            },
          },
        },
      },
    })
    await f.modules.boot()

    const voiceSvc = f.modules.use('voice')
    const [resA, resB] = await Promise.all([
      voiceSvc.speak('你好A', { bot: botA }),
      voiceSvc.speak('你好B', { bot: botB }),
    ])
    assert.equal(resA.engine, 'local')
    assert.equal(resB.engine, 'local')
    assert.equal(localCalls.length, 2)
    assert.deepEqual(localCalls.map((c) => c.bot?.botId).sort(), ['60001', '60002'])
    assert.equal(f.getConfig().voice.voice, 'zh-CN-XiaoyiNeural')

    const moodSvc = f.modules.use('mood')
    moodSvc.nudge(25, 'botA 收到礼物', '', botA)
    moodSvc.nudge(-30, 'botB 淋雨了', '', botB)
    assert.equal(moodSvc.current(botA), moodSvc.current(botB))
    assert.ok(moodSvc.state(botA).value > moodSvc.state(botB).value)
    assert.equal(moodSvc.state(botA).reason, 'botA 收到礼物')
    assert.equal(moodSvc.state(botB).reason, 'botB 淋雨了')

    const db = await testDatabase(t)
    const memCfg = normalize({
      owners: [{ platform: 'qq', botId: '60001', userId: '90001' }],
      memory: { enabled: true, dailyConsolidate: false },
    })
    const routes = new Map()
    const memSvc = await applyMemory(
      {
        ...hostCtx({ hub: {} }),
        database: db,
        dataDir: (...parts) => {
          const p = join(f.dir, 'modules-data', 'memory', ...parts)
          mkdirSync(p, { recursive: true })
          return p
        },
        config: memCfg.memory,
        root: { config: memCfg, read: () => memCfg },
        logger: silent,
        harness: {},
        tool() {},
        on() {},
        setInterval() {},
        prompt: { section() {}, context() {}, append() {} },
        provide() {},
        private: () => ({
          command: () => ({
            alias() {
              return this
            },
            description() {
              return this
            },
            action() {
              return this
            },
          }),
          middleware() {},
        }),
        server: {
          get: (p, fn) => routes.set(`GET ${p}`, fn),
          post: (p, fn) => routes.set(`POST ${p}`, fn),
          body: async (req) => req.body || {},
          query: (req) => req.query || {},
        },
      },
      {},
    )

    const addRoute = routes.get('POST /memory/add')
    const listRoute = routes.get('GET /memories')
    assert.ok(addRoute && listRoute)

    await addRoute({
      body: { text: 'botA 记住主人喜欢红茶', about: '90001' },
      query: { platform: 'qq', botId: '60001' },
    })
    await addRoute({
      body: { text: 'botB 记住主人喜欢冰美式', about: '90001' },
      query: { platform: 'qq', botId: '60002' },
    })

    const listA = await listRoute({ query: { platform: 'qq', botId: '60001' } })
    const listB = await listRoute({ query: { platform: 'qq', botId: '60002' } })
    assert.ok(listA.items.some((item) => item.text.includes('红茶')))
    assert.ok(!listA.items.some((item) => item.text.includes('冰美式')))
    assert.ok(listB.items.some((item) => item.text.includes('冰美式')))
    assert.ok(!listB.items.some((item) => item.text.includes('红茶')))

    memSvc.close?.()
  })

  test('同一插件的中间件、指令、事件和工具始终读实例配置，不受旧账号值影响', async t => {
    const defaultTpl =
      '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid={{BV}}&p=1&autoplay=true'
    const qqTpl = '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid={{BV}}&p=1'

    const offlineQqKey = botKey('qq', 'adapter-onebot')
    const pipeline = new Pipeline({ commandPrefixes: ['/'] })
    const eventSeen = []

    const f = makeKernelFixture(t, {
      core: {
        pipeline,
        adapters: {
          instanceOf(platform, botId) {
            if (platform === 'qq' && botId === '10001') return 'adapter-onebot'
            if (platform === 'telegram' && botId === 'tg-bot-1') return 'adapter-telegram'
            return undefined
          },
        },
      },
      builtins: [
        {
          id: 'bv-parse',
          name: 'BV 号解析',
          config: Schema.object({
            mode: Schema.union(['仅指令', '仅中间件', '指令加中间件']).default('指令加中间件'),
            command: Schema.string().default('bv'),
            template: Schema.string().default(defaultTpl),
          }),
          apply(ctx, settings) {
            const reply = (id) => (settings.template || defaultTpl).replaceAll('{{BV}}', id)
            ctx.middleware(async (session, next) => {
              const m = /\b(BV[0-9A-Za-z]{10})\b/.exec(String(session.content || ''))
              if (!m) return next()
              await session.send(reply(m[1]))
            })
            ctx.command('bv <id:string>').action(async ({ session }, value) => {
              await session.send(reply(String(value || '')))
            })
            ctx.on('demo/ping', (session) => {
              eventSeen.push({ platform: session.platform, tpl: ctx.config.template })
            })
            ctx.tool(
              () => ({
                name: 'bv_inspect_tpl',
                description: 'inspect active bot template',
                parameters: { type: 'object', properties: {} },
                execute: async () => ctx.config.template,
              }),
              ['bv_inspect_tpl'],
            )
          },
        },
      ],
      initialConfig: {
        ext: {
          'bv-parse': { mode: '指令加中间件', command: 'bv', template: defaultTpl },
        },
        botOverrides: {
          'bv-parse': {
            [offlineQqKey]: {
              adapterInstance: 'adapter-onebot',
              platform: 'qq',
              botId: 'adapter-onebot',
              config: { template: qqTpl },
            },
          },
        },
      },
    })
    await f.modules.boot()

    const sentQq = []
    const sentTg = []
    const qqSession = {
      platform: 'qq',
      selfId: '10001',
      bot: { platform: 'qq', id: '10001', selfId: '10001' },
      type: 'private',
      userId: 'u1',
      channelId: 'c1',
      content: '看看 BV1xx411c7mD',
      authority: 1,
      async send(msg) {
        sentQq.push(String(msg))
      },
    }
    const tgSession = {
      platform: 'telegram',
      selfId: 'tg-bot-1',
      bot: { platform: 'telegram', id: 'tg-bot-1', selfId: 'tg-bot-1' },
      type: 'private',
      userId: 'u2',
      channelId: 'c2',
      content: '看看 BV1xx411c7mD',
      authority: 1,
      async send(msg) {
        sentTg.push(String(msg))
      },
    }

    await pipeline.dispatch(qqSession)
    await pipeline.dispatch(tgSession)
    assert.equal(
      sentQq[0],
      '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1xx411c7mD&p=1&autoplay=true',
    )
    assert.equal(
      sentTg[0],
      '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1xx411c7mD&p=1&autoplay=true',
    )

    await pipeline.execute(qqSession, 'bv BV1AB411c7mD')
    await pipeline.execute(tgSession, 'bv BV1AB411c7mD')
    assert.equal(
      sentQq[1],
      '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1AB411c7mD&p=1&autoplay=true',
    )
    assert.equal(
      sentTg[1],
      '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1AB411c7mD&p=1&autoplay=true',
    )

    f.modules.emit('demo/ping', qqSession)
    f.modules.emit('demo/ping', tgSession)
    assert.deepEqual(eventSeen, [
      { platform: 'qq', tpl: defaultTpl },
      { platform: 'telegram', tpl: defaultTpl },
    ])

    const [qqTool] = f.modules.buildTools({ target: { platform: 'qq', botId: '10001' } })
    const [tgTool] = f.modules.buildTools({ target: { platform: 'telegram', botId: 'tg-bot-1' } })
    assert.equal(await qqTool.execute({}), defaultTpl)
    assert.equal(await tgTool.execute({}), defaultTpl)
  })

  test('登录与人格分区在重启后保持独立，隐私请求覆盖同账号未打开的人格', async t => {
    const f = makeKernelFixture(t)
    const database = await testDatabase(t)
    const ref = { platform: 'qq', botId: 'work' }
    const bot = { id: ref.botId, platform: ref.platform, selfId: 'first', status: 'online' }
    const userId = '10002'
    const chat = { kind: 'private', chatId: 'private:10002#qq/work', userId }
    const cfg = normalize({ persona: { current: 'fish' }, memory: { enabled: true } })
    const services = new Map()
    const dataDir = (...parts) => {
      const path = join(f.dir, 'memory', ...parts)
      mkdirSync(path, { recursive: true })
      return path
    }
    const start = async () => {
      const callbacks = []
      const svc = await applyMemory({
        ...hostCtx({ hub: {}, bots: { get: () => bot, list: () => [bot] } }),
        database, dataDir, config: cfg.memory, root: { config: cfg }, logger: silent, harness: {},
        provide(name, service) { services.set(name, service) },
        on(event, cb) { if (event === 'dispose') callbacks.push(cb) },
        tool() {}, setInterval() {}, prompt: { section() {}, context() {}, append() {} },
        private: () => ({ command() { return this }, alias() { return this },
          description() { return this }, action() {}, middleware() {} }),
        server: { get() {}, post() {} },
      }, {})
      return { svc, close: () => callbacks.reverse().forEach(cb => cb()) }
    }
    let instance = await start()
    const store = () => instance.svc.forBot(ref)
    const add = text => store().add({ text, about: userId, source: 'panel', chatId: chat.chatId })
    const current = () => store().list('').filter(item => !item.invalidAt).map(item => item.text)
    const beforeLogin = { platform: 'qq', botId: 'new' }
    bot.selfId = ''
    const pending = instance.svc.forImport(beforeLogin, 'music')
    await pending.add({ text: '记得我的钢琴课', about: userId, source: 'panel' })
    assert.throws(() => instance.svc.forImport(beforeLogin, 'fish'), /登录/)
    bot.selfId = 'first'
    const imported = () => instance.svc.forBot(beforeLogin).list('').map(item => item.text)
    assert.deepEqual(imported(), [])
    cfg.persona.current = 'music'
    assert.deepEqual(imported(), ['记得我的钢琴课'])
    bot.selfId = 'other'
    assert.deepEqual(imported(), [])
    bot.selfId = 'first'
    cfg.persona.current = 'fish'
    await add('我喜欢乌龙茶')
    cfg.persona.current = 'music'
    assert.deepEqual(current(), [])
    await add('我喜欢乌龙茶和音乐')
    bot.selfId = 'other'
    assert.deepEqual(current(), [])
    await add('另一个账号的乌龙茶')
    instance.close()
    bot.selfId = 'first'
    cfg.persona.current = 'fish'
    instance = await start()
    t.after(() => instance.close())
    assert.deepEqual(current(), ['我喜欢乌龙茶'])
    await instance.svc.handleCommand(chat, '忘掉乌龙茶', true)
    assert.deepEqual(current(), [])
    cfg.persona.current = 'music'
    assert.deepEqual(current(), [])
    bot.selfId = 'other'
    assert.deepEqual(current(), ['另一个账号的乌龙茶'])
    cfg.memory.enabled = false
    assert.equal((await add('不应保存的新事实')).ok, false)
    assert.equal(services.get('group-activity').brief(chat.chatId, 'other', 'fish'), '')
  })
}
