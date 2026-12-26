import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { createModules } from '../../src/core/module/index.ts'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { dataDir, pluginDataDir, preparePluginPurge } from '../../src/core/store/index.ts'
import { instanceSettings, publicPluginSettings, restorePluginSettings } from '../../src/core/config/plugin-settings.ts'
import { canvasTree, readSettings, writeSettings, cloneCanvasGroup, addCanvasInstance } from '../../src/core/config/state/files.ts'
import { createBackup, stageRestore, applyPendingRestore, pendingModules, setPendingModules } from '../../packages/app/backup/backup.ts'
import { readEntries } from '../../packages/app/backup/zip-read.ts'

function profile(t) {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-canvas-data-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(root)
  })
  prepareStorage()
  return root
}

function put(dir, value) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'state.txt'), value)
}

const state = dir => readFileSync(join(dir, 'state.txt'), 'utf8')
const uuidOf = (id, instance = '') => canvasTree().instances.find(row =>
  row.moduleId === id && row.instance === instance).id

test('主配置与副配置从旧目录独立迁移，移动不改目录，复制同样的配置拿不到原文件', t => {
  const root = profile(t)
  const old = join(root, 'data/plugins/@first/weather')
  put(old, 'base')
  put(join(old, 'instances', 'second'), 'secondary')
  put(join(old, 'instances', 'retired'), 'private')
  const id = 'first/weather'
  const initial = { ext: { [id]: { instances: [{ id: 'second', config: { city: '成都' } }] } } }
  writeSettings(initial, {})
  const primary = pluginDataDir(id)
  const second = pluginDataDir(id, 'second')
  assert.equal(primary, join(root, 'data/instances', uuidOf(id), 'data'))
  assert.equal(second, join(root, 'data/instances', uuidOf(id, 'second'), 'data'))
  assert.equal(state(primary), 'base')
  assert.equal(state(second), 'secondary')
  assert.equal(state(join(root, 'data/unbound-instances', uuidOf(id), 'retired')), 'private')
  assert.equal(existsSync(join(primary, 'instances')), false)
  assert.equal(dataDir('modules-data', id, 'instances', 'second'), second)
  const tree = canvasTree()
  const next = canvasTree({ type: 'add', parentId: tree.rootId, label: '业务' }, tree.revision)
  const target = next.groups.find(row => row.label === '业务')
  canvasTree({ type: 'move', id: uuidOf(id, 'second'), groupId: target.id }, next.revision)
  const copy = structuredClone(initial)
  copy.ext[id].instances.push({ ...copy.ext[id].instances[0], id: 'copy' })
  copy.ext[id].instances.push({ id: 'retired' })
  writeSettings(copy, initial)
  assert.equal(existsSync(join(pluginDataDir(id, 'retired'), 'state.txt')), false)
  assert.notEqual(pluginDataDir(id, 'copy'), second)
  assert.equal(existsSync(join(pluginDataDir(id, 'copy'), 'state.txt')), false)
  prepareStorage()
  readSettings()
  assert.equal(pluginDataDir(id, 'second'), second)
  assert.equal(state(second), 'secondary')
})

test('删除并重新添加同名副配置不继承历史，卸载清理只针对当时的实例', t => {
  profile(t)
  const cfg = { ext: { example: { instances: [{ id: 'second' }] }, another: {} } }
  writeSettings(cfg, {})
  const old = pluginDataDir('example', 'second')
  put(old, 'private')
  const base = pluginDataDir('example')
  put(base, 'base')
  const another = pluginDataDir('another')
  put(another, 'keep')
  const clear = preparePluginPurge('example')
  const removed = { ext: { another: {} } }
  writeSettings(removed, cfg)
  writeSettings(cfg, removed)
  const fresh = pluginDataDir('example', 'second')
  assert.notEqual(old, fresh)
  assert.ok(!existsSync(join(fresh, 'state.txt')))
  put(fresh, 'fresh')
  clear()
  assert.ok(!existsSync(old))
  assert.ok(!existsSync(base))
  assert.equal(state(another), 'keep')
  assert.equal(state(fresh), 'fresh')
})

test('运行中的 ctx.baseDir 与 ctx.dataDir 使用同一真实 UUID 路径，重启保持数据', async t => {
  const root = profile(t)
  const cfg = { modules: { example: { enabled: true } }, ext: { example: { instances: [{ id: 'second' }] } } }
  writeSettings(cfg, {})
  const seen = []
  const modules = createModules({
    ctx: {}, core: {}, getConfig: () => cfg, setConfig() {}, readGroups: canvasTree, writeGroups: canvasTree,
    logger: { child: () => ({ info() {}, warn() {}, error() {}, debug() {} }) },
    version: 'test',
    builtins: [{
      id: 'example', reusable: true,
      apply(ctx) {
        assert.throws(() => ctx.dataDir('../owner.json'), /超出当前插件/)
        seen.push([ctx.instanceId, ctx.baseDir, ctx.dataDir(), ctx.instanceUuid])
        put(ctx.dataDir(), ctx.instanceId)
      },
    }],
  })
  try {
    await modules.boot()
    assert.equal(seen.length, 2)
    for (const [key, home, path, instanceUuid] of seen) {
      const uuid = uuidOf('example', key.split('@')[1])
      assert.equal(instanceUuid, uuid)
      assert.equal(home, join(root, 'data/instances', uuid))
      assert.equal(path, join(home, 'data'))
      assert.equal(lstatSync(path).isSymbolicLink(), false)
      assert.equal(state(path), key)
    }
    await modules.reload('example@second')
    assert.deepEqual(seen[2], seen[1])
  } finally { modules.dispose() }
})

test('ZIP 仅携带活跃映射中的业务文件，排除登录凭据、旧实例和工作目录元数据，恢复使用原 UUID', async t => {
  profile(t)
  const before = { ext: { weather: {}, retired: {}, bilibili: {}, 'adapter-bilibili': { instances: [{ id: 'b' }] } } }
  writeSettings(before, {})
  const weather = pluginDataDir('weather')
  const old = uuidOf('retired')
  put(weather, 'from backup')
  put(pluginDataDir('retired'), 'deleted')
  put(join(pluginDataDir('bilibili'), 'accounts'), 'login')
  put(join(pluginDataDir('adapter-bilibili', 'b'), 'adapter/adapter-bilibili'), 'ticket')
  const cfg = structuredClone(before)
  delete cfg.ext.retired
  writeSettings(cfg, before)
  const uuid = uuidOf('weather')
  const zip = await createBackup()
  const fh = await open(zip.file)
  try {
    const items = (await readEntries(fh, (await fh.stat()).size)).map(e => e.name)
    assert.deepEqual(items.filter(path => path.startsWith('data/instances/')),
      ['data/instances/' + uuid + '/data/state.txt'])
    assert.ok(!items.some(path => path.includes(old)))
  } finally { await fh.close() }
  put(weather, 'changed')
  writeSettings({}, cfg)
  writeSettings(cfg, {})
  assert.notEqual(uuidOf('weather'), uuid)
  assert.equal((await stageRestore(zip.file)).ok, true)
  assert.ok(applyPendingRestore(42) > 0)
  readSettings()
  assert.equal(uuidOf('weather'), uuid)
  assert.equal(state(pluginDataDir('weather')), 'from backup')
})

test('拒绝链接目录或被替换的所有权记录，清理不能越过实例边界', t => {
  const root = profile(t)
  writeSettings({ ext: { probe: {}, other: {} } }, {})
  const uuid = uuidOf('probe')
  const home = join(root, 'data/instances', uuid)
  const other = pluginDataDir('other')
  put(other, 'keep')
  mkdirSync(home, { recursive: true })
  symlinkSync(other, join(home, 'data'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => pluginDataDir('probe'), /目录/)
  assert.throws(preparePluginPurge('probe'), /目录/)
  writeFileSync(join(home, 'owner.json'), JSON.stringify({ packageName: '@local/other' }))
  assert.throws(() => pluginDataDir('probe'), /属于其他插件/)
  assert.equal(state(other), 'keep')
})

test('已删除的 UUID 即使再被用作显示用实例 ID，也不能接管旧数据', t => {
  profile(t)
  const id = randomUUID()
  const cfg = { ext: { example: { instances: [{ id }] } } }
  writeSettings(cfg, {})
  assert.equal(uuidOf('example', id), id)
  const old = pluginDataDir('example', id)
  put(old, 'retired')
  writeSettings({}, cfg)
  writeSettings(cfg, {})
  assert.notEqual(uuidOf('example', id), id)
  assert.equal(state(old), 'retired')
  assert.equal(existsSync(join(pluginDataDir('example', id), 'state.txt')), false)
})

test('原记忆工作目录的人物卡归入实例数据，重启不再重复迁移', t => {
  const root = profile(t)
  const old = join(root, 'data/homes/memory/person-cards')
  put(old, 'friend')
  writeSettings({ modules: { memory: { enabled: true } } }, {})
  assert.equal(existsSync(old), false)
  const path = join(pluginDataDir('memory'), 'person-cards')
  assert.equal(state(path), 'friend')
  prepareStorage()
  readSettings()
  assert.equal(state(path), 'friend')
})

test('移动上级分组只重载受影响实例，先释放旧资源，同级排序不重启，未保存时不写盘', async t => {
  profile(t)
  const cfg = { modules: { first: { enabled: true }, other: { enabled: true } } }
  writeSettings(cfg, {})
  const first = uuidOf('first')
  const other = uuidOf('other')
  const edit = (change, dirty) => canvasTree(change, canvasTree().revision, dirty)
  const add = (label, parentId = canvasTree().rootId) =>
    edit({ type: 'add', label, parentId }).groups.find(row => row.label === label).id
  const left = add('分组 A')
  const right = add('分组 B')
  const nested = add('内层', left)
  edit({ type: 'move', id: first, groupId: nested })
  const ops = []
  const modules = createModules({
    ctx: {}, core: {}, getConfig: () => cfg, setConfig() {}, readGroups: canvasTree, writeGroups: canvasTree,
    logger: { child: () => ({ info() {}, warn() {}, error() {}, debug() {} }) },
    version: 'test',
    builtins: ['first', 'other'].map(id => ({
      id,
      apply(ctx) {
        const path = ctx.dataDir()
        ops.push('start ' + id)
        if (existsSync(join(path, 'state.txt'))) assert.equal(state(path), id)
        else put(path, id)
        return { async dispose() {
          await new Promise(resolve => setTimeout(resolve, 15))
          ops.push('stop ' + id)
        } }
      },
    })),
  })
  try {
    await modules.boot()
    ops.length = 0
    const root = canvasTree().rootId
    const before = canvasTree()
    const move = { type: 'move', id: left, groupId: right }
    await assert.rejects(modules.changeGroup(move, before.revision, new Set([first])), /未保存/)
    await assert.rejects(modules.changeGroup(move, before.revision - 1), /刷新/)
    await assert.rejects(modules.changeGroup({ ...move, groupId: nested }, before.revision), /循环|自身|环/)
    assert.throws(() => edit({ type: 'move', id: first, groupId: right }, new Set([first])), /未保存/)
    assert.deepEqual(canvasTree(), before)
    await assert.rejects(modules.reloadBranch(left, before.revision, new Set([first])), /未保存/)
    await assert.rejects(modules.reloadBranch(root, before.revision, new Set()), /根分组/)
    await assert.rejects(modules.reloadBranch(first, before.revision - 1, new Set()), /刷新/)
    assert.deepEqual(ops, [])
    for (const id of [left, first]) {
      await modules.reloadBranch(id, before.revision, new Set([other]))
      assert.deepEqual(ops, ['stop first', 'start first'])
      ops.length = 0
      assert.deepEqual(canvasTree(), before)
    }
    const sorted = await modules.changeGroup({ type: 'move', id: right, groupId: root, before: left }, before.revision)
    assert.deepEqual(ops, [])
    const dir = pluginDataDir('first')
    await modules.changeGroup(move, sorted.revision, new Set([other]))
    assert.deepEqual(ops, ['stop first', 'start first'])
    assert.equal(pluginDataDir('first'), dir)
    assert.equal(state(dir), 'first')
    assert.equal(uuidOf('first'), first)
    assert.equal(modules.has('other'), true)
  } finally { modules.dispose() }
})

function movingHost(t, builtins, ext = {}, writeGroups = canvasTree, arrange = () => {}) {
  profile(t)
  let cfg = { modules: Object.fromEntries(builtins.map(({ id }) => [id, { enabled: true }])), ext }
  writeSettings(cfg, {})
  arrange()
  cfg = readSettings()
  const modules = createModules({
    ctx: {}, core: {}, getConfig: () => cfg,
    setConfig(next) {
      writeSettings(next, cfg)
      cfg = next
      modules.stopDisabled()
    },
    readGroups: canvasTree, writeGroups,
    copyGroup(request, catalog) {
      const { raw, summary } = cloneCanvasGroup(request, catalog)
      if (raw) cfg = raw
      return summary
    },
    logger: { child: () => ({ info() {}, warn() {}, error() {}, debug() {} }) },
    version: 'test', builtins,
  })
  t.after(() => modules.dispose())
  const root = canvasTree().rootId
  return {
    modules, root,
    async enable(id) {
      const next = { ...cfg, modules: { ...cfg.modules, [id]: { enabled: true } } }
      writeSettings(next, cfg)
      cfg = next
      await modules.sync()
    },
    async add(label) {
      const tree = await modules.changeGroup({ type: 'add', label, parentId: root }, canvasTree().revision)
      return tree.groups.find(row => row.label === label).id
    },
    move(id, groupId, dirty) {
      return modules.changeGroup({ type: 'move', id, groupId }, canvasTree().revision, dirty)
    },
  }
}

test('连续移动打断尚未完成的启动，旧代次不能再注册服务，迟到的导出仍被回收', { timeout: 5000 }, async t => {
  const entered = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const ops = []
  let stalled, current, staleError
  const where = () => canvasTree().instances.find(row => row.moduleId === 'connection').groupId
  const { modules, root, add, move } = movingHost(t, [{
    id: 'connection',
    async apply(ctx) {
      const target = where()
      ops.push(['start', target])
      ctx.on('dispose', () => ops.push(['stop', where()]))
      if (target === stalled) {
        entered.resolve()
        await gate.promise
        try { ctx.provide('obsolete', {}) } catch (error) { staleError = error }
        return { dispose() { ops.push(['late', target]) } }
      }
      current = ctx
      ctx.provide('location', { target })
    },
  }])
  await modules.boot()
  const id = uuidOf('connection')
  stalled = await add('美国')
  const last = await add('香港')
  const first = move(id, stalled)
  await entered.promise
  try {
    await Promise.all([first, move(id, last)])
    assert.deepEqual(ops, [['start', root], ['stop', root], ['start', stalled], ['stop', stalled], ['start', last]])
    assert.equal(current.services.get('location').target, last)
  } finally { gate.resolve() }
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(ops.at(-1), ['late', stalled])
  assert.ok(staleError)
  assert.equal(modules.services.has('location'), false)
  assert.equal(current.services.get('location').target, last)
})

for (const instance of ['', 'second']) {
  test('移动后启动失败保留新位置，关闭并记录错误，保留同包另一实例 ' + (instance || 'main'), async t => {
    const key = instance ? 'transport@second' : 'transport'
    const sibling = instance ? 'transport' : 'transport@second'
    const attempts = []
    let fail = false
    const { modules, root, add, move } = movingHost(t, [{
      id: 'transport', reusable: true,
      apply(ctx) {
        attempts.push(ctx.instanceId)
        if (fail && ctx.instanceId === key) throw Error('目标连接不可用')
      },
    }], { transport: { instances: [{ id: 'second', enabled: true }] } })
    await modules.boot()
    const id = uuidOf('transport', instance)
    const target = await add('新位置')
    fail = true
    const tree = await move(id, target)
    const row = tree.instances.find(item => item.id === id)
    assert.equal(row.groupId, target)
    assert.equal(row.enabled, false)
    assert.equal(modules.running(key), null)
    assert.equal(modules.running(sibling), 'builtin')
    const cfg = readSettings()
    assert.equal(instance ? cfg.ext.transport.instances[0].enabled : cfg.modules.transport.baseEnabled, false)
    fail = false
    await modules.sync()
    await move(id, root)
    const status = modules.status().find(item => item.id === 'transport')
    assert.match((instance ? status.instances.find(item => item.key === key) : status).error, /目标连接不可用/)
    assert.deepEqual(attempts, ['transport', 'transport@second', key])
  })
}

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

test('语音副本面板按实例 ID 保留密钥，调序、修改音色和移除密钥互不影响', async () => {
  const { normalize, publicConfig, mergeFromPanel } = await import('../../src/core/config/index.ts')
  const schemas = new Map([['voice', []]])
  const source = normalize({ voice: { voice: 'primary', fishApiKey: 'main-key' }, ext: { voice: {
    instances: ['a', 'b'].map(id => ({ id, detached: true, enabled: true, config: {
      engine: 'edge', voice: id, volcano: { apiKey: 'key-' + id }, http: { headers: 'secret-' + id },
      breeze: { password: 'password-' + id }, internal: 'server-only',
    } })),
  } } })
  const settings = publicConfig(source, schemas).ext.voice
  assert.doesNotMatch(JSON.stringify(settings), /main-key|key-[ab]|secret-[ab]|password-[ab]|server-only|primary/)
  assert.equal(settings.instances[0].config.volcano.apiKeySet, true)
  settings.instances.reverse()
  settings.instances[0].config.volcano.apiKey = null
  settings.instances[1].config.voice = 'snow'
  const after = mergeFromPanel(source, { ext: { voice: settings } }, schemas)
  const [b, a] = after.ext.voice.instances
  assert.equal(a.config.volcano.apiKey, 'key-a')
  assert.equal(b.config.volcano.apiKey, '')
  assert.equal(a.config.voice, 'snow')
  assert.equal(b.config.voice, 'b')
  assert.equal(a.config.http.headers, 'secret-a')
  assert.equal(b.config.breeze.password, 'password-b')
  assert.equal(a.config.internal, 'server-only')
  assert.equal(after.voice.fishApiKey, 'main-key')
  assert.equal(after.voice.voice, 'primary')
})

test('分组复制从主语音与附加语音各取自己的音色，跳过密钥和带认证的 HTTP 地址', t => {
  profile(t)
  const voice = { engine: 'edge', voice: 'snow', fishApiKey: 'must-not-copy',
    http: { headers: 'must-not-copy', urlTemplate: 'https://host/?token=private' } }
  const sub = { engine: 'minimax', minimax: { apiKey: 'not-for-clone', voiceId: 'ming' } }
  writeSettings({ voice, modules: { voice: { enabled: true } }, ext: { voice: {
    instances: [{ id: 'second', enabled: true, detached: true, config: sub }],
  } } }, {})
  let tree = canvasTree()
  tree = canvasTree({ type: 'add', label: '游戏', parentId: tree.rootId }, tree.revision)
  const id = tree.groups.find(row => row.label === '游戏').id
  for (const key of ['', 'second'])
    tree = canvasTree({ type: 'move', id: uuidOf('voice', key), groupId: id }, tree.revision)
  const result = cloneCanvasGroup({ id, revision: tree.revision }, new Map([['voice', { reusable: true, fields: [] }]]))
  const copies = result.raw.ext.voice.instances.slice(1)
  assert.deepEqual(copies.map(row => row.config), [
    { engine: 'edge', voice: 'snow' }, { engine: 'minimax', minimax: { voiceId: 'ming' } },
  ])
  assert.ok(copies.every(row => row.detached && !row.enabled))
})

test('纯配置 ZIP 在暂存和还原时均验证分组、开关及过滤器，失败保留当前配置和待恢复数据', async t => {
  profile(t)
  const original = { modules: { weather: { enabled: true } }, ext: { weather: { city: '成都' } } }
  writeSettings(original, {})
  const uuid = uuidOf('weather')
  const good = await createBackup({ version: '2.0.0-canvas.1' })
  await stageRestore(good.file)
  const file = join(dataDir('.restore'), 'config.json')
  const snapshot = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(snapshot.$canvas.instances[0].id, uuid)
  const bad = { modules: { filter: { enabled: true } }, ext: { filter: { rule: { broken: true } } } }
  writeSettings(bad, original)
  const invalid = await createBackup({ version: '2.0.0-canvas.1', configOnly: true })
  await assert.rejects(stageRestore(invalid.file), /过滤条件无效/)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), snapshot)
  const current = { ext: { current: { keep: true } } }
  writeSettings(current, bad)
  const live = uuidOf('current')
  for (const [modify, reason] of [
    [s => { s.$canvas.instances[0].groupId = randomUUID() }, /分组/],
    [s => { s.$canvas.instances[0].enabled = false }, /开关/],
    [s => { delete s.ext.weather; delete s.modules.weather }, /缺少插件实例配置/],
    [s => { s.ext.extra = {} }, /缺少实例映射/],
    [s => { delete s.$canvas; delete s.$pluginInstances }, /映射无效/],
  ]) {
    const broken = structuredClone(snapshot)
    modify(broken)
    writeFileSync(file, JSON.stringify(broken))
    assert.throws(() => applyPendingRestore(43), reason)
    assert.equal(uuidOf('current'), live)
    assert.equal(readSettings().ext.current.keep, true)
    assert.equal(existsSync(dataDir('.restore-pending.json')), true)
  }
  writeFileSync(file, JSON.stringify(snapshot))
  assert.ok(applyPendingRestore(43) > 0)
  assert.equal(readSettings().ext.weather.city, '成都')
  assert.equal(uuidOf('weather'), uuid)
  assert.equal(applyPendingRestore(44), 0)
  assert.equal(readSettings().ext.weather.city, '成都')
})

test('正式还原前按本机插件声明检查是否可以多开，不能覆盖当前实例数据', async t => {
  profile(t)
  const cfg = { ext: { example: { instances: [{ id: 'second' }] } } }
  writeSettings(cfg, {})
  const path = pluginDataDir('example')
  put(path, 'backup')
  const zip = await createBackup()
  await stageRestore(zip.file)
  put(path, 'live')
  assert.throws(() => applyPendingRestore(45, () => false), /不支持多份配置/)
  assert.equal(state(path), 'live')
  assert.ok(applyPendingRestore(45, () => true) > 0)
  readSettings()
  assert.equal(state(path), 'backup')
})

test('带作者目录的市场包只记录插件 ID，本地代码导入留档，不覆盖扫描目录或沿用上次恢复队列', async t => {
  const root = profile(t)
  writeSettings({ ext: { 'guest/paint': {} } }, {})
  const local = join(dataDir('modules'), 'guest/mine')
  const market = join(dataDir('modules'), '@guest/paint')
  mkdirSync(market, { recursive: true })
  writeFileSync(join(market, '.aurabot-source.json'), JSON.stringify({ id: 'guest/paint', version: '1.0.0' }))
  writeFileSync(join(market, 'index.mjs'), 'throw Error("market")')
  mkdirSync(local, { recursive: true })
  writeFileSync(join(local, 'index.mjs'), 'throw Error("archive")')
  const zip = await createBackup({ version: '2.0.0-canvas.1' })
  const staged = await stageRestore(zip.file)
  assert.deepEqual(staged.market, ['guest/paint'])
  setPendingModules(['old/plugin'])
  writeFileSync(join(local, 'index.mjs'), 'export default {}')
  assert.ok(applyPendingRestore(46) > 0)
  assert.equal(readFileSync(join(local, 'index.mjs'), 'utf8'), 'export default {}')
  const stored = join(root, '.backup/zips/imported-46/modules')
  assert.equal(readFileSync(join(stored, 'guest/mine/index.mjs'), 'utf8'), 'throw Error("archive")')
  assert.equal(existsSync(join(stored, '@guest/paint')), false)
  assert.deepEqual(pendingModules(), ['guest/paint'])
})

test('SQLite 在线导出包含 WAL 已提交行，排除未提交行，恢复时隔离旧日志并拒绝损坏的快照', async t => {
  profile(t)
  writeSettings({ ext: { sqlite: {} } }, {})
  const path = dataDir('database.sqlite')
  const db = new DatabaseSync(path)
  let zip
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE chat (message TEXT); INSERT INTO chat VALUES('committed'); BEGIN; INSERT INTO chat VALUES('pending')")
    assert.ok(existsSync(path + '-wal'))
    zip = await createBackup({ version: '2.0.0-canvas.1' })
    db.exec("ROLLBACK; INSERT INTO chat VALUES('later')")
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
  } finally { db.close() }
  await stageRestore(zip.file)
  const file = join(dataDir('.restore'), 'database.sqlite')
  const original = readFileSync(file)
  assert.equal(existsSync(file + '-wal'), false)
  writeFileSync(file, 'damaged')
  assert.throws(() => applyPendingRestore(47), /database|SQLite/i)
  assert.equal(existsSync(dataDir('.restore-pending.json')), true)
  writeFileSync(file, original)
  writeFileSync(path + '-wal', 'stale')
  assert.ok(applyPendingRestore(47) > 0)
  assert.equal(existsSync(path + '-wal'), false)
  assert.equal(readFileSync(join(dataDir('backups'), 'pre-restore-47/database.sqlite-wal'), 'utf8'), 'stale')
  const restored = new DatabaseSync(path, { readOnly: true })
  try {
    assert.deepEqual(restored.prepare('SELECT message FROM chat').all().map(row => row.message), ['committed'])
  } finally { restored.close() }
})
