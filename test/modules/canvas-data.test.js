import { registerMigrationTests } from './canvas-data-migration.cases.js'
import { registerDependenciesTests } from './canvas-data-dependencies.cases.js'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { createModules } from '../../src/core/module/index.ts'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { dataDir, pluginDataDir } from '../../src/core/store/index.ts'
import { canvasTree, readSettings, writeSettings, cloneCanvasGroup } from '../../src/core/config/state/files.ts'
import { createBackup, stageRestore, applyPendingRestore, pendingModules, setPendingModules } from '../../packages/app/backup/backup.ts'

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

registerMigrationTests({ profile, put, uuidOf, state })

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

registerDependenciesTests({ movingHost, uuidOf, put, state, profile })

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
