import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { request } from 'node:http'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { loadConfig } from '../../src/core/config/index.ts'

test('空档案只装入框架预设，按分组添加、删除本地配置，沙盒可停用人格和模型，聊天随适配器启用', async (t) => {
  const dir = tempV2Dir(join(tmpdir(), 'canvas-clean-'))
  const plugins = join(dir, '..', 'plugins')
  const repo = join(plugins, 'example', 'demo')
  const folder = join(repo, 'data/modules/probe')
  mkdirSync(join(repo, '.git'), { recursive: true })
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, 'package.json'),
    JSON.stringify({
      name: 'probe',
      type: 'module',
      main: 'index.mjs',
      aurabot: { api: 3 },
    }),
  )
  writeFileSync(
    join(folder, 'index.mjs'),
    "import { Schema } from 'aurabot'\nexport const reusable = true\nexport const config = Schema.object({ token: Schema.string().required() })\nexport function apply(ctx, config){if(config.token !== 'fixture') throw Error('未读取到当前副本配置')}",
  )
  const env = {
    AURABOT_DATA_DIR: dir,
    AURABOT_WORKSPACE: join(dir, '..', 'ws'),
    AURABOT_DEV: '1',
    AURABOT_DEV_PLUGINS: plugins,
  }
  for (const [k, v] of Object.entries(env)) {
    const old = process.env[k]
    process.env[k] = v
    t.after(() => {
      if (old == null) delete process.env[k]
      else process.env[k] = old
    })
  }
  const seen = []
  const fake = createFakeDsh({
    brain: async ({ persona }) => {
      seen.push(persona)
      return '<message>好的</message>'
    },
  })
  t.after(() => fake.dispose())
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const filter = app.modules.services.get('filter')
  assert.equal(typeof filter, 'function')
  assert.equal(filter({ platform: 'qq', botId: 'sample', channelId: 'unknown', type: 'group', userId: 'guest' }), false)
  const call = async (route, body) =>
    (await fake.call(route, body, { 'content-type': 'application/json' })).json()
  const tree = () => call('/modules/tree')
  const list = async () => (await call('/modules')).list
  const debug = () => JSON.stringify(fake.logs.slice(-12))
  const wait = async (fn) => {
    for (let n = 0; n < 120; n++) {
      if (await fn()) return
      await delay(100)
    }
    assert.fail(debug())
  }
  const initial = await tree()
  const root = initial.rootId
  const ids = initial.instances.map((row) => row.moduleId)
  for (const id of ['hook', 'http', 'browser', 'ffmpeg', 'voice', 'asr', 'subscriptions', 'adapter-sandbox', 'outbound-filter'])
    assert.ok(ids.includes(id), id + JSON.stringify(ids))
  for (const id of ['llm', 'persona', 'chat', 'gallery',
    'module-wish', 'python', 'server-satori', 'example/probe'])
    assert.ok(!ids.includes(id), id)
  for (const id of ['imagegen', 'video', 'song', 'meme-wiki'])
    assert.equal(initial.instances.find(row => row.moduleId === id)?.enabled, false, id)
  for (const id of ['gif-to-grid', 'autotelic', 'stickers', 'memory', 'mood', 'purpose', 'owner-commands'])
    assert.equal(initial.instances.find(row => row.moduleId === id)?.enabled, true, id)
  assert.equal(loadConfig().ext.http.mode, 'direct')
  assert.equal(loadConfig().ext.http.githubProxy, true)
  const defaults = await list()
  const db = defaults.find(row => row.id === 'database')
  assert.ok(db?.running, db?.error || debug())
  assert.ok(db.services.includes('database'), JSON.stringify(db.services))
  assert.ok(db.tools.length > 0)
  assert.ok(defaults.find(row => row.id === 'database-sqlite').services.includes('database-backend'))
  const contents = Buffer.from([80, 75, 3, 4, 255, 0, 0, 234])
  const upload = await fake.call('/gallery/upload?name=sample.zip&category=docs', contents, { 'content-type': 'application/octet-stream' })
  assert.equal(upload.status, 200, String(upload.raw()))
  const archive = upload.json()
  assert.ok(archive.ok, archive.message)
  const library = await call('/gallery/library?category=docs')
  assert.equal(library.items[0]?.id, archive.id)
  assert.equal((await call('/gallery/library?images=1&category=docs')).matched, 0)
  const downloaded = await fake.call('/gallery/download?id=' + archive.id)
  assert.deepEqual(downloaded.raw(), contents)
  const workingCopy = await call('/gallery/checkout?id=' + archive.id, {})
  assert.ok(workingCopy.ok, workingCopy.message)
  assert.match(workingCopy.path, /sample\.zip$/)
  for (const id of ['llm', 'persona']) {
    const capability = defaults.find(row => row.id === id)
    assert.equal(capability?.configured, false, id)
    assert.ok(capability?.running, id + ': ' + capability?.error + debug())
  }
  assert.ok(fake.variables.get('aurabot_persona')(), '新档案不添加分组人格也有全局默认人格')
  assert.equal(app.modules.nearestChat('purpose'), 'chat', '后台任务也能定位未写入树的默认聊天')
  assert.equal(app.modules.nearestChat('chat-tools'), 'chat')
  assert.ok(!defaults.some(row => ['module-wish', 'python'].includes(row.id)))
  const freshSave = await call('/save', { files: { dirs: [dir] }, chat: { maxInputWaitSec: 60 } })
  assert.ok(freshSave.ok, freshSave.message)
  assert.equal(loadConfig().chat.maxInputWaitSec, 60)
  assert.deepEqual(loadConfig().files.dirs, [dir])
  assert.ok(!(await tree()).instances.some(row => row.moduleId === 'chat'))
  const probe = (await list()).find((row) => row.localDevelopment)
  assert.ok(probe, debug())
  assert.equal(probe.configured, false)
  assert.equal(probe.running, null)
  assert.equal(probe.settings[0].key, 'token')
  const change = async (change) => {
    const result = await call('/modules/tree/edit', { revision: (await tree()).revision, change })
    assert.equal(result.ok, true, result.message)
  }
  await change({ type: 'add', label: '测试', parentId: root })
  const groupId = (await tree()).groups.find((g) => g.label === '测试').id
  await wait(async () => (await call('/sandbox/status')).connected)
  const inspected = await call('/companion/say', { text: 'inspect' })
  assert.ok(inspected.ok, inspected.message)
  await wait(async () => (await call('/companion/history')).messages.some(row =>
    row.direction === 'out' && row.content.includes('平台名')))
  assert.deepEqual(seen, [], '空档案指令不请求模型')
  await change({ type: 'instance', moduleId: 'persona', groupId })
  await change({ type: 'instance', moduleId: 'llm', groupId })
  const persona = (await tree()).instances.find(row => row.moduleId === 'persona')
  const model = (await tree()).instances.find(row => row.moduleId === 'llm')
  assert.ok(persona)
  assert.ok(model)
  const verifyRoot = async () => {
    const policy = app.modules.chatInstances()[0].policy({})
    assert.ok(policy.modelInstance, debug())
    assert.ok(policy.personaInstance, debug())
    assert.ok(app.modules.services.get('llm'))
    assert.ok(app.modules.services.get('persona'))
    assert.ok(!(await list()).some(row => row.id.startsWith('aurabot-default-')))
  }
  await verifyRoot()
  const active = await call('/save', { modules: { persona: { enabled: true }, llm: { enabled: true } } })
  assert.ok(active.ok, active.message)
  await verifyRoot()
  await change({ type: 'update', id: groupId, enabled: false })
  await verifyRoot()
  await change({ type: 'update', id: groupId, enabled: true })
  for (const id of ['persona', 'llm']) {
    await change({ type: 'instance', moduleId: id, groupId: root })
    const copy = (await tree()).instances.find(row => row.moduleId === id && row.instance)
    const cfg = (await call('/panel/config')).config
    const mod = (await list()).find(row => row.id === id)
    const { pluginChange } = await import('../../client/core/ui/plugin-draft.ts')
    const enabled = await call('/save', pluginChange(mod, true, cfg, cfg, copy.instance).patch)
    assert.ok(enabled.ok, enabled.message)
    await verifyRoot()
    const removed = await call('/modules/instance/remove', {
      id, uuid: copy.id, instance: copy.instance, revision: (await tree()).revision,
    })
    assert.ok(removed.ok, removed.message)
    await verifyRoot()
  }
  await change({ type: 'move', id: persona.id, groupId: root })
  await change({ type: 'move', id: model.id, groupId: root })
  await verifyRoot()
  assert.equal(app.modules.chatInstances()[0].policy({}).modelInstance, 'llm')
  assert.equal((await call('/save', { modules: { persona: { enabled: true } } })).ok, true)
  assert.ok((await list()).find(row => row.id === 'persona').services.includes('persona'))
  await change({ type: 'instance', moduleId: probe.id, groupId })
  await change({ type: 'instance', moduleId: probe.id, groupId })
  const { pluginChange } = await import('../../client/core/ui/plugin-draft.ts')
  const panel = async () => (await call('/panel/config')).config
  const fresh = await panel()
  const [copy] = fresh.ext[probe.id].instances
  const toggleCopy = async enabled => {
    const base = await panel()
    const mod = (await list()).find(item => item.id === probe.id)
    return call('/save', pluginChange(mod, enabled, base, base, copy.id).patch)
  }
  assert.equal((await toggleCopy(true)).code, 'missing_required_config')
  const configured = await call('/save', {
    ext: { [probe.id]: { instances: [{ ...copy, config: { token: 'fixture' } }] } },
  })
  assert.ok(configured.ok, configured.message)
  for (const enabled of [true, false, true]) {
    const saved = await toggleCopy(enabled)
    assert.ok(saved.ok, saved.message)
    const mod = (await list()).find(item => item.id === probe.id)
    const instance = mod.instances.find(item => item.id === copy.id)
    assert.equal(Boolean(instance?.running), enabled, instance?.error || debug())
    assert.equal(mod.running, null)
  }
  const configurePrimary = (token) => call('/save', { ext: { [probe.id]: { token } } })
  const enablePrimary = () => call('/save', {
    modules: { [probe.id]: { enabled: true, baseEnabled: true } },
  })
  await configurePrimary('bad')
  await enablePrimary()
  const failed = (await list()).find(item => item.id === probe.id)
  assert.equal(failed.baseEnabled, false)
  assert.equal(failed.startupFailed, true)
  assert.match(failed.error, /未读取到当前副本配置/)
  assert.ok(failed.instances.find(item => item.id === copy.id)?.running)
  await configurePrimary('fixture')
  assert.equal((await list()).find(item => item.id === probe.id).running, null)
  await enablePrimary()
  const recovered = (await list()).find(item => item.id === probe.id)
  assert.ok(recovered.running)
  assert.equal(recovered.error, '')
  const remove = async (id, remaining = 0) => {
    const current = await tree()
    const item = current.instances.find(
      (row) => row.moduleId === id && (!remaining || !row.instance),
    )
    assert.ok(item, id)
    if (id === probe.id) assert.equal(item.groupId, groupId)
    const removed = await call('/modules/instance/remove', {
      id,
      uuid: item.id,
      instance: item.instance,
      revision: current.revision,
    })
    assert.equal(removed.ok, true, removed.message)
    const after = (await tree()).instances.filter((row) => row.moduleId === id)
    assert.equal(after.length, remaining)
    assert.ok(!after.some((row) => row.id === item.id))
  }
  const marketSettings = async () => {
    const current = await tree()
    const result = await call('/modules/tree/edit', {
      revision: current.revision,
      change: { type: 'instance', moduleId: probe.id, groupId: root, reuse: true },
    })
    assert.ok(result.ok, result.message)
    const rows = result.instances.filter(row => row.moduleId === probe.id)
    return { rows, target: rows.find(row => row.id === result.created) }
  }
  const existing = await marketSettings()
  assert.equal(existing.rows.length, 2)
  assert.equal(existing.target.instance, '')
  assert.equal(existing.target.groupId, groupId)
  await remove(probe.id, 1)
  const onlyCopy = await marketSettings()
  assert.equal(onlyCopy.rows.length, 1)
  assert.equal(onlyCopy.target.instance, copy.id)
  assert.equal(loadConfig().ext[probe.id].instances.length, 1)
  await remove(probe.id)
  const added = await marketSettings()
  assert.equal(added.target.groupId, root)
  assert.equal(added.rows.length, 1)
  const repeated = await marketSettings()
  assert.equal(repeated.rows.length, 1)
  assert.equal(repeated.target.id, added.target.id)
  await call('/modules/instance/remove', {
    id: probe.id, uuid: added.target.id, instance: added.target.instance, revision: (await tree()).revision,
  })
  await remove('voice')
  const set = async (modules) => {
    const change = await call('/save', { modules, chat: { maxInputWaitSec: 1 } })
    assert.equal(change.ok, true, change.message)
  }
  const invalid = await call('/modules/tree/edit', {
    change: { type: 'instance', moduleId: 'chat', groupId: root, reuse: true }, revision: (await tree()).revision,
  })
  assert.equal(invalid.ok, false)
  assert.match(invalid.message, /对话与回复/)
  await assert.rejects(app.modules.addGroupInstance('chat', root, (await tree()).revision), /不可添加/)
  assert.equal((await call('/save', { modules: { chat: { enabled: false } } })).code, 'retired_settings')
  assert.equal((await call('/save', { ext: { chat: { instances: [] } } })).code, 'retired_settings')
  assert.equal((await list()).some(row => row.id === 'chat'), false)
  assert.equal((await tree()).instances.some(row => row.moduleId === 'chat'), false)
  assert.equal(app.modules.chatInstances().length, 1)
  assert.equal(loadConfig().chat.maxInputWaitSec, 60)
  const reversible = ['stickers', 'gallery', 'mood', 'memory', 'purpose', 'autotelic']
  const mood = app.modules.use('mood')
  assert.match(mood.contextLine('private:1#qq/one'), /<mood delta=/)
  for (const enabled of [false, true]) {
    await set(Object.fromEntries(reversible.map((id) => [id, { enabled }])))
    assert.equal(loadConfig().mood.enabled, enabled)
    assert.equal(Boolean(app.modules.use('mood')), enabled)
    assert.equal(Boolean((await call('/state')).mood), enabled)
    if (!enabled) assert.equal(mood.contextLine('private:1#qq/one'), '')
    const entries = await list()
    for (const id of reversible) {
      const entry = entries.find((item) => item.id === id)
      assert.equal(entry?.enabled, enabled, id)
      assert.equal(!!entry?.running, enabled, id + ' ' + entry?.error)
    }
  }
  await set({ persona: { enabled: false }, llm: { enabled: true } })
  assert.equal(fake.variables.get('aurabot_persona')(), '')
  // 插件热重载会替换全局 fetch 的调度器。沙盒验收使用单次本机连接，发送失败不能自动重发。
  const sandbox = async (action, body) => {
    let state
    await wait(async () => (state = await call('/sandbox/status')).connected)
    return new Promise((resolve, reject) => {
      const req = request(state.url + '/_sandbox/' + action, {
        agent: false, method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' },
      }, res => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { data += chunk })
        res.on('error', reject)
        res.on('end', () => {
          try {
            assert.equal(res.statusCode, 200, data)
            resolve(JSON.parse(data))
          } catch (error) { reject(error) }
        })
      })
      req.on('error', reject)
      req.end(body && JSON.stringify(body))
    })
  }
  const send = async text => {
    const sent = await sandbox('send', { kind: 'private', userId: '10001', userName: 'A', text })
    assert.equal(sent.ok, true)
  }
  await send('没有人格')
  const messages = async () => JSON.stringify((await sandbox('state')).messages)
  await wait(async () => seen.length && (await messages()).includes('好的'))
  assert.equal(seen[0], '')
  await set({ persona: { enabled: true }, llm: { enabled: true } })
  assert.equal(app.modules.chatInstances().length, 1)
  assert.ok(fake.variables.get('aurabot_persona')())
  await set({ llm: { enabled: false } })
  assert.ok((await call('/models')).list.length)
  await send('没有模型')
  await wait(() => JSON.stringify(fake.logs).includes('没有可响应的模型'))
  assert.equal(seen.length, 1)
  await set({ llm: { enabled: true } })
  await send('再次开启模型')
  await wait(() => seen.length === 2)
  assert.ok(seen[1])
  assert.ok(
    !(await tree()).instances.some((row) => row.moduleId === 'voice' || row.moduleId === probe.id),
  )
})
