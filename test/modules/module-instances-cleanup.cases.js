import { bindInstances, emptyTree } from '../../src/core/config/canvas/tree.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { Schema } from '../../src/core/config/shape/schema.ts'

export function registerCleanupTests({ fixture, state, multiModuleSource }) {
  test('停用调用方会取消它的 FFmpeg 任务，保留其他实例的任务', async (t) => {
    const jobs = []
    const service = {
      path: () => 'ffmpeg',
      run: (_, { signal }) => {
        jobs.push(signal)
        return new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      },
    }
    const provider = {
      id: 'media-probe',
      name: 'media-probe',
      apply(ctx) {
        ctx.provide('ffmpeg', service)
      },
    }
    const f = fixture(t, {}, [provider])
    for (const id of ['first-job', 'second-job'])
      f.write(
        id,
        "export const inject = ['ffmpeg']; export function apply(ctx) { void ctx.ffmpeg.run(['-version']).catch(e => { if (e.name !== 'AbortError') throw e }) }",
      )
    await f.modules.boot()
    assert.equal(jobs.length, 2)
    await f.modules.reload('first-job')
    assert.equal(jobs.length, 3)
    assert.equal(jobs.filter((signal) => signal.aborted).length, 1)
    f.modules.dispose()
    assert.ok(jobs.every((signal) => signal.aborted))
  })

  test('实例重载隔离作用域、清掉延时回调并拒绝旧异步结果', async (t) => {
    const instances = []
    let ticks = 0,
      cleanups = 0
    const f = fixture(t, {}, [
      {
        id: 'scope-probe',
        name: 'scope-probe',
        apply(ctx) {
          instances.push(ctx)
          ctx.setTimeout(() => ticks++, 80)
          ctx.on('dispose', () => {
            cleanups++
          })
        },
      },
    ])
    await f.modules.boot()
    const [old] = instances
    assert.equal(old.private().scope, old.scope)
    let finish
    const pending = old.scope.run(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await f.modules.reload('scope-probe')
    assert.equal(old.scope.isActive, false)
    assert.equal(instances[1].scope.isActive, true)
    assert.equal(cleanups, 1)
    finish('late')
    await assert.rejects(pending, { name: 'AbortError' })
    await assert.rejects(
      old.scope.run(() => {
        throw Error('不应执行')
      }),
      { name: 'AbortError' },
    )
    await new Promise((resolve) => setTimeout(resolve, 130))
    assert.equal(ticks, 1)
    f.modules.dispose()
    assert.equal(cleanups, 2)
    assert.equal(instances[1].scope.isActive, false)
  })

  test('浏览器启动同时绑定调用插件和单次操作的取消信号', async (t) => {
    const signals = []
    const instances = []
    const browser = {
      launch: async ({ signal }) => {
        signals.push(signal)
        return {}
      },
    }
    const f = fixture(t, {}, [
      {
        id: 'browser-probe',
        name: '浏览器',
        apply(ctx) {
          ctx.provide('puppeteer', browser)
        },
      },
      {
        id: 'page-probe',
        name: '浏览器调用方',
        inject: ['puppeteer'],
        apply(ctx) {
          instances.push(ctx)
        },
      },
    ])
    await f.modules.boot()
    const client = instances[0].puppeteer
    const operation = new AbortController()
    await client.launch({ signal: operation.signal })
    await client.launch()
    operation.abort()
    assert.equal(signals[0].aborted, true)
    assert.equal(signals[1].aborted, false)
    await f.modules.reload('page-probe')
    assert.equal(signals[1].aborted, true)
    await assert.rejects(client.launch(), { name: 'AbortError' })
    await instances[1].puppeteer.launch()
    assert.equal(signals.length, 3)
    assert.equal(signals[2].aborted, false)
  })

  test('24 个前端入口并发注册，公布各自服务的端口，替换、冲突与卸载会释放监听', async (t) => {
    const contexts = {}
    const ids = Array.from({ length: 24 }, (_, index) => 'pages-' + index)
    const f = fixture(
      t,
      {},
      ids.map((id) => ({
        id,
        apply(ctx) {
          contexts[id] = ctx
        },
      })),
    )
    f.config().consoleNetwork = { host: '0.0.0.0', portStart: 8777, portEnd: 8797 }
    await f.modules.boot()
    const servers = []
    function options(index) {
      return {
        name: '页面 ' + index,
        path: '/page-' + index,
        entry: '/app/',
        localOnly: index % 2 === 0,
        createServer() {
          const server = createServer((req, res) => res.end(index + ' ' + req.url))
          servers.push(server)
          return server
        },
      }
    }
    const urls = await Promise.all(ids.map((id, index) => contexts[id].page(options(index))))
    assert.equal(new Set(urls.map((page) => new URL(page.url).port)).size, 24)
    const rows = f.modules.pages()
    await Promise.all(
      urls.map(async (page, index) => {
        const row = rows.find((row) => row.path === '/page-' + index)
        assert.equal(row.url, page.url)
        assert.equal(row.followConsoleNetwork, false)
        const request = new URL(page.url)
        assert.equal(request.hostname, '127.0.0.1')
        request.hostname = '127.0.0.1'
        assert.equal(await (await fetch(request)).text(), index + ' /app/')
      }),
    )
    const before = servers.length
    await assert.rejects(contexts[ids[1]].page(options(0)), /已经被/)
    assert.ok(servers.slice(before).every((server) => !server.listening))
    const replacement = await contexts[ids[0]].page(options(0))
    urls[0].dispose()
    assert.ok(f.modules.pages().some((row) => row.url === replacement.url))
    replacement.dispose()
    assert.equal(f.modules.pages().length, 23)
    for (const id of ids) f.config().modules[id].enabled = false
    await f.modules.sync()
    assert.equal(f.modules.pages().length, 0)
    assert.ok(servers.every((server) => !server.listening))
  })

  test('旧版网上冲浪可注册动态提示和 bilibili，动态订阅等依赖就绪后恢复', async t => {
    const f = fixture(t)
    f.write('bili-dynamic', "export const inject = ['bilibili']; export function apply(ctx) { return { active: ctx.require('bilibili').ok } }")
    f.write('bili-surf', `
    import { Schema } from 'aurabot'
    import { Schema as same } from '@aurabot/plugin-api'
    export function apply(ctx) {
      if (Schema !== same) throw Error('SDK mismatch')
      ctx.prompt(({ target }) => '旧版-' + target.id)
      ctx.reminder.add('早期插件')
      ctx.prompt.context('current', '新版插件')
      ctx.provide('bilibili', { ok: true })
      return { schema: Schema }
    }
  `)
    await f.modules.boot()
    await f.modules.sync()
    assert.equal(f.modules.use('bili-surf')?.schema, Schema, f.warnings.join('\n'))
    assert.equal(f.modules.use('bili-dynamic')?.active, true, f.warnings.join('\n'))
    const where = { chat: { chatId: 'group:111#qq/one', kind: 'group' }, target: { id: '111', type: 'group', platform: 'qq', botId: 'one' } }
    const prompt = f.modules.contextFor(where)
    for (const text of ['旧版-111', '早期插件', '新版插件']) assert.ok(prompt.includes(text), prompt)
    f.modules.stop('bili-surf')
    assert.equal(f.modules.contextFor(where), '')
    assert.equal(f.modules.has('bili-dynamic'), false)
  })

  test('同名服务按实际开启顺序，后开者报错并回收已注册服务', async t => {
    const f = fixture(t)
    f.write('aa-second', "export function apply(ctx) { ctx.provide('partial', {}); ctx.provide('tts', { id: 'second' }) }")
    f.write('zz-first', "export function apply(ctx) { ctx.provide('tts', { id: 'first' }) }")
    f.config().modules['aa-second'].enabled = false
    await f.modules.boot()
    f.config().modules['aa-second'].enabled = true
    await f.modules.sync()
    assert.equal(f.modules.services.get('tts').id, 'first')
    assert.equal(f.modules.services.has('partial'), false)
    const err = f.modules.status().find(m => m.id === 'aa-second').error
    assert.match(err, /tts.*zz-first.*aa-second.*重复注册/)
    f.config().modules['zz-first'].enabled = false
    await f.modules.sync()
    assert.equal(f.modules.services.get('tts')?.id, 'second')
  })

  test('冻结祖先时只回收子树实例，恢复不重启同包其他分组的实例，也不改写开关', async t => {
    const id = 'transport'
    const parent = randomUUID()
    const child = randomUUID()
    const tree = bindInstances(emptyTree(), ['', 'other', 'off'].map(instance =>
      ({ id, instance, uuid: randomUUID() })))
    tree.groups.push(
      { id: parent, parentId: tree.rootId, enabled: false, label: '父组', order: 4 },
      { id: child, parentId: parent, enabled: true, label: '子组', order: 0 },
    )
    tree.instances[0].groupId = child
    tree.instances[2].groupId = child
    const started = []
    const stopped = []
    const f = fixture(t, {
      transport: { instances: [{ id: 'other' }, { id: 'off', enabled: false }] },
    }, [{
      id, kind: 'adapter', reusable: true,
      apply(ctx) {
        started.push(ctx.instanceId)
        return { dispose() { stopped.push(ctx.instanceId) } }
      },
    }], {}, () => tree)
    const switches = structuredClone(f.config())
    await f.modules.boot()
    assert.deepEqual(started, ['transport@other'])
    tree.groups[1].enabled = true
    await f.modules.refreshGroups()
    assert.deepEqual(stopped, [])
    assert.deepEqual(started, ['transport@other', 'transport'])
    tree.groups[1].enabled = false
    await f.modules.refreshGroups()
    await f.modules.sync()
    assert.deepEqual(stopped, ['transport'])
    assert.deepEqual(f.modules.instances(id), ['other'])
    assert.deepEqual(f.config(), switches)
  })

  test('冻结分组不执行独立包入口，恢复后只导入一次，停用整个分组清理路由', async t => {
    const tree = bindInstances(emptyTree(), [{ id: 'multi', uuid: randomUUID() }])
    const group = { id: randomUUID(), parentId: tree.rootId, enabled: false, label: '隔离', order: 1 }
    tree.groups.push(group)
    tree.instances[0].groupId = group.id
    const f = fixture(t, {}, [], {}, () => tree)
    const key = '__aurabot_instances_' + randomUUID()
    const s = state(t, f.modules, key)
    f.write('multi', multiModuleSource(key) + '\nstate.imported = (state.imported || 0) + 1')
    await f.modules.boot()
    assert.equal(s.get().imported, undefined)
    group.enabled = true
    await f.modules.refreshGroups()
    assert.equal(s.get().imported, 1)
    assert.equal(f.modules.hasRoute('/aurabot/api/ext/multi/who'), true)
    group.enabled = false
    await f.modules.refreshGroups()
    assert.equal(s.get().disposed, 1)
    assert.equal(f.modules.hasRoute('/aurabot/api/ext/multi/who'), false)
    assert.equal(f.config().modules.multi.enabled, true)
  })

  test('同一开发插件的主配置和副配置在不同组，冻结任一组均不重连另一份', async t => {
    const tree = bindInstances(emptyTree(), ['', 'backup'].map(instance =>
      ({ id: 'multi', uuid: randomUUID(), instance })))
    const group = { id: randomUUID(), parentId: tree.rootId, enabled: true, label: '本地', order: 2 }
    tree.groups.push(group)
    tree.instances[0].groupId = group.id
    const f = fixture(t, { multi: { tag: 'base', instances: [{ id: 'backup', config: { tag: 'extra' } }] } },
      [], {}, () => tree)
    const key = '__aurabot_instances_' + randomUUID()
    const s = state(t, f.modules, key)
    f.write('multi', multiModuleSource(key))
    await f.modules.boot()
    group.enabled = false
    await f.modules.refreshGroups()
    assert.equal(s.get().disposed, 1)
    assert.deepEqual(f.modules.instances('multi'), ['backup'])
    group.enabled = true
    await f.modules.refreshGroups()
    assert.equal(s.get().disposed, 1)
    assert.deepEqual(s.get().runs.map(item => item.tag), ['base', 'extra', 'base'])
    tree.instances[0].groupId = tree.rootId
    await f.modules.refreshGroups()
    assert.equal(s.get().disposed, 2)
    assert.deepEqual(s.get().runs.map(item => item.tag), ['base', 'extra', 'base', 'base'])
    tree.instances[1].groupId = group.id
    group.enabled = false
    await f.modules.refreshGroups()
    assert.equal(s.get().disposed, 3)
    assert.deepEqual(f.modules.instances('multi'), [])
    assert.equal(f.modules.hasRoute('/aurabot/api/ext/multi/who'), true)
  })
}
