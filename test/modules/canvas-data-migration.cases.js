import test from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { createModules } from '../../src/core/module/index.ts'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { dataDir, pluginDataDir, preparePluginPurge } from '../../src/core/store/index.ts'
import { canvasTree, readSettings, writeSettings } from '../../src/core/config/state/files.ts'
import { createBackup, stageRestore, applyPendingRestore } from '../../packages/app/backup/backup.ts'
import { readEntries } from '../../packages/app/backup/zip-read.ts'

export function registerMigrationTests({ profile, put, uuidOf, state }) {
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
}
