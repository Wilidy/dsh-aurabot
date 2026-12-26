import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BotRegistry } from '../../src/core/bot/instance/registry.ts'

export function registerServicesTests({ fixture, gate, bounded }) {
  test('运行和同步收尾的 ctx.root.update 合并配置，迟到的回调不得再写', async (t) => {
    const core = { hub: { subagentFor: () => {} }, setConfig: (next) => f.setConfig(next) }
    const f = fixture(t, { core })
    const initial = {
      ...f.config(),
      modules: { 'config-writer': { enabled: true } },
      owners: [{ platform: 'qq', userId: '10000002' }],
      enabled: true,
      setupDone: true,
      voice: { enabled: true, speed: 1.2 },
    }
    f.setConfig(initial)
    f.write(
      'config-writer',
      `
    export const name = 'config-writer'
      export function apply(api) {
      api.root.update({ voice: { enabled: false } })
      api.on('dispose', () => api.root.update({ voice: { enabled: true } }))
      return { write: () => api.root.update({ voice: { speed: 0.5 } }) }
    }
  `,
    )
    await f.modules.boot()
    const expected = { ...initial, voice: { ...initial.voice, enabled: false } }
    assert.deepEqual(f.config(), expected)

    const lateWrite = f.modules.use('config-writer').write
    assert.equal(f.modules.stop('config-writer'), true)
    assert.deepEqual(f.config(), initial)
    assert.throws(lateWrite, /已停止，不能调用 setConfig/)
    assert.deepEqual(f.config(), initial)
  })

  test('导入途中关闭模块、开启安全模式或停止模块，导入结束后不执行 setup', async (t) => {
    for (const action of ['disable', 'safeMode', 'stop'])
      await t.test(action, async (t) => {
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
      export function apply() { gate.setups++; return {} }
    `,
        )
        const syncing = f.modules.sync()
        t.after(async () => {
          g.release()
          await syncing
        })
        await bounded(g.entered)
        if (action === 'disable')
          f.setConfig({ ...f.config(), modules: { 'slow-import': { enabled: false } } })
        if (action === 'safeMode') f.setConfig({ ...f.config(), safeMode: true })
        if (action === 'stop') f.modules.stop('slow-import')

        const updated = action === 'stop' ? syncing : f.modules.sync()
        g.release()
        await bounded(Promise.all([syncing, updated]))
        assert.equal(g.state.setups, 0)
        assert.equal(f.modules.has('slow-import'), false)
      })
  })

  test('导入途中开启安全模式，恢复被替换的内置模块', async (t) => {
    let builtinStarts = 0
    const f = fixture(t, {
      builtins: [
        {
          id: 'slow-import',
          apply() {
            builtinStarts++
            return {}
          },
        },
      ],
    })
    await f.modules.boot()
    const g = gate(t)
    f.write(
      'slow-import',
      `
    const gate = ${g.source}
    gate.enter()
    await gate.ready
    export const name = 'slow-import'
      export function apply() { gate.setups++; return {} }
  `,
    )
    const syncing = f.modules.sync()
    t.after(async () => {
      g.release()
      await syncing
    })
    await bounded(g.entered)
    f.setConfig({ ...f.config(), safeMode: true })
    const updated = f.modules.sync()
    g.release()
    await bounded(Promise.all([syncing, updated]))
    assert.equal(g.state.setups, 0)
    assert.equal(builtinStarts, 2)
    assert.equal(f.modules.running('slow-import'), 'builtin')
  })

  test('记录替换版本时同步开启安全模式，不执行用户模块 setup', async (t) => {
    let builtinStarts = 0
    const f = fixture(t, {
      builtins: [
        {
          id: 'safe-replace',
          apply() {
            builtinStarts++
            return {}
          },
        },
      ],
      onSetConfig: (cfg) =>
        cfg.modules?.['safe-replace']?.forkedFrom ? { ...cfg, safeMode: true } : cfg,
    })
    await f.modules.boot()
    const g = gate(t)
    f.write(
      'safe-replace',
      `
    const gate = ${g.source}
    export const name = 'safe-replace'
      export function apply() { gate.setups++; return {} }
  `,
    )
    await f.modules.sync()
    assert.equal(g.state.setups, 0)
    assert.equal(builtinStarts, 2)
    assert.equal(f.modules.running('safe-replace'), 'builtin')
  })

  test('导入途中配置变化，不按旧快照关闭后面的内置模块', async (t) => {
    const state = { setups: 0 }
    const f = fixture(t, {
      builtins: [
        {
          id: 'builtin-late',
          apply() {
            state.setups++
            return {}
          },
        },
      ],
    })
    await f.modules.boot()
    const g = gate(t)
    f.write(
      'slow-import',
      `
    const gate = ${g.source}
    gate.enter()
    await gate.ready
    export const name = 'slow-import'
      export function apply() { return {} }
  `,
    )
    f.setConfig({
      ...f.config(),
      modules: { ...f.config().modules, 'builtin-late': { enabled: false } },
    })
    const syncing = f.modules.sync()
    t.after(async () => {
      g.release()
      await syncing
    })
    await bounded(g.entered)
    f.setConfig({ ...f.config(), modules: {} })
    const updated = f.modules.sync()
    g.release()
    await bounded(Promise.all([syncing, updated]))
    assert.equal(state.setups, 2)
    assert.equal(f.modules.running('builtin-late'), 'builtin')
  })

  test('聊天插件重载后同一会话能重新提示输入，卸载清空定时任务', async (t) => {
    const { registerTyping, createTyping } = await import('../../packages/modules/chat/media/typing.ts')
    const f = fixture(t, { builtins: [{ id: 'typing-probe', apply: registerTyping }] })
    let pings = 0
    const typing = createTyping({
      isDisposed: () => false,
      getConfig: () => ({ enabled: true }),
      bot: () => ({ async sendTyping() { pings++ } }),
      service: () => f.modules.services.get('chat-typing'),
    })
    const start = () => typing.startTyping('session', { kind: 'private', userId: '42' })
    await f.modules.boot()
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    start()
    start()
    assert.equal(pings, 1)
    t.mock.timers.tick(15_000)
    await new Promise(setImmediate)
    assert.equal(pings, 2)
    assert.deepEqual(f.modules.tasks().map(row => row.schedule), ['15000ms'])
    f.modules.stop('typing-probe')
    assert.deepEqual(f.modules.tasks(), [])
    t.mock.timers.tick(45_000)
    await new Promise(setImmediate)
    assert.equal(pings, 2)
    t.mock.timers.reset()
    await f.modules.sync()
    start()
    assert.equal(pings, 3)
    assert.equal(f.modules.tasks().length, 1)
    typing.stopTyping('session')
    assert.deepEqual(f.modules.tasks(), [])
    start()
    typing.stopAll()
    assert.deepEqual(f.modules.tasks(), [])
  })

  test('Satori 适配器心跳归属插件，重载时忽略旧连接的 READY 和关闭事件', async (t) => {
    const { AdapterRegistry } = await import('../../src/core/bot/adapter/registry.ts')
    const { satoriAdapter } = await import('../../packages/adapters/satori/src/index.ts')
    const adapters = new AdapterRegistry({ bots: new BotRegistry(), log() {} })
    t.after(() => adapters.stopAll())
    const ready = { data: JSON.stringify({ op: 4, body: { logins: [{ platform: 'qq', user: { id: '42' } }] } }) }
    let socket
    class Socket {
      static OPEN = 1
      readyState = 1
      constructor() {
        socket = this
        queueMicrotask(() => this.onmessage(ready))
      }
      close() { this.readyState = 3 }
    }
    const id = 'satori-probe'
    const f = fixture(t, {
      core: { adapters },
      builtins: [{
        id,
        async apply(ctx) {
          await ctx.adapter(satoriAdapter(undefined, Socket), { platform: 'qq', endpoint: 'http://localhost' })
        },
      }],
    })
    await f.modules.boot()
    const oldReady = socket.onmessage
    const oldClose = socket.onclose
    assert.deepEqual(f.modules.tasks().map(row => row.owner), [id])
    socket.onmessage(ready)
    assert.equal(f.modules.tasks().length, 1)
    f.modules.stop(id)
    assert.deepEqual(f.modules.tasks(), [])
    await f.modules.sync()
    const current = f.modules.tasks().map(row => row.id)
    assert.equal(current.length, 1)
    oldReady(ready)
    oldClose({ code: 1006 })
    assert.deepEqual(f.modules.tasks().map(row => row.id), current)
    f.modules.stop(id)
    assert.deepEqual(f.modules.tasks(), [])
  })

  test('旧实例清理时启动同名新实例，路由和监听器仍属于新实例', async (t) => {
    let f
    let starts = 0
    const events = []
    const builtin = {
      id: 'same-id',
      apply(api) {
        const instance = ++starts
        api.server.get('/probe', () => ({ instance }))
        api.on('probe', () => events.push(instance))
        if (instance === 1)
          api.on('dispose', () => {
            f.modules.sync()
          })
        return {}
      },
    }
    f = fixture(t, { builtins: [builtin] })
    await f.modules.boot()
    f.modules.stop('same-id')

    assert.equal(starts, 1)
    await f.modules.sync()
    assert.equal(starts, 2)
    assert.deepEqual(await f.modules.handle('/aurabot/api/probe'), { instance: 2 })
    f.modules.emit('probe')
    assert.deepEqual(events, [2])
  })

  test('boot 等待内置插件时卸载，不覆盖新实例全局对象、不启动 watcher', async (t) => {
    const f = fixture(t)
    const interval = t.mock.method(globalThis, 'setInterval')
    const booting = f.modules.boot()
    f.modules.dispose()
    const newer = { modules: {}, marker: 'newer-instance' }
    globalThis.aurabot = newer
    await bounded(booting)
    assert.equal(globalThis.aurabot, newer)
    assert.equal(interval.mock.calls.length, 0)
  })

  test('boot 等待用户 import 时卸载，完成后不启动 watcher、不覆盖新实例', async (t) => {
    const f = fixture(t)
    const g = gate(t)
    f.write(
      'slow-boot',
      `
    const gate = ${g.source}
    gate.enter()
    await gate.ready
    export const name = 'slow-boot'
      export function apply() { gate.setups++; return {} }
  `,
    )
    const interval = t.mock.method(globalThis, 'setInterval')
    const booting = f.modules.boot()
    t.after(async () => {
      g.release()
      await booting
    })
    await bounded(g.entered)
    f.modules.dispose()
    const newer = { modules: {}, marker: 'newer-instance' }
    globalThis.aurabot = newer
    g.release()
    await bounded(booting)
    assert.equal(globalThis.aurabot, newer)
    assert.equal(g.state.setups, 0)
    assert.equal(interval.mock.calls.length, 0)
    assert.equal(f.modules.has('slow-boot'), false)
  })

  test('异步清理拒绝被处理，正常和迟到清理均不影响其他资源', async (t) => {
    for (const late of [false, true])
      await t.test(late ? '迟到导出' : '正常导出', async (t) => {
        const f = fixture(t)
        await f.modules.boot()
        const g = gate(t)
        const unhandled = []
        const onUnhandled = (error) => unhandled.push(error)
        process.on('unhandledRejection', onUnhandled)
        t.after(() => process.off('unhandledRejection', onUnhandled))
        f.write(
          'async-cleanup',
          `
      const gate = ${g.source}
      export const name = 'async-cleanup'
      export async function apply(api) {
        ${late ? 'gate.enter(); await gate.ready' : ''}
        api.on('dispose', () => gate.events++)
        api.on('dispose', async () => {
          gate.cleanups++
          await Promise.resolve()
          throw new Error('expected async callback rejection')
        })
        api.server.get('/cleanup', () => ({ ok: true }))
        return { async dispose() {
          gate.disposed++
          await Promise.resolve()
          throw new Error('expected async cleanup rejection')
        } }
      }
    `,
        )
        const syncing = f.modules.sync()
        t.after(async () => {
          g.release()
          await syncing
        })
        if (late) await bounded(g.entered)
        else await bounded(syncing)
        assert.equal(f.modules.dispose(), undefined, '卸载接口保持同步')
        const shutdown = f.modules.shutdown()
        g.release()
        await bounded(shutdown)
        assert.equal(g.state.disposed, 1)
        assert.equal(g.state.cleanups, 1, '其他清理函数照常执行')
        assert.equal(g.state.events, 1, '单项失败不影响其余清理')
        assert.equal(f.modules.hasRoute('/aurabot/api/ext/async-cleanup/cleanup'), false)
        assert.equal(f.modules.has('async-cleanup'), false)
        assert.deepEqual(unhandled, [], '异步 dispose 错误不会成为未处理拒绝')
        assert.equal(
          f.warnings.filter((text) => text.includes('expected async callback rejection')).length,
          1,
        )
        assert.equal(
          f.warnings.filter((text) => text.includes('expected async cleanup rejection')).length,
          1,
        )
      })
  })
}
