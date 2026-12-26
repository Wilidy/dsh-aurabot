import test from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createModules } from '../../src/core/module/index.ts'
import { pluginDataDir } from '../../src/core/store/index.ts'
import { instanceSettings, publicPluginSettings, restorePluginSettings } from '../../src/core/config/plugin-settings.ts'
import { canvasTree, readSettings, writeSettings, cloneCanvasGroup, addCanvasInstance } from '../../src/core/config/state/files.ts'
import { createBackup, stageRestore, applyPendingRestore } from '../../packages/app/backup/backup.ts'

export function registerDependenciesTests({ movingHost, uuidOf, put, state, profile }) {
  test('移动服务前保护跨组的间接依赖草稿，写入竞争时恢复实际位置', async t => {
    const starts = []
    let race = false
    const { modules, root, add, move } = movingHost(t, [
      { id: 'provider', apply(ctx) { starts.push('provider'); ctx.provide('source', {}) } },
      { id: 'middle', inject: ['source'], apply(ctx) { starts.push('middle'); ctx.provide('relay', {}) } },
      { id: 'consumer', inject: ['relay'], apply() { starts.push('consumer') } },
    ], {}, (change, revision, dirty) => {
      if (race) canvasTree({ type: 'add', label: '其他窗口', parentId: root }, revision)
      return canvasTree(change, revision, dirty)
    })
    await modules.boot()
    const id = uuidOf('provider')
    const target = await add('新位置')
    await assert.rejects(move(id, target, new Set([uuidOf('consumer')])), /未保存/)
    assert.deepEqual(starts, ['provider', 'middle', 'consumer'])
    race = true
    await assert.rejects(move(id, target), /刷新/)
    await modules.sync()
    assert.equal(canvasTree().instances.find(item => item.id === id).groupId, root)
    assert.deepEqual(starts, ['provider', 'middle', 'consumer', 'provider', 'middle', 'consumer'])
  })

  test('父子组可以分别提供同名服务，消费者移动和祖先切换只沿当前路径重新绑定', async t => {
    const observed = []
    const provide = id => ({ id, apply(ctx) { ctx.provide('proxy', { id }) } })
    const client = {
      id: 'client', inject: ['proxy'],
      apply(ctx) {
        const proxy = ctx.require('proxy')
        observed.push([proxy.id, ctx.get('proxy').id, ctx.proxy.id, ctx.services.get('proxy').id])
        return { proxy }
      },
    }
    let jp, us, child
    const { modules, move, root } = movingHost(t, [provide('direct'), provide('japan'), provide('usa'), client], {}, canvasTree, () => {
      const edit = change => canvasTree(change, canvasTree().revision)
      const add = (label, parentId = canvasTree().rootId) =>
        edit({ type: 'add', label, parentId }).groups.find(row => row.label === label).id
      jp = add('日本')
      us = add('美国')
      child = add('请求', jp)
      const place = (id, groupId) => edit({ type: 'move', id, groupId })
      place(uuidOf('japan'), jp)
      place(uuidOf('usa'), us)
      place(uuidOf('client'), child)
    })
    await modules.boot()
    assert.equal(modules.services.get('proxy').id, 'direct')
    assert.equal(modules.use('client'), null)
    assert.equal(observed.at(-1)[0], 'japan')
    await move(child, us)
    assert.equal(observed.at(-1)[0], 'usa')
    await move(uuidOf('client'), root)
    assert.equal(modules.use('client').proxy.id, 'direct')
    assert.deepEqual(observed, ['japan', 'usa', 'direct'].map(id => Array(4).fill(id)))
  })

  test('同组服务冲突只关闭后来者，原服务移出时不自动重试，手工开启后恢复', async t => {
    const starts = []
    const { modules, move, add, enable } = movingHost(t, ['first', 'second'].map(id => ({
      id, apply(ctx) { starts.push(id); ctx.provide('special', { id }) },
    })))
    await modules.boot()
    assert.equal(readSettings().modules.second.enabled, false)
    const group = await add('新位置')
    await move(uuidOf('first'), group)
    await modules.sync()
    assert.equal(modules.services.has('special'), false)
    assert.match(modules.status().find(row => row.id === 'second').error, /重复注册/)
    assert.deepEqual(starts, ['first', 'second', 'first'])
    await enable('second')
    assert.equal(modules.services.get('special').id, 'second')
  })

  test('移入和移出覆盖服务会重启两侧的依赖，旁支继续使用根服务，未保存的目标使用者阻止移动', async t => {
    const starts = []
    const retained = []
    const provide = id => ({ id, apply(ctx) {
      ctx.provide('egress', { route: () => id })
      return { id }
    } })
    const client = id => ({
      id, inject: ['egress'],
      apply(ctx) {
        const route = ctx.require('egress').route
        if (id === 'old') retained.push(route)
        starts.push([id, route()])
        return { route, source: () => ctx.get('local')?.id }
      },
    })
    let from, to
    const { modules, move } = movingHost(t, [
      provide('direct'), provide('local'), client('old'), client('new'), client('unaffected'),
    ], {}, canvasTree, () => {
      const edit = change => canvasTree(change, canvasTree().revision)
      const add = label => edit({ type: 'add', label, parentId: canvasTree().rootId }).groups.find(row => row.label === label).id
      from = add('原组')
      to = add('目标组')
      for (const [key, groupId] of [['local', from], ['old', from], ['new', to]])
        edit({ type: 'move', id: uuidOf(key), groupId })
    })
    await modules.boot()
    const serviceId = uuidOf('local')
    const draft = uuidOf('new')
    await assert.rejects(move(serviceId, to, new Set([draft])), /未保存/)
    assert.deepEqual(starts, [['old', 'local'], ['new', 'direct'], ['unaffected', 'direct']])
    assert.equal(modules.use('unaffected').source(), undefined)
    assert.equal(modules.use('local'), null)
    await move(serviceId, to)
    assert.throws(() => retained[0](), /服务已停止/)
    assert.deepEqual(starts.slice(3).sort(), [['new', 'local'], ['old', 'direct']])
    await move(serviceId, from)
    assert.deepEqual(starts.slice(5).sort(), [['new', 'direct'], ['old', 'local']])
  })

  test('移入没有必需服务的分组后关闭，后续移入提供者也不自动重试', async t => {
    let original
    const starts = []
    const { modules, move, add, enable } = movingHost(t, [
      { id: 'source', apply(ctx) { ctx.provide('gateway', {}) } },
      { id: 'consumer', inject: ['gateway'], apply() { starts.push('start') } },
    ], {}, canvasTree, () => {
      const tree = canvasTree()
      original = canvasTree({ type: 'add', label: '原组', parentId: tree.rootId }, tree.revision)
        .groups.find(row => row.label === '原组').id
      for (const row of tree.instances)
        canvasTree({ type: 'move', id: row.id, groupId: original }, canvasTree().revision)
    })
    await modules.boot()
    const next = await add('新组')
    await move(uuidOf('consumer'), next)
    assert.equal(readSettings().modules.consumer.enabled, false)
    assert.match(modules.status().find(row => row.id === 'consumer').error, /gateway/)
    await move(uuidOf('source'), next)
    await modules.sync()
    assert.deepEqual(starts, ['start'])
    await enable('consumer')
    assert.deepEqual(starts, ['start', 'start'])
  })

  test('分组预览和复制均不启动或关闭原实例，副本独立且关闭，跳过不可复用项和凭据', async t => {
    let group, original
    const starts = []
    const fields = [
      { key: 'theme', type: 'text' },
      { key: 'parent', type: 'text' },
      { key: 'pass', type: 'password' },
      { key: 'url', type: 'text' },
      { key: 'rows', type: 'array', item: { type: 'object', fields: [
        { key: 'name', type: 'text' }, { key: 'private', type: 'text', role: 'secret' },
      ] } },
    ]
    const { modules, root } = movingHost(t, [
      { id: 'local', reusable: true, settings: fields, apply(ctx) { starts.push(ctx.instanceId) } },
      { id: 'single', reusable: false, apply(ctx) { starts.push(ctx.instanceId) } },
    ], {
      local: {
        theme: 'blue', pass: 'hidden', token: 'hidden', unknown: 13, url: 'https://user:hidden@host/',
        rows: [{ name: 'left', private: 'hidden' }],
        instances: [{ id: 'two', label: '第二份', enabled: true, config: { theme: 'green' } }],
      },
    }, () => { throw Error('不应逐次编辑') }, () => {
      const edit = change => canvasTree(change, canvasTree().revision)
      const add = (label, parentId) => edit({ type: 'add', label, parentId }).groups.find(row => row.label === label).id
      group = add('设备', canvasTree().rootId)
      const child = add('配件', group)
      original = uuidOf('local')
      const old = readSettings()
      const next = structuredClone(old)
      next.ext.local.instances[0].config.parent = original
      writeSettings(next, old)
      for (const row of canvasTree().instances)
        edit({ type: 'move', id: row.id, groupId: row.instance ? child : group })
    })
    await modules.boot()
    const before = canvasTree()
    const prior = [...starts]
    put(pluginDataDir('local'), 'history')
    const request = { id: group, revision: before.revision }
    assert.throws(() => modules.cloneGroup({ ...request, id: root }), /非根/)
    assert.throws(() => modules.cloneGroup({ ...request, dirty: new Set([original]) }), /未保存/)
    const preview = modules.cloneGroup({ ...request, preview: true })
    assert.equal(preview.groups, 2)
    assert.equal(preview.instances, 2)
    assert.deepEqual(preview.skipped.map(item => item.moduleId), ['single'])
    assert.equal(preview.groupId, undefined)
    assert.deepEqual(before, canvasTree())
    const result = modules.cloneGroup(request)
    assert.throws(() => modules.cloneGroup(request), /刷新/)
    assert.ok(result.groupId)
    const after = canvasTree()
    assert.equal(result.revision, after.revision)
    const added = after.groups.filter(row => !before.groups.some(old => old.id === row.id))
    assert.equal(added.length, 2)
    assert.ok(added.every(row => !row.enabled))
    const copy = after.instances.find(row => row.groupId === result.groupId)
    const sub = after.instances.find(row => row.groupId === added.find(row => row.parentId === result.groupId).id)
    assert.equal(copy.enabled, false)
    assert.equal(sub.enabled, false)
    assert.equal(sub.label, '第二份')
    assert.equal(copy.instance, copy.id)
    assert.notEqual(copy.id, original)
    const saved = readSettings()
    const config = instanceSettings(saved.ext.local, fields, sub.id)
    assert.deepEqual(config, { theme: 'green', parent: copy.id, rows: [{ name: 'left' }] })
    assert.deepEqual(instanceSettings(saved.ext.local, fields, copy.id), { theme: 'blue', rows: [{ name: 'left' }] })
    assert.equal(saved.ext.local.pass, 'hidden')
    assert.equal(existsSync(join(pluginDataDir('local', copy.id), 'state.txt')), false)
    assert.equal(state(pluginDataDir('local')), 'history')
    await modules.sync()
    assert.deepEqual(starts, prior)
    assert.equal(modules.running('local'), 'builtin')
    assert.equal(modules.running('local@' + copy.id), null)
    const schemas = new Map([['local', fields]])
    const form = publicPluginSettings(saved.ext, schemas)
    const edited = { local: { ...saved.ext.local, ...structuredClone(form.local) } }
    restorePluginSettings(edited, saved.ext, form, schemas)
    edited.local.theme = 'red'
    assert.deepEqual(instanceSettings(edited.local, fields, sub.id), config)
    const zip = await createBackup()
    modules.dispose()
    writeSettings({}, saved)
    assert.equal((await stageRestore(zip.file)).ok, true)
    assert.ok(applyPendingRestore(42) > 0)
    const restored = readSettings()
    assert.deepEqual(instanceSettings(restored.ext.local, fields, sub.id), config)
    assert.equal(uuidOf('local', copy.id), copy.id)
    assert.equal(canvasTree().instances.find(row => row.id === sub.id).enabled, false)
  })

  test('复制适配器组后保留准入范围，另建机器人身份，启用后不会读回主实例凭据', async t => {
    profile(t)
    const id = 'adapter-test'
    const range = { mode: 'allow', channels: ['777'], private: false }
    const chat = { personaId: 'a', waitMode: 'off', timeContext: false }
    const cfg = { modules: { [id]: { enabled: true } }, adapterRanges: { [id]: range }, adapterChat: { [id]: chat },
      ext: { [id]: { endpoint: 'ws://localhost', access: 'sensitive', privateState: 'old' } } }
    writeSettings(cfg, {})
    const initial = canvasTree()
    const group = canvasTree({ type: 'add', parentId: initial.rootId, label: '机器人' }, initial.revision)
      .groups.find(row => row.label === '机器人')
    const move = canvasTree({ type: 'move', id: uuidOf(id), groupId: group.id }, canvasTree().revision)
    const fields = [{ key: 'endpoint', type: 'text' }, { key: 'access', type: 'password' }]
    const catalog = new Map([[id, { reusable: true, fields, adapter: true }]])
    const { summary } = cloneCanvasGroup({ id: group.id, revision: move.revision }, catalog)
    const row = canvasTree().instances.find(item => item.groupId === summary.groupId)
    const key = id + '@' + row.id
    const saved = readSettings()
    assert.deepEqual(saved.modules[id].instanceBotIds, [key])
    assert.deepEqual(saved.adapterRanges[key], range)
    assert.deepEqual(saved.adapterChat[key], chat)
    assert.notEqual(saved.adapterChat[key], saved.adapterChat[id])
    const next = structuredClone(saved)
    next.ext[id].instances[0].enabled = true
    next.ext[id].endpoint = 'changed'
    next.ext[id].access = 'changed'
    writeSettings(next, saved)
    canvasTree({ type: 'update', id: summary.groupId, enabled: true }, canvasTree().revision)
    const loaded = readSettings()
    const calls = new Map()
    const modules = createModules({
      ctx: {}, core: {}, getConfig: () => loaded, setConfig() {}, readGroups: canvasTree,
      logger: { child: () => ({ info() {}, warn() {}, error() {}, debug() {} }) },
      version: 'test',
      builtins: [{ id, reusable: true, kind: 'adapter', settings: fields,
        apply(ctx, config) { calls.set(ctx.instanceId, config) } }],
    })
    try {
      await modules.boot()
      assert.equal(calls.size, 2)
      assert.equal(calls.get(id).access, 'changed')
      assert.equal(calls.get(key).endpoint, 'ws://localhost')
      assert.equal(calls.get(key).access, undefined)
      assert.equal(calls.get(key).privateState, undefined)
    } finally { modules.dispose() }
  })

  test('根组混排浏览器、分组和多份 QQ 时，保存并重读后每次新增都位于末尾', t => {
    profile(t)
    writeSettings({ modules: { browser: { enabled: true }, ffmpeg: { enabled: false } } }, {})
    const before = canvasTree()
    const top = before.rootId
    const siblings = tree => [
      ...tree.groups.filter(row => row.parentId === top),
      ...tree.instances.filter(row => row.groupId === top),
    ].sort((a, b) => a.order - b.order).map(row => row.id)
    const expected = siblings(before)
    const addFolder = label => {
      const next = canvasTree({ type: 'add', label, parentId: top }, canvasTree().revision)
      expected.push(next.groups.find(row => row.label === label).id)
    }
    const addQQ = () => {
      const { uuid } = addCanvasInstance({
        groupId: top, moduleId: 'adapter-qq-official', revision: canvasTree().revision, adapter: true,
      }, () => true)
      expected.push(uuid)
      assert.deepEqual(siblings(canvasTree()), expected)
      return uuid
    }
    addFolder('第一组')
    const first = addQQ()
    addFolder('第二组')
    const second = addQQ()
    const settings = readSettings()
    writeSettings({ ...settings, debug: !settings.debug }, settings)
    const reloaded = canvasTree()
    assert.deepEqual(siblings(reloaded), expected)
    assert.equal(reloaded.instances.find(row => row.id === first).instance, '')
    assert.equal(reloaded.instances.find(row => row.id === second).instance, second)
  })

  test('先撤销根账号再重读配置，第二份 QQ 保留原位置和撤销资格，过期请求不影响同名新配置', async t => {
    profile(t)
    const { registerConnectionRoutes } = await import('../../packages/app/panel/platform/connect.ts')
    const { loadConfig, commitConfig } = await import('../../src/core/config/state/persist.ts')
    const id = 'adapter-qq-official'
    const reusable = () => true
    const routes = new Map()
    writeSettings({ canvasInitialized: true, modules: { browser: { enabled: false } } }, {})
    const root = canvasTree().rootId
    const create = () => {
      const { uuid } = addCanvasInstance({
        groupId: root, moduleId: id, revision: canvasTree().revision, adapter: true,
      }, reusable)
      const row = canvasTree().instances.find(r => r.id === uuid)
      return {
        instance: row.instance ? id + '@' + row.instance : id,
        requestId: randomUUID().replaceAll('-', ''), reserved: { id: uuid, groupId: root },
      }
    }
    let cfg
    registerConnectionRoutes({
      http: { route: (path, handle) => routes.set(path, handle), readBody: req => req.body },
      qqScans: {}, biliScans: {}, notRainMeow: {},
      adapterRegistry: { connections: () => assert.fail('未提交的向导不应该读写账号档案') },
      mods: {
        adapterCatalog: { list: () => [{ id, fields: [{ key: 'appId' }, { key: 'clientSecret' }] }] },
        sync: async () => {},
      },
      getConfig: () => cfg,
      setConfig: next => { cfg = commitConfig(next, cfg, reusable) },
    })
    const cancel = async body => {
      cfg = loadConfig(reusable)
      const reply = await routes.get('/panel/connect/remove')({ method: 'POST', body })
      assert.ok(reply.ok, reply.message)
    }
    const first = create()
    const second = create()
    const position = canvasTree().instances.find(r => r.id === second.reserved.id).order
    await cancel(first)
    const rows = canvasTree().instances.filter(r => r.moduleId === id)
    assert.deepEqual(rows.map(r => [r.id, r.order]), [[second.reserved.id, position]])
    assert.deepEqual(loadConfig(reusable).modules[id].instanceBotIds, [second.instance])
    await cancel(second)
    assert.equal(loadConfig(reusable).modules[id], undefined)
    const fresh = create()
    assert.equal(fresh.instance, first.instance)
    assert.notEqual(fresh.reserved.id, first.reserved.id)
    await cancel(first)
    assert.deepEqual(canvasTree().instances.filter(r => r.moduleId === id).map(r => r.id), [fresh.reserved.id])
  })

  test('目标组内原子新建空配置，首份和副本均关闭，拒绝陈旧目录和不可复用插件', t => {
    profile(t)
    writeSettings({ modules: { voice: { enabled: true } }, ext: { voice: { token: 'keep' } } }, {})
    const root = canvasTree()
    const tree = canvasTree({ type: 'add', label: '工作', parentId: root.rootId }, root.revision)
    const groupId = tree.groups.find(g => g.label === '工作').id
    const add = (moduleId, revision = canvasTree().revision, reusable = true) =>
      addCanvasInstance({ groupId, moduleId, revision, adapter: false }, () => reusable)
    const first = add('filter')
    assert.equal(first.raw.modules.filter.enabled, false)
    assert.throws(() => add('filter', tree.revision), /分组已更新/)
    assert.throws(() => add('filter', undefined, false), /不支持多份/)
    assert.throws(() => addCanvasInstance({ groupId: 'missing', moduleId: 'voice',
      revision: canvasTree().revision, adapter: false }, () => true), /目标分组/)
    const second = add('filter')
    const third = add('voice')
    assert.deepEqual(third.raw.ext.voice.instances,
      [{ id: third.uuid, enabled: false, detached: true, config: {} }])
    assert.equal(third.raw.ext.voice.token, 'keep')
    assert.equal(third.raw.modules.voice.enabled, true)
    const rows = canvasTree().instances.filter(x => x.groupId === groupId).sort((a, b) => a.order - b.order)
    assert.deepEqual(rows.map(x => x.id), [first.uuid, second.uuid, third.uuid])
    assert.ok(rows.every(x => x.enabled === false))
    assert.equal(rows[0].instance, '')
  })
}
