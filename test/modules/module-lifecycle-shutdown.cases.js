import { publicPluginSettings } from '../../src/core/config/plugin-settings.ts'
import { Pipeline } from '../../src/core/pipeline/index.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function registerShutdownTests({ fixture, gate, bounded, sleep }) {
  test('demo save 只跳过本次进程的本地插件，不改变已有开关或执行插件入口', async (t) => {
    const { safeLaunch } = await import('../../src/core/runtime/safe-mode.ts')
    assert.equal(safeLaunch(['save'], {}), true)
    assert.equal(safeLaunch(['--safe'], {}), true)
    assert.equal(safeLaunch(['--plugin-repo=save'], {}), false)
    const old = process.env.AURABOT_SAFE_MODE
    t.after(() => {
      if (old == null) delete process.env.AURABOT_SAFE_MODE
      else process.env.AURABOT_SAFE_MODE = old
    })
    process.env.AURABOT_SAFE_MODE = '1'
    const f = fixture(t)
    const g = gate(t)
    f.write('local-startup', `const gate = ${g.source}
    gate.events++
    export function apply() { gate.setups++ }`)
    await f.modules.boot()
    const status = () => f.modules.status().find(item => item.id === 'local-startup')
    assert.equal(status().safeSkipped, true)
    assert.equal(f.config().modules['local-startup'].enabled, true)
    assert.equal(f.config().safeMode, false)
    assert.equal(g.state.events, 0)
    process.env.AURABOT_SAFE_MODE = '0'
    await f.modules.sync()
    assert.equal(status().safeSkipped, false)
    assert.equal(g.state.setups, 1)
  })

  test('未启用的社区模块不会执行入口，启停再启后路由恢复', async (t) => {
    const f = fixture(t)
    const g = gate(t)
    const id = 'switchable'
    const route = '/aurabot/api/ext/switchable/probe'
    f.write(
      id,
      `
    const gate = ${g.source}
    gate.events++
    export const name = 'switchable'
    export function apply(ctx) {
      gate.setups++
      ctx.server.get('/probe', () => ({ ok: true }))
    }
  `,
      false,
    )
    const root = join(f.dir, 'modules', id)
    const panel = 'return () => null'
    writeFileSync(join(root, 'panel.js'), panel)
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        name: id,
        type: 'module',
        main: 'index.mjs',
        aurabot: {
          api: 3,
          panel: 'panel.js',
          settings: [{ key: 'greeting', type: 'text', default: '你好' }],
        },
      }),
    )
    await f.modules.boot()
    assert.equal(f.modules.status().find((mod) => mod.id === id).settings[0].key, 'greeting')
    assert.equal(f.modules.panelSource(id), panel)
    assert.equal(g.state.events, 0)
    assert.equal(f.modules.hasRoute(route), false)
    for (const enabled of [true, false, true]) {
      f.setConfig({ ...f.config(), modules: { [id]: { enabled } } })
      await f.modules.sync()
      assert.equal(f.modules.hasRoute(route), enabled)
    }
    assert.equal(g.state.setups, 2)
  })

  test('热更新先验入口，失败后恢复旧命令、监听与路由，异步清理不与新实例重叠', async t => {
    const pipeline = new Pipeline()
    const f = fixture(t, { core: { pipeline } })
    const g = gate(t)
    const source = version => `
    const state = ${g.source}
    export function apply(ctx) {
      if (state.setups !== state.cleanups) throw Error('overlap')
      state.setups++
      ctx.on('dispose', async () => {
        await new Promise(resolve => setTimeout(resolve, 25))
        state.cleanups++
      })
      ctx.on('check', () => state.events++)
      ctx.command('probe', () => {})
      ctx.server.get('/read', () => ({ version: '${version}' }))
      if ('${version}' === 'broken') throw Error('broken')
      return {version:'${version}'}
    }
  `
    f.write('hot-test', source('first'))
    await f.modules.boot()
    const entry = join(f.dir, 'modules', 'hot-test', 'index.mjs')
    writeFileSync(entry, 'export function apply(')
    await f.modules.sync()
    assert.equal(g.state.cleanups, 0)
    assert.equal(f.modules.use('hot-test').version, 'first')
    writeFileSync(entry, source('broken'))
    await f.modules.sync()
    assert.equal(g.state.setups, 3)
    assert.equal(g.state.cleanups, 2)
    assert.equal(f.modules.use('hot-test').version, 'first')
    await f.modules.sync()
    assert.equal(g.state.setups, 3)
    writeFileSync(entry, source('second'))
    await Promise.all([f.modules.sync(), f.modules.sync()])
    assert.equal(g.state.setups, 4)
    assert.deepEqual(pipeline.list().map(item => item.name), ['probe'])
    assert.deepEqual(await f.modules.handle('/aurabot/api/ext/hot-test/read'), { version: 'second' })
    f.modules.emit('check')
    assert.equal(g.state.events, 1)
    await f.modules.shutdown()
    assert.equal(g.state.cleanups, 4)
    assert.equal(pipeline.list().length, 0)
  })

  test('异步定时任务收到取消信号并结束之后才替换实例', async t => {
    const g = gate(t)
    const f = fixture(t)
    f.write('timer-test', `export function apply(ctx) {
    const state = ${g.source}
    ctx.setTimeout(async () => {
      state.enter()
      await state.ready
      if (ctx.signal.aborted) state.cleanups++
    }, 1)
  }`)
    await f.modules.boot()
    await bounded(g.entered)
    f.write('timer-test', `export function apply() {
    const state = ${g.source}
    state.setups++
    return {finished: state.cleanups}
  }`)
    const changing = f.modules.sync()
    await sleep(40)
    assert.equal(g.state.setups, 0)
    g.release()
    await bounded(changing)
    assert.equal(f.modules.use('timer-test').finished, 1)
    assert.equal(g.state.setups, 1)
  })

  test('旧版插件停用时可读取表单和独立前端，保存不加载入口，首次启用读取新配置', async (t) => {
    const f = fixture(t)
    const g = gate(t)
    const id = 'preview'
    f.write(id, `
    import { Schema } from '@aurabot/plugin-api'
    const gate = ${g.source}
    gate.events++
    export const usage = '先填写配置'
    export const configSections = [{ title: '用量', fields: ['quota'] }]
    export const config = Schema.object({
      provideTool: Schema.boolean().default(true).description('是否提供工具'),
      token: Schema.string().role('secret').default('internal'),
      quota: Schema.number().min(1).default(500000).hidden(),
    })
    export function apply(ctx, config) {
      gate.setups++
      gate.values = config
    }
  `, false)
    const dist = join(f.dir, 'modules', id, 'dist')
    mkdirSync(dist)
    const panel = 'return ({ draftSettings }) => draftSettings.quota'
    writeFileSync(join(dist, 'panel.js'), panel)
    await f.modules.boot()
    const status = () => f.modules.status().find((mod) => mod.id === id)
    const before = status()
    assert.equal(before.usage, '先填写配置')
    assert.deepEqual(before.configSections, [{ title: '用量', fields: ['quota'] }])
    assert.equal(before.settings[2].hidden, true)
    assert.equal(before.panel, true)
    assert.equal(f.modules.panelSource(id), panel)
    assert.deepEqual(before.settings.map((s) => s.type), ['boolean', 'password', 'number'])
    assert.equal(before.defaults.quota, 500000)
    assert.equal(JSON.stringify(before).includes('internal'), false)
    const values = { provideTool: false, token: 'new-token', quota: 300 }
    f.setConfig({ ...f.config(), ext: { [id]: values } })
    await f.modules.sync()
    assert.equal(g.state.events, 0)
    assert.equal(g.state.setups, 0)
    assert.deepEqual(publicPluginSettings(f.config().ext, f.modules.fields)[id], {
      provideTool: false, token: '', tokenSet: true, quota: 300,
    })
    f.setConfig({ ...f.config(), modules: { [id]: { enabled: true } } })
    await f.modules.sync()
    assert.equal(g.state.events, 1)
    assert.equal(g.state.setups, 1)
    for (const [key, value] of Object.entries(values)) assert.equal(g.state.values[key], value)
    assert.deepEqual(status().settings, before.settings)
  })

  test('停用的单文件脚本只读取声明，动态配置不会执行或生成残缺表单', async (t) => {
    const f = fixture(t)
    const g = gate(t)
    mkdirSync(join(f.dir, 'modules'), { recursive: true })
    for (const id of ['simple', 'dynamic']) {
      writeFileSync(join(f.dir, 'modules', id + '.js'), `
      import { Schema } from 'aurabot'
      ${g.source}.events++
      export const name = '脚本'
      const initial = '仅指令'
      export const config = Schema.object({
        mode: Schema.union(['仅指令', '仅中间件']).default(initial),
        ${id === 'dynamic' ? 'secret: unknownFunction(),' : ''}
      })
      export function apply() {}
    `)
    }
    await f.modules.boot()
    const scripts = f.modules.status()
    const simple = scripts.find((m) => m.id === 'simple')
    const dynamic = scripts.find((m) => m.id === 'dynamic')
    assert.equal(simple.name, '脚本')
    assert.equal(simple.defaults.mode, '仅指令')
    assert.equal(simple.settings[0].type, 'select')
    assert.equal(dynamic.configUnavailable, true)
    assert.deepEqual(dynamic.settings, [])
    assert.equal(g.state.events, 0)
  })

  test('boot 已完成后，在途用户模块 import 不会在卸载后启动', async (t) => {
    const f = fixture(t)
    await f.modules.boot()
    const g = gate(t)
    f.write(
      'slow-import',
      `
    const gate = ${g.source}
    gate.enter()
    await gate.ready
    export const name = 'slow-import'
      export function apply(api) {
      gate.setups++
      api.setTimeout(() => gate.delayed++, 0)
      api.server.get('/late', () => ({ ok: true }))
      return {}
    }
  `,
    )
    const syncing = f.modules.sync()
    t.after(async () => {
      g.release()
      await syncing
    })
    await bounded(g.entered)
    f.modules.dispose()
    g.release()
    await bounded(syncing)
    await f.modules.sync()
    await sleep(15)
    assert.equal(g.state.setups, 0)
    assert.equal(g.state.delayed, 0)
    assert.equal(f.modules.has('slow-import'), false)
    assert.equal(f.modules.hasRoute('/aurabot/api/ext/slow-import/late'), false)
  })

  test('异步 setup 跨过停止或卸载后，迟到资源和 exports 都会被清理', async (t) => {
    for (const action of ['stop', 'dispose'])
      await t.test(action, async (t) => {
        const f = fixture(t)
        await f.modules.boot()
        const g = gate(t)
        f.write(
          'slow-setup',
          `
      const gate = ${g.source}
      export const name = 'slow-setup'
      export async function apply(api) {
        gate.enter()
        await gate.ready
        api.on('dispose', () => gate.cleanups++)
        api.setTimeout(() => gate.delayed++, 0)
        api.setInterval(() => gate.ticks++, 1000)
        api.server.get('/late', () => ({ ok: true }))
        api.on('late-event', () => gate.events++)
        return { dispose() { gate.disposed++ } }
      }
    `,
        )
        const interval = t.mock.method(globalThis, 'setInterval')
        const clear = t.mock.method(globalThis, 'clearInterval')
        const syncing = f.modules.sync()
        t.after(async () => {
          g.release()
          await syncing
        })
        await bounded(g.entered)
        if (action === 'dispose') f.modules.dispose()
        else f.modules.stop('slow-setup', { quiet: true })
        g.release()
        await bounded(syncing)
        f.modules.emit('late-event')
        await sleep(20)
        assert.equal(g.state.cleanups, 1, '迟到 onDispose 立即清理')
        assert.equal(g.state.disposed, 1, '迟到 setup 返回的导出也要 dispose')
        assert.equal(g.state.delayed, 0)
        assert.equal(g.state.ticks, 0)
        assert.equal(g.state.events, 0)
        assert.equal(f.modules.has('slow-setup'), false)
        assert.equal(f.modules.hasRoute('/aurabot/api/ext/slow-setup/late'), false)
        assert.equal(interval.mock.calls.length, 0)
        assert.equal(f.modules.tasks().length, 0)
        f.modules.dispose()
        assert.equal(g.state.disposed, 1, '重复卸载不会重复销毁导出')
      })
  })

  test('异步 setup 停止后，迟到的写操作不能发送消息或修改配置', async (t) => {
    for (const action of ['stop', 'dispose'])
      await t.test(action, async (t) => {
        const writes = []
        const hub = Object.fromEntries(
          [
            'deliver',
            'sendText',
            'sendImage',
            'sendSegments',
            'sendFile',
            'sendVoiceFile',
            'runSystemTurn',
          ].map((name) => [name, (...args) => writes.push([name, ...args])]),
        )
        const f = fixture(t, {
          core: { hub, ask: () => writes.push('ask'), onebot: { call: () => writes.push('onebot') } },
        })
        await f.modules.boot()
        const g = gate(t)
        f.write(
          'late-write',
          `
      const gate = ${g.source}
      export const name = 'late-write'
      export async function apply(api) {
        gate.enter()
        await gate.ready
        const target = { platform: 'test', botId: 'a', type: 'private', id: '1' }
        const actions = [
          () => api.broadcastTo([target], 'a'), () => api.sendTo(target, 'b'),
          () => api.platform('test').sendTo(target, api.h.image('fixture')),
          () => api.chatLog.read(target, '2026-11-27'), () => api.chatLog.append(target, 'bot', 'late'),
          () => api.root.update({ owners: [{ platform: 'qq', userId: 'changed' }] }),
          () => api.updateConfig({ secret: 'changed' }),
          () => api.ask('question'), () => api.think('prompt'), () => api.emit('probe'),
        ]
        gate.errors = []
        for (const action of actions) {
          try { await action() } catch (error) { gate.errors.push(error.message) }
        }
        return { dispose() { gate.disposed++ } }
      }
    `,
          true,
          '2.0.0-beta.20',
        )
        const syncing = f.modules.sync()
        t.after(async () => {
          g.release()
          await syncing
        })
        await bounded(g.entered)
        const before = structuredClone(f.config())
        if (action === 'stop') f.modules.stop('late-write')
        else f.modules.dispose()
        g.release()
        await bounded(syncing)
        assert.equal(g.state.errors.length, 10)
        assert.ok(g.state.errors.every((message) => message.includes('已停止')))
        assert.equal(f.warnings.filter((message) => message.includes('已停止')).length, 10)
        assert.deepEqual(writes, [])
        assert.deepEqual(f.config(), before)
        assert.equal(g.state.disposed, 1)
      })
  })
}
