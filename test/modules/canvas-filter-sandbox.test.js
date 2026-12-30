import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { canvasTree } from '../../src/core/config/state/files.ts'

test('沙盒实发消息，根过滤器移入子组后仅限制组内插件，冻结后不再监听', async t => {
  const root = tempV2Dir(join(tmpdir(), 'canvas-filter-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const turns = []
  const fake = createFakeDsh({ brain: async ({ text }) => {
    turns.push(text)
    return '<message>已收到本次测试</message>'
  } })
  t.after(async () => {
    await fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const trace = join(root, 'events')
  writeFileSync(trace, '')
  for (const name of ['probe-local', 'probe-root']) {
    const folder = join(root, 'modules', name)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'package.json'), JSON.stringify({
      name, type: 'module', main: 'index.mjs', aurabot: { api: 3 },
    }))
    writeFileSync(join(folder, 'index.mjs'), [
      "import { appendFileSync } from 'node:fs'",
      'export function apply(ctx) {',
      '  const trace = ' + JSON.stringify(trace),
      "  ctx.on('message', session => appendFileSync(trace, '" + name + "/' + session.userId + '\\n'))",
      '}',
    ].join('\n'))
  }
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, modules: { 'probe-local': { enabled: true }, 'probe-root': { enabled: true },
      filter: { enabled: true }, chat: { enabled: true } },
    ext: { filter: { rule: { field: 'userId', op: 'eq', value: '10001' } } },
    owners: [{ platform: 'sandbox', userId: '10001' }],
    inboundAccess: { groups: [{ platform: 'sandbox', id: 'room' }, { platform: 'sandbox', id: 'second' }] },
    chat: { maxInputWaitSec: 1 },
    group: { proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  let state
  for (let i = 0; i < 130; i++) {
    state = await (await fake.call('/sandbox/status')).json()
    if (state.connected) break
    await delay(75)
  }
  const debug = () => fake.logs.slice(-10).join('\n')
  assert.ok(state.connected, debug())
  assert.ok(app.modules.status().find(m => m.id === 'filter')?.running, debug())
  const view = async () => (await fetch(state.url + '/_sandbox/state', {
    headers: { Connection: 'close' },
  })).json()
  const mention = '@' + (await view()).self.name + ' '
  async function send(userId, expected, text = '测试分组 ' + Date.now(), channelId = 'room') {
    writeFileSync(trace, '')
    const res = await fetch(state.url + '/_sandbox/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ kind: 'group', channelId, userId,
        userName: userId, text }),
    })
    await res.arrayBuffer()
    assert.ok(res.ok, debug())
    const events = () => readFileSync(trace, 'utf8').split('\n').filter(Boolean).sort()
    for (let i = 0; i < 50 && events().length < expected.length; i++) await delay(30)
    await delay(100)
    assert.deepEqual(events(), expected.map(id => 'probe-' + id + '/' + userId), debug())
  }
  await send('10001', ['local', 'root'])
  await send('10002', [])
  const catalog = async () => (await fake.call('/modules/tree')).json()
  const post = async (change, revision, dirty = []) =>
    (await fake.call('/modules/tree/edit', { change, revision, dirty }, { 'content-type': 'application/json' })).json()
  const change = async change => {
    const result = await post(change, (await catalog()).revision)
    assert.ok(result.ok, result.message)
    return result
  }
  const start = await catalog()
  assert.equal((await (await fake.call('/modules/tree/edit', {})).json()).ok, false)
  for (const change of [
    { type: 'instance', moduleId: 'hook', groupId: start.rootId },
    { type: 'instance', moduleId: 'probe-local', groupId: start.rootId, reusable: true },
    { type: 'instance', moduleId: 'missing', groupId: start.rootId },
    { type: 'disable', id: start.rootId },
    { type: 'remove', id: start.rootId },
    { type: 'add', parentId: start.rootId, label: '  ' },
    { type: 'update', id: start.rootId, enabled: 'false' },
  ]) assert.equal((await post(change, start.revision)).ok, false)
  assert.deepEqual(await catalog(), start)
  const tree = await change({ type: 'add', label: '局部', parentId: canvasTree().rootId })
  const groupId = tree.groups.find(row => row.label === '局部').id
  assert.match((await post({ type: 'remove', id: groupId }, start.revision)).message, /刷新/)
  const hook = tree.instances.find(row => row.moduleId === 'hook')
  assert.match((await post({ type: 'move', id: hook.id, groupId }, tree.revision)).message, /Hook/)
  for (const name of ['probe-local', 'filter']) {
    const id = tree.instances.find(row => row.moduleId === name).id
    await change({ type: 'move', id, groupId })
  }
  await send('10002', ['root'])
  await send('10001', ['local', 'root'])
  const pending = tree.instances.find(row => row.moduleId === 'filter').id
  const freeze = { type: 'update', id: groupId, enabled: false }
  assert.match((await post(freeze, (await catalog()).revision, [pending])).message, /未保存/)
  await send('10001', ['local', 'root'])
  await change(freeze)
  await send('10001', ['root'])
  await change({ type: 'update', id: groupId, enabled: true })
  await send('10002', ['root'])
  await send('10001', ['local', 'root'])
  const chat = tree.instances.find(row => row.moduleId === 'chat')
  await change({ type: 'move', id: chat.id, groupId })
  await send('10002', ['root'], mention + '拒绝样本')
  await send('10001', ['local', 'root'], mention + '允许样本')
  const reply = async () => (await view()).messages.some(m =>
    m.direction === 'out' && m.content.includes('已收到本次测试'))
  for (let i = 0; i < 140 && !await reply(); i++) await delay(100)
  assert.ok(await reply(), debug())
  assert.match(turns.join(' '), /允许样本/)
  assert.doesNotMatch(turns.join(' '), /拒绝样本/)

  const cfg = app.getConfig()
  const adapterId = tree.instances.find(row => row.moduleId === 'adapter-sandbox').id
  const account = app.bots.list().find(b => b.platform === 'sandbox')
  const options = async (source, draft = {}) => {
    const result = await (await fake.call('/modules/schema-options', { source, draft },
      { 'content-type': 'application/json' })).json()
    assert.ok(result.ok, result.message)
    return result.options
  }
  await send('10001', ['local', 'root'], '建立第二个频道', 'second')
  const bot = (await options('aurabot.bot')).find(row => row.value.adapterId === adapterId)?.value
  assert.deepEqual(bot, { adapterId, platform: account.platform, selfId: account.selfId })
  const channels = await options('aurabot.channel', { bot })
  const value = channels.find(row => row.value.channelId === 'second' && row.value.type === 'group')?.value
  assert.ok(value, JSON.stringify(channels))
  app.setConfig({ ...cfg, ext: { ...cfg.ext, filter: { rule: { field: 'channel', op: 'eq', value } } } })
  await send('10001', ['root'], '切换后原频道')
  const replies = async () => (await view()).messages.filter(m =>
    m.direction === 'out' && m.content.includes('已收到本次测试')).length
  const count = await replies()
  await send('10002', ['local', 'root'], mention + '切换后新频道', 'second')
  for (let i = 0; i < 140 && await replies() === count; i++) await delay(100)
  assert.ok(await replies() > count, JSON.stringify({ value, turns }) + debug())

  const instanceAction = async (action, row, revision) =>
    (await fake.call('/modules/instance/' + action, {
      id: row.moduleId, instance: row.instance, uuid: row.id, revision,
    }, { 'content-type': 'application/json' })).json()
  const original = await catalog()
  const filter = original.instances.find(row => row.moduleId === 'filter')
  const duplicate = await instanceAction('copy', filter, original.revision)
  assert.ok(duplicate.ok, duplicate.message)
  const after = await catalog()
  const secondary = after.instances.find(row => row.id === duplicate.instance)
  assert.equal(secondary.groupId, filter.groupId)
  assert.equal(secondary.enabled, false)
  assert.equal(app.getConfig().ext.filter.instances.find(row => row.id === secondary.id).config.rule.value.pending, true)
  assert.equal(app.getConfig().ext.filter.rule.value.pending, undefined)
  assert.equal((await instanceAction('remove', filter, original.revision)).ok, false)
  assert.equal((await instanceAction('remove', secondary, original.revision)).ok, false)
  const deleted = await instanceAction('remove', secondary, after.revision)
  assert.ok(deleted.ok, deleted.message)
  assert.ok(!(await catalog()).instances.some(row => row.id === secondary.id))
  await send('10002', ['root'], '原规则保留')
  await send('10002', ['local', 'root'], '副本已删除', 'second')

  const before = await catalog()
  const preview = await change({ type: 'copy', id: groupId, preview: true })
  assert.deepEqual(await catalog(), before)
  assert.equal(preview.copy.instances, 1, '旧聊天分组仍参与过滤，但不能生成新的独立聊天插件')
  assert.deepEqual(preview.copy.skipped.map(row => row.moduleId).sort(), ['chat', 'probe-local'])
  const copy = await change({ type: 'copy', id: groupId })
  const cloned = copy.groups.find(row => row.id === copy.copy.groupId)
  assert.equal(cloned.enabled, false)
  const rows = copy.instances.filter(row => row.groupId === cloned.id)
  assert.deepEqual(rows.map(row => row.moduleId), ['filter'])
  assert.ok(rows.every(row => row.enabled === false))
  assert.doesNotMatch(JSON.stringify(copy), /apiKey|wsToken|settings|userDir|packageDir/)
  await send('10002', ['local', 'root'], '复制不启用副本', 'second')
  const added = await change({ type: 'add', label: '临时', parentId: groupId })
  const id = added.groups.find(row => row.label === '临时').id
  const renamed = await change({ type: 'update', id, label: '改名' })
  assert.equal(renamed.groups.find(row => row.id === id).label, '改名')
  const removed = await change({ type: 'remove', id })
  assert.ok(!removed.groups.some(row => row.id === id))

  const { pluginChange } = await import('../../client/core/ui/plugin-draft.ts')
  const result = await change({ type: 'instance', groupId: start.rootId, moduleId: 'filter' })
  assert.equal(result.instances.find(row => row.id === result.created).enabled, false)
  const save = async patch => {
    const saved = await (await fake.call('/save', patch, { 'content-type': 'application/json' })).json()
    assert.ok(saved.ok, saved.message)
  }
  const panel = async () => (await (await fake.call('/panel/config')).json()).config
  const items = (await panel()).ext.filter.instances
  const rule = { field: 'userId', op: 'eq', value: '10001' }
  const fresh = items.find(row => row.id === result.created)
  assert.ok(fresh.detached)
  fresh.config = { rule }
  await save({ ext: { filter: { instances: items } } })
  async function toggle(instance, enabled) {
    const base = await panel()
    const mod = app.modules.status().find(row => row.id === 'filter')
    await save(pluginChange(mod, enabled, base, base, instance).patch)
  }
  const reject = async (patch, reason) => {
    const saved = await (await fake.call('/save', patch, { 'content-type': 'application/json' })).json()
    assert.equal(saved.ok, false)
    assert.match(saved.message, reason)
  }
  await reject({ _assistantRevision: 0, modules: { filter: { enabled: false } } }, /WebUI/)
  await reject({ ext: { filter: { rule: { field: 'channel', op: 'eq', value: { ...value, pending: true } } } } }, /过滤条件无效/)
  assert.deepEqual((await panel()).ext.filter.rule.value, value)
  await toggle(result.created, true)
  await send('10002', [], '根过滤器拦截', 'second')
  await send('10001', ['root'], '仅局部拦截')
  await toggle('', false)
  await send('10001', ['local', 'root'], '主实例已停')
  await send('10002', [], '副本仍在运行', 'second')
  await toggle(result.created, false)
  await send('10002', ['local', 'root'], '两个实例均停用')
  await toggle('', true)
  await send('10002', ['root'], '只重开主实例')

})
