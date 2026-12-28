import { acquireInstance } from '../../src/core/runtime/instance.ts'
import { loadConfig } from '../../src/core/config/state/persist.ts'
import { initialSwitches, restorePolicy } from '../../src/core/module/kernel/sources.ts'
import { userDir } from '../../src/core/module/loader.ts'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { panelMetadata } from '../../src/core/module/kernel/panel-metadata.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tempV2Dir } from '../helpers/v2-data.js'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { backupSettings, canvasTree, readSettings, writeSettings } from '../../src/core/config/state/files.ts'
import { indexTree, bindInstances, emptyTree, checkReuse } from '../../src/core/config/canvas/tree.ts'
import { editTree } from '../../src/core/config/canvas/edit.ts'
import { loadDefinition, pluginFlags } from '../../src/core/module/kernel/definition.ts'

function profile(t) {
  const before = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'aurabot-canvas-'))
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (before === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = before
  })
  prepareStorage()
  return join(root, 'config')
}

test('旧档案仅补齐一次新预设，保留手动停用、启用和删除的选择', t => {
  profile(t)
  const defaults = initialSwitches(['autotelic', 'gif-to-grid', 'meme-wiki', 'video', 'song', 'browser'].map(id => ({ id })))
  writeSettings({
    canvasInitialized: true,
    modules: { autotelic: { enabled: false }, video: { enabled: true }, song: { removed: true, enabled: false } },
  }, {})
  const { modules } = loadConfig(undefined, defaults)
  assert.equal(modules.autotelic.enabled, false)
  assert.equal(modules.video.enabled, true)
  assert.equal(modules.song.removed, true)
  assert.equal(modules['gif-to-grid'].enabled, true)
  assert.equal(modules['meme-wiki'].enabled, false)
  assert.equal(modules.browser, undefined)
  const previous = readSettings()
  const next = structuredClone(previous)
  delete next.modules['meme-wiki']
  writeSettings(next, previous)
  assert.equal(loadConfig(undefined, defaults).modules['meme-wiki'], undefined)
})

test('已完成前一轮预设的档案补齐心情等插件，保留设置、停用、删除，后续不重复添加', t => {
  profile(t)
  const defaults = initialSwitches(['mood', 'memory', 'stickers', 'purpose', 'owner-commands', 'video'].map(id => ({ id })))
  writeSettings({
    canvasInitialized: true, canvasPluginPresetsV2: true,
    mood: { base: 72 }, modules: { memory: { enabled: false }, stickers: { removed: true } },
  }, {})
  const cfg = loadConfig(undefined, defaults)
  assert.equal(cfg.modules.mood.enabled, true)
  assert.equal(cfg.mood.base, 72)
  assert.equal(cfg.modules.memory.enabled, false)
  assert.equal(cfg.modules.stickers.removed, true)
  assert.equal(cfg.modules.purpose.enabled, true)
  assert.equal(cfg.modules.video, undefined)
  const previous = readSettings()
  const next = structuredClone(previous)
  delete next.modules.mood
  writeSettings(next, previous)
  assert.equal(loadConfig(undefined, defaults).modules.mood, undefined)
})

for (const previous of [false, true]) {
  test((previous ? '旧版内部表情包' : '首次安装') + '默认创建并开启唯一的账号表情库入口', t => {
    profile(t)
    if (previous) writeSettings({
      canvasInitialized: true, canvasPluginPresetsV2: true, stickers: { maxLibrary: 97 },
    }, {})
    const defaults = initialSwitches([{ id: 'stickers' }, { id: 'memory' }])
    for (let boot = 0; boot < 2; boot++) {
      const cfg = loadConfig(undefined, defaults)
      assert.equal(cfg.modules.stickers.enabled, true)
      assert.equal(cfg.stickers.enabled, true)
      if (previous) assert.equal(cfg.stickers.maxLibrary, 97)
      const entries = canvasTree().instances.filter(row => row.moduleId === 'stickers')
      assert.equal(cfg.modules.memory.enabled, true)
      assert.equal(cfg.memory.enabled, true)
      assert.deepEqual(canvasTree().instances.filter(row => row.moduleId === 'memory').map(row => row.enabled), [true])
      assert.equal(entries.length, 1)
      assert.equal(entries[0].enabled, true)
    }
  })
}

test('旧档案内单独关闭的心情开关迁移为插件停用', t => {
  profile(t)
  const defaults = initialSwitches([{ id: 'mood' }])
  writeSettings({ canvasInitialized: true, mood: { enabled: false, base: 36 } }, {})
  const cfg = loadConfig(undefined, defaults)
  assert.equal(cfg.modules.mood.enabled, false)
  assert.equal(cfg.mood.base, 36)
})

test('入口与包清单的两项声明独立，错误的类型、不同的声明都不能放宽多开限制', async t => {
  const dir = profile(t)
  const file = join(dir, 'index.js')
  writeFileSync(file, 'export function apply() {}')
  const write = flags => writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: '@dev/weather', type: 'module', aurabot: { api: 3, ...flags },
  }))
  const load = fields => loadDefinition({
    load: async () => ({ mod: { apply() {}, ...fields }, stamp: '1' }),
  }, { dir, file, id: 'dev/weather' })
  assert.deepEqual(pluginFlags({}), { reusable: false, scoped: false })
  write({ scoped: true })
  const { def } = await load({ reusable: true })
  assert.equal(def.scoped, true)
  assert.equal(def.reusable, true)
  await assert.rejects(load({ scoped: false }), /声明不一致/)
  await assert.rejects(load({ reusable: 'false' }), /布尔值/)
  write({ reusable: false })
  await assert.rejects(load({ reusable: true }), /声明不一致/)
  write({ scoped: 'false' })
  await assert.rejects(load({}), /布尔值/)
})

test('本地、市场和别名按规范包名占位，同名不同作者独立；停用和收纳不释放占位', t => {
  profile(t)
  const ids = ['shangxueink/example', 'aureth-labs/example']
  const original = { modules: { [ids[0]]: { enabled: false, hidden: true } } }
  writeSettings(original, {})
  const before = canvasTree()
  const add = { modules: { ...original.modules, [ids[1]]: { enabled: false } } }
  assert.throws(() => writeSettings(add, original, original, () => false), /不支持多份配置/)
  assert.deepEqual(canvasTree(), before)
  assert.deepEqual({ ...readSettings().modules }, original.modules)
  checkReuse([{ id: 'first/weather' }, { id: 'second/weather' }], () => false)
  assert.throws(() => checkReuse([
    { id: 'first/weather', source: 'market' }, { id: '@first/weather', source: 'local' },
  ], () => false), /不支持多份/)
  assert.throws(() => checkReuse(ids.map(id => ({ id })), id => id === ids[1]), /不支持多份/)
  writeSettings(add, original, original, () => true)
  const after = canvasTree()
  assert.equal(after.packages.length, 1)
  assert.deepEqual(after.packages, before.packages)
  assert.equal(after.instances.length, 2)
})

test('三层嵌套、冻结和移出保持实例身份，不修改插件配置，旧修订不可覆盖', t => {
  const dir = profile(t)
  const id = randomUUID()
  const config = { ext: { 'first/weather': {
    instances: [{ id, enabled: true, config: { city: '成都' } }],
  } } }
  writeSettings(config, {})
  let tree = canvasTree()
  const file = join(dir, 'instances', id, 'config.json')
  const timestamp = statSync(file, { bigint: true }).mtimeNs
  const original = tree.instances.find(row => row.id === id)
  function change(command) { tree = canvasTree(command, tree.revision) }
  function add(parentId, label) {
    change({ type: 'add', parentId, label })
    return tree.groups.find(g => g.label === label).id
  }
  const a = add(tree.rootId, 'A')
  const b = add(a, 'B')
  const c = add(b, 'C')
  change({ type: 'move', id, groupId: c })
  const revision = tree.revision
  change({ type: 'update', id: b, enabled: false })
  assert.equal(indexTree(tree).active.has(id), false)
  assert.equal(indexTree(tree).groups.get(c).enabled, true)
  assert.throws(() => canvasTree({ type: 'remove', id: b }, revision), /刷新/)
  assert.throws(() => change({ type: 'remove', id: c }), /先移出/)
  assert.throws(() => change({ type: 'move', id: a, groupId: c }), /循环/)
  assert.throws(() => change({ type: 'move', id, groupId: a, before: c }), /插入位置/)
  assert.deepEqual(canvasTree(), tree)
  change({ type: 'move', id: c, groupId: a, before: b })
  change({ type: 'update', id: c, label: '已移动' })
  const index = indexTree(canvasTree())
  assert.deepEqual(index.children.get(a).map(item => item.id), [c, b])
  assert.equal(index.active.has(id), true)
  assert.deepEqual(index.nodes.get(id), { ...original, order: 0, groupId: c })
  assert.equal(statSync(file, { bigint: true }).mtimeNs, timestamp)
  assert.deepEqual(readSettings().ext['first/weather'].instances, config.ext['first/weather'].instances)
  assert.equal(existsSync(join(dir, 'instances', id, 'instance.json')), true)
  assert.equal(existsSync(join(dir, 'packages', original.packageId + '.json')), true)
  assert.equal(existsSync(join(dir, 'groups', c + '.json')), true)
})

test('拒绝孤立节点、重复 UUID、重复规范包、篡改的根和跨分组 Hook', () => {
  const id = randomUUID()
  const tree = bindInstances(emptyTree(), [{ id: 'hook', uuid: id }])
  const a = editTree(tree, { type: 'add', label: '同名', parentId: tree.rootId })
  const b = editTree(a, { type: 'add', label: '同名', parentId: tree.rootId })
  const [, first, second] = b.groups
  first.order = second.order
  assert.deepEqual(indexTree(b).children.get(b.rootId).map(n => n.id),
    [id, ...[first.id, second.id].sort()])
  assert.throws(() => editTree(b, { type: 'move', id, groupId: first.id }), /Hook/)
  assert.throws(() => editTree(b, { type: 'update', id: tree.rootId, enabled: false }), /根分组/)
  assert.throws(() => bindInstances(tree, [
    { id: 'adapter-sandbox', uuid: randomUUID() }, { id: 'adapter-sandbox', uuid: randomUUID() },
  ]), /只能创建一份/)
  const invalid = (mutate, expected) => {
    const draft = structuredClone(b)
    mutate(draft)
    assert.throws(() => indexTree(draft), expected)
  }
  invalid(t => { t.groups[2].parentId = randomUUID() }, /所属分组/)
  invalid(t => { t.groups[1].id = id }, /重复/)
  invalid(t => { t.groups[0].parentId = first.id }, /根分组/)
  invalid(t => t.packages.push({ ...t.packages[0], id: randomUUID() }), /包名/)
  invalid(t => { t.instances[0].packageId = randomUUID() }, /包映射/)
})

test('相同内容的备份也必须恢复其 UUID、嵌套位置与配置，错误的引用不能落盘', t => {
  const dir = profile(t)
  const cfg = { ext: { 'first/weather': { city: '成都' } } }
  writeSettings(cfg, {})
  const before = canvasTree()
  const instance = before.instances[0]
  const first = canvasTree({ type: 'add', parentId: before.rootId, label: '业务' }, before.revision)
  const group = first.groups.find(g => g.label === '业务')
  canvasTree({ type: 'move', id: instance.id, groupId: group.id }, first.revision)
  const backup = backupSettings()
  writeSettings({}, cfg)
  writeSettings(cfg, {})
  const replacement = canvasTree()
  assert.notEqual(replacement.instances[0].id, instance.id)
  const path = join(dir, 'import.json')
  const broken = structuredClone(backup)
  broken.$canvas.instances[0].groupId = randomUUID()
  writeFileSync(path, JSON.stringify(broken))
  assert.throws(() => readSettings(), /所属分组/)
  assert.deepEqual(canvasTree(), replacement)
  assert.equal(existsSync(join(dir, '.pending.json')), false)
  writeFileSync(path, JSON.stringify(backup))
  assert.deepEqual(readSettings().ext['first/weather'], { city: '成都' })
  const restored = backupSettings()
  assert.deepEqual(restored.$pluginInstances, backup.$pluginInstances)
  assert.deepEqual(restored.$canvas.instances, backup.$canvas.instances)
  assert.deepEqual(restored.$canvas.packages, backup.$canvas.packages)
  assert.deepEqual(restored.$canvas.groups, backup.$canvas.groups)
  assert.equal(existsSync(path), false)
  assert.equal(existsSync(join(dir, 'instances', replacement.instances[0].id, 'instance.json')), false)
})

test('日志重放恢复一次中断的分组变更，删除必要映射时拒绝悄悄回到根', t => {
  const dir = profile(t)
  writeSettings({ ext: { chat: {} } }, {})
  const snapshot = backupSettings()
  const tree = editTree(snapshot.$canvas, {
    type: 'add', label: '重试', parentId: snapshot.$canvas.rootId,
  })
  tree.revision++
  const pending = join(dir, '.pending.json')
  writeFileSync(pending, JSON.stringify({
    format: 3, entries: snapshot.$pluginInstances, put: {}, legacy: [], retired: [], tree,
  }))
  const recovered = canvasTree()
  assert.equal(recovered.revision, tree.revision)
  assert.equal(recovered.groups.filter(g => g.label === '重试').length, 1)
  assert.equal(existsSync(pending), false)
  const record = join(dir, 'instances', tree.instances[0].id, 'instance.json')
  const row = JSON.parse(readFileSync(record))
  writeFileSync(record, JSON.stringify({ ...row, id: randomUUID() }))
  assert.throws(() => canvasTree(), /文件名/)
})

test('两个进程同时写入同一不可复用包的不同来源，仅一个可以落盘', async t => {
  profile(t)
  const base = { ownerName: 'fixture' }
  writeSettings(base, {})
  const module = new URL('../../src/core/config/state/files.ts', import.meta.url).href
  const run = id => promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
    import { writeSettings } from '${module}'
    const previous = { ownerName: 'fixture' }
    writeSettings({ ...previous, modules: { [process.argv[1]]: { enabled: false } } },
      previous, previous, () => false)
  `, id], { windowsHide: true })
  const jobs = await Promise.allSettled(['shangxueink/probe', 'aureth-labs/probe'].map(run))
  assert.equal(jobs.filter(job => job.status === 'fulfilled').length, 1)
  assert.match(jobs.find(job => job.status === 'rejected').reason.stderr, /不支持多份配置/)
  assert.equal(canvasTree().instances.length, 1)
  assert.equal(Object.keys(readSettings().modules).length, 1)
})

test('恢复时按最终树和可信声明检查多开，拒绝后旧配置不变', t => {
  const dir = profile(t)
  const duplicate = { ext: { example: { instances: [{ id: randomUUID(), enabled: false }] } } }
  writeSettings(duplicate, {})
  const backup = backupSettings()
  writeSettings({}, duplicate)
  const original = canvasTree()
  writeFileSync(join(dir, 'import.json'), JSON.stringify(backup))
  assert.throws(() => readSettings(() => false), /不支持多份/)
  assert.deepEqual(canvasTree(), original)
  readSettings(() => true)
  assert.equal(canvasTree().instances.length, 2)
})

test('未启动的插件使用静态声明，无需执行入口即可读取 scoped 和 reusable', t => {
  const dir = profile(t)
  const file = join(dir, 'index.js')
  const source = { dir, file, id: 'weather', manifest: { usage: '天气', settings: [{}] } }
  writeFileSync(file, "throw Error('不允许加载'); export const scoped = true, reusable = true")
  assert.equal(panelMetadata(source).scoped, true)
  assert.equal(panelMetadata(source).reusable, true)
  source.manifest.reusable = false
  assert.equal(panelMetadata(source).reusable, false)
  assert.equal(panelMetadata(source).configUnavailable, true)
})

test('备份恢复和启动使用同一份开发源码优先级，读取声明不执行任何 apply', t => {
  const dir = profile(t)
  const previous = { ...process.env }
  const root = join(dir, 'workspace')
  for (const key of ['AURABOT_DEV', 'AURABOT_DEV_PLUGINS', 'AURABOT_DEV_REPOSITORY']) {
    delete process.env[key]
    t.after(() => {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    })
  }
  const repo = join(root, 'team', 'dev')
  mkdirSync(join(repo, '.git'), { recursive: true })
  for (const [path, reusable] of [[join(userDir(), 'team/probe'), false], [join(repo, 'modules/probe'), true]]) {
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'package.json'), JSON.stringify({
      name: '@team/probe', type: 'module', aurabot: { api: 3 }, main: './index.js',
    }))
    writeFileSync(join(path, 'index.js'), 'throw Error("不要执行"); export const reusable = ' + reusable)
  }
  process.env.AURABOT_DEV_PLUGINS = root
  assert.equal(restorePolicy([])('team/probe'), false)
  process.env.AURABOT_DEV = '1'
  assert.equal(restorePolicy([])('team/probe'), true)
  assert.equal(restorePolicy([{ id: 'team/probe', reusable: false }])('team/probe'), false)
  assert.equal(restorePolicy([])('team/uninstalled'), undefined)
})

function maintain(args, input = '') {
  const result = spawnSync(process.execPath, ['scripts/maintenance.mjs', ...args], {
    input, encoding: 'utf8', timeout: 10_000,
  })
  if (result.error) throw result.error
  return { code: result.status, log: result.stdout + result.stderr }
}

test('离线检查不初始化空档案，安全模式不加载插件，停用只修改描述与树修订', t => {
  const dir = profile(t)
  const path = join(dir, 'root.json')
  assert.equal(maintain(['doctor']).code, 1)
  assert.ok(!existsSync(path))
  const source = join(userDir(), 'example')
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, 'index.js'), 'throw Error("PROHIBITED_LOAD")')
  writeSettings({ modules: { example: { enabled: true } }, ext: { example: { token: 'DO_NOT_LOG' } } }, {})
  const tree = canvasTree()
  const id = tree.instances[0].id
  const file = join(dir, 'instances', id, 'config.json')
  const before = statSync(file).mtimeMs
  assert.equal(JSON.parse(readFileSync(file)).state.enabled, undefined)
  const result = maintain(['doctor'])
  assert.equal(result.code, 0, result.log)
  assert.match(result.log, new RegExp(id))
  assert.doesNotMatch(result.log, /DO_NOT_LOG|PROHIBITED_LOAD/)
  const release = acquireInstance()
  try {
    assert.match(maintain(['disable', id]).log, /正在运行/)
    assert.equal(canvasTree().revision, tree.revision)
  } finally { release() }
  const safe = maintain(['safe'], 'disable ' + id + '\nexit\n')
  assert.equal(safe.code, 0, safe.log)
  assert.doesNotMatch(safe.log, /DO_NOT_LOG|PROHIBITED_LOAD/)
  assert.equal(canvasTree().revision, tree.revision + 1)
  assert.equal(readSettings().modules.example.enabled, false)
  assert.equal(statSync(file).mtimeMs, before)
  writeFileSync(file, '{ DO_NOT_LOG')
  const failure = maintain(['doctor'])
  assert.equal(failure.code, 1)
  assert.match(failure.log, /配置文件损坏/)
  assert.doesNotMatch(failure.log, /DO_NOT_LOG/)
})

test('从包目录接收旧配置，保存开关、子实例别名和 UUID，拒绝互相矛盾的备份', t => {
  const dir = profile(t)
  const id = randomUUID()
  const folder = join(dir, '@first', 'weather')
  mkdirSync(folder, { recursive: true })
  const old = join(folder, id + '.json')
  writeFileSync(old, JSON.stringify({ id: 'first/weather', state: { enabled: true }, sections: {} }))
  assert.equal(readSettings().modules['first/weather'].enabled, true)
  assert.equal(existsSync(old), false)
  const descriptor = join(dir, 'instances', id, 'instance.json')
  assert.equal(JSON.parse(readFileSync(descriptor)).enabled, true)
  const before = readSettings()
  const cfg = structuredClone(before)
  const instance = { id: 'a', name: '备用', enabled: false, label: '第二份' }
  cfg.ext['first/weather'] = { instances: [instance] }
  writeSettings(cfg, before)
  assert.deepEqual(readSettings().ext['first/weather'].instances, [instance])
  const backup = backupSettings()
  backup.$canvas.instances.find(row => row.id === id).enabled = false
  writeFileSync(join(dir, 'import.json'), JSON.stringify(backup))
  assert.throws(() => readSettings(), /开关或名称不一致/)
  assert.equal(JSON.parse(readFileSync(descriptor)).enabled, true)
})

test('离线表单可以读取插件内相对重导出的配置，全程不执行源码', t => {
  const dir = profile(t)
  const file = join(dir, 'index.ts')
  const source = { dir, file, id: 'example', manifest: { settings: [] } }
  writeFileSync(file, "throw Error('不允许加载'); export { config } from './settings.js'")
  writeFileSync(join(dir, 'settings.ts'), [
    "import { Schema } from 'aurabot'",
    "throw Error('不允许执行')",
    "export const config = Schema.object({ token: Schema.string().required().role('secret') })",
  ].join('\n'))
  const field = panelMetadata(source).settings[0]
  writeFileSync(file, "import { config as form } from './settings'; export const Config = form")
  assert.deepEqual(panelMetadata(source).settings[0], field)
  assert.equal(field.key, 'token')
  assert.equal(field.type, 'password')
  writeFileSync(file, "export { config } from '../settings.js'")
  assert.equal(panelMetadata(source).configUnavailable, true)
})
