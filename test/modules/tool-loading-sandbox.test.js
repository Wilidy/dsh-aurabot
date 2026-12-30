import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

const loader = 'aura-tool-load_tools'
test('沙盒收发消息，批量加载后同一轮即可调用，后续会话按权限和重载重建', async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-lazy-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const external = process.env.AURABOT_TEST_COMMUNITY === '1'
  const all = external && process.env.AURABOT_TEST_ALL === '1'
  const modules = {}
  function install(id, dir) {
    const dest = join(root, 'modules', id.includes('/') ? '@' + id : id)
    mkdirSync(dest, { recursive: true })
    for (const file of ['package.json', 'lib', 'dist'])
      if (existsSync(join(dir, file))) cpSync(join(dir, file), join(dest, file), { recursive: true })
    modules[id] = { enabled: true }
  }
  if (external) {
    install('auto-reply', resolve('../dsh-aurabot-qq-plugins-template/examples/auto-reply'))
    const community = resolve('../dsh-aurabot-qq-market-dev-plugins/data')
    const plugins = all ? readdirSync(join(community, 'modules')) :
      ['roco-merchant', 'steam-friend-status', 'bilibili-dynamic']
    for (const id of plugins) install('shangxueink/' + id, join(community, 'modules', id))
    if (all) {
      modules['database-sqlite'] = { enabled: false }
      for (const file of readdirSync(join(community, 'scripts')).filter(f => f.endsWith('.js'))) {
        cpSync(join(community, 'scripts', file), join(root, 'modules', file))
        modules[file.slice(0, -3)] = { enabled: true }
      }
    }
  }
  let pluginRoot = join(root, 'modules')
  function plugin(id, version) {
    const dir = join(pluginRoot, id)
    modules[id] = { enabled: true }
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: id, type: 'module', main: 'index.mjs', aurabot: { api: 3 },
    }))
    writeFileSync(join(dir, 'index.mjs'), [
      "export const name = '" + id + "'",
      "export function apply(ctx) {",
      "  ctx.toolSummary(({tools}) => '可用 ' + tools.join('、'))",
      "  ctx.tool(({session}) => session?.authority >= 4 ? [{",
      "    name: '" + id + "_query', description:'查询示例',",
      "    properties:{item:{type:'string',description:'选择查询项'}}, required:['item'],",
      "    execute: ({item}) => ({ ok:true, message: item + '" + version + "' })",
      "  }] : [])",
      "}",
    ].join('\n'))
  }
  plugin('alpha', 'v1')
  plugin('bravo', 'v1')
  const traces = []
  let messageId, groupTurn = false, cancelling = false, auditing = false
  const fake = createFakeDsh({
    brain: async ({ callTool, toolNames, offeredTools }) => {
      const agent = [...fake.agents.values()].find(a => a.tools.has(loader) &&
        toolNames.length === a.tools.size && toolNames.every(name => a.tools.has(name)))
      const trace = { names: await offeredTools(), menu: agent.tools.get(loader)?.description }
      traces.push(trace)
      if (traces.length === 1) {
        const plugins = ['alpha', 'bravo', ...(external ? ['auto-reply'] : [])]
        trace.invalid = await callTool(loader, { plugins: ['alpha', 'unavailable'] })
        trace.direct = await callTool('aura-tool-alpha_query', { item: '直调' })
        trace.partial = (await offeredTools()).includes('aura-tool-alpha_query')
        trace.receipt = await callTool(loader, { plugins })
        trace.schema =
          (await offeredTools()).includes('aura-tool-alpha_query') &&
          agent.tools.get('aura-tool-alpha_query')?.parameters
        trace.answer = await callTool('aura-tool-alpha_query', { item: '货品' })
        if (external) trace.example = await callTool('aura-tool-auto_reply_check', { text: '测试' })
        fake.emit('llm/stream', { sessionId: agent.session.id, messages: [], tools: [...agent.tools.values()] }, async function* () {})
      } else if (external && auditing) {
        trace.catalog = await callTool(loader, { plugins: ['subscriptions'] })
        trace.lookup = await callTool('aura-tool-subscriptions', { actions: 'records', messageId })
        trace.cleanup = await callTool('aura-tool-subscriptions', { actions: 'deduplicate', messageId })
        trace.check = await callTool('aura-tool-subscriptions', { actions: 'records', messageId, mode: 'duplicates' })
      } else if (external && cancelling) {
        trace.lookup = await callTool('aura-tool-subscriptions', { actions: 'records', messageId, mode: 'recent' })
        trace.removed = await callTool('aura-tool-subscriptions', { actions: 'cancel', messageId })
      } else if (external && groupTurn && trace.menu?.includes('shangxueink/bilibili-dynamic：')) {
        const plugins = ['roco-merchant', 'steam-friend-status', 'bilibili-dynamic'].map(id => 'shangxueink/' + id)
        trace.direct = await callTool('aura-tool-steam_friends', { actions: 'subscription', action: 'list', messageId })
        trace.afterDirect = await offeredTools()
        trace.receipt = await callTool(loader, { plugins })
        trace.result = await callTool('aura-tool-roco_merchant', { actions: 'subscribe', messageId })
        trace.lists = []
        for (const name of ['roco_merchant', 'steam_friends', 'bili_dynamic']) {
          const args = name === 'steam_friends' ? { actions: 'subscription', action: 'list', messageId } : { actions: 'list', messageId }
          trace.lists.push(await callTool('aura-tool-' + name, args))
        }
      } else if (external && groupTurn && trace.menu?.includes('shangxueink/roco-merchant：')) {
        trace.direct = await callTool('aura-tool-steam_friends', { actions: 'subscription', action: 'list', messageId })
        trace.receipt = await callTool(loader, { plugins: ['shangxueink/roco-merchant'] })
        trace.guestTools = [...agent.tools.keys()].filter(name => /merchant|steam_friends|bili_dynamic/.test(name))
      }
      return '<message>已收到第' + traces.length + '次请求</message>'
    },
  })
  t.after(() => {
    fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    toolLoading: { alpha: 'always', bravo: 'off' },
    ext: external ? {
      'shangxueink/steam-friend-status': { SteamApiKey: 'sandbox-fixture' },
      'shangxueink/balance': { deepseekKey: 'sandbox-fixture' },
    } : {},
    enabled: true, modules, owners: [{ platform: 'sandbox', userId: '10001' }],
    inboundAccess: { groups: [{ platform: 'sandbox', id: 'sandbox-1' }] },
    chat: { maxInputWaitSec: 1 }, voice: { enabled: false },
    group: { proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
  }))
  const host = external ? await import('../../lib/packages/app/index.js') : await import('../../packages/app/index.ts')
  const app = host.apply(fake.ctx)
  await app.ready
  assert.ok(!Object.hasOwn(app.getConfig(), 'toolLoading'))

  pluginRoot = app.modules.dir()
  assert.ok(pluginRoot.startsWith(root) && existsSync(join(pluginRoot, 'alpha', 'index.mjs')))
  if (all) {
    const status = app.modules.status()
    for (const id of Object.keys(modules)) {
      if (!modules[id].enabled) continue
      const row = status.find(m => m.id === id)
      t.diagnostic([id, row?.running, row?.tools?.length, row?.error].join(' '))
    }
    const failures = Object.keys(modules).filter(id => modules[id].enabled &&
      status.find(m => m.id === id)?.running !== 'user')
    assert.deepEqual(failures, [])
  }
  const wait = async (read) => {
    for (let i = 0; i < 240; i++) {
      const value = await read()
      if (value) return value
      await delay(100)
    }
    assert.fail('沙盒收发超时 ' + JSON.stringify(fake.logs.slice(-4)))
  }
  const endpoint = await wait(async () => {
    const state = (await fake.call('/sandbox/status')).json()
    return state.connected && state.url
  })
  const state = async () => (await fetch(endpoint + '/_sandbox/state')).json()
  async function send(text, groupUser, quoteId) {
    const n = traces.length + 1
    if (groupUser && !quoteId) text = '@' + (await state()).self.name + ' ' + text
    const r = await fetch(endpoint + '/_sandbox/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: groupUser ? 'group' : 'private', channelId: groupUser ? 'sandbox-1' : undefined,
        userId: groupUser || '10001', userName: '测试', text, quoteId }),
    })
    assert.ok(r.ok)
    messageId = (await r.json()).id
    await wait(async () => (await state()).messages.some(m =>
      m.direction === 'out' && m.content.includes('第' + n + '次')))
    return traces[n - 1]
  }
  if (all) {
    const board = (await fake.call('/subscriptions/board')).json()
    assert.ok(board.ok, JSON.stringify(board))
    const plugin = 'shangxueink/steam-friend-status'
    const feature = 'shop'
    const status = app.modules.status()
    for (const [id, expected] of [
      [plugin, []],
      ['shangxueink/bilibili-dynamic', []],
      ['shangxueink/roco-merchant', ['shop']],
    ]) {
      assert.equal(status.find(m => m.id === id)?.usesSubscriptions, true, id)
      const registered = board.sources.filter(s => s.plugin === id)
      assert.equal(registered.length, 1, id)
      assert.deepEqual(registered[0].features.map(f => f.id).sort(), expected.sort(), id)
    }
    const { findMissingRequiredFields } = await import('../../client/tabs/system/required-fields.ts')
    const steam = status.find(m => m.id === plugin)
    const missing = findMissingRequiredFields(steam.settings, steam.defaults)
    assert.deepEqual(missing.map(field => field.key), ['SteamApiKey'])
    assert.deepEqual(findMissingRequiredFields(steam.settings, steam.defaults, { SteamApiKeySet: true }), [])
    const target = board.targets.find(t => t.id === 'sandbox-1')
    assert.ok(target, JSON.stringify(board.targets))
    const router = app.modules.services.require('subscriptions')
    const stop = router.register('test-router', {
      name: '沙盒', features: [{ id: feature, name: '沙盒消息' }], origins: () => [target],
    })
    const notice = { feature, source: target, key: 'sandbox-test', content: '沙盒路由回执' }
    const deliver = () => router.publish('test-router', notice)
    assert.equal((await deliver()).receipts.length, 1)
    assert.equal((await deliver()).receipts.length, 0)
    await wait(async () => (await state()).messages.some(m => m.direction === 'out' && m.content.includes(notice.content)))
    stop()
  }
  const first = await send('批量查询')
  assert.ok(first.names.includes(loader))
  assert.ok(!first.names.includes('aura-tool-alpha_query'))
  assert.match(first.menu, /alpha：可用 alpha_query/)
  assert.equal(first.invalid.ok, false)
  assert.equal(first.direct.message, '直调v1')
  assert.equal(first.partial, false)
  assert.equal(first.receipt.loaded, external ? 3 : 2)
  assert.deepEqual(first.schema.required, ['item'])
  assert.equal(first.answer.message, '货品v1')
  if (external) assert.equal(first.example.hit, false)
  const sample = (await fake.call('/usage')).json().latestContext
  assert.equal(sample.loaded, external ? 3 : 2)
  assert.ok(sample.summaryTokens > 0)
  assert.ok((await send('继续查询')).names.includes('aura-tool-alpha_query'))
  const startTime = () => app.modules.status().find(m => m.id === 'bravo').startedAt
  const original = startTime()
  plugin('bravo', 'new-source-version')
  await app.modules.sync()
  assert.ok(startTime() > original, JSON.stringify(fake.logs.filter(x => JSON.stringify(x).includes('bravo')).slice(-3)).slice(0, 400))
  const synced = await send('自动检测文件变化')
  assert.ok(synced.names.includes('aura-tool-alpha_query'))
  assert.ok(!synced.names.includes('aura-tool-bravo_query'))
  assert.match(synced.menu, /bravo：/)
  plugin('alpha', 'version-two')
  const status = await app.modules.reload('alpha')
  assert.equal(status.running, 'user', status.error)
  const reloaded = await send('重新检查')
  assert.ok(!reloaded.names.includes('aura-tool-alpha_query'), reloaded.menu)
  assert.match(reloaded.menu, /alpha：/)
  const saved = (await fake.call('/save', { toolLoading: { alpha: 'off', bravo: 'always' } })).json()
  assert.ok(saved.ok, saved.message)
  assert.ok(!Object.hasOwn(app.getConfig(), 'toolLoading'))
  const changed = await send('检查旧版配置不会覆盖自动加载')
  assert.ok(!changed.names.includes('aura-tool-bravo_query'))
  assert.ok(!changed.names.includes('aura-tool-alpha_query'))
  assert.match(changed.menu, /alpha：/)
  assert.match(changed.menu, /bravo：/)
  if (external) {
    groupTurn = true
    const admin = await send('在本群开启洛克王国商店播报', '10001')
    assert.ok(admin.result?.ok, JSON.stringify(admin.result))
    const panel = (await fake.call('/subscriptions/board')).json()
    const shop = panel.sources.find(s => s.plugin === 'shangxueink/roco-merchant').features[0]
    assert.deepEqual(shop.targets, [panel.targets.find(t => t.id === 'sandbox-1').key])
    const guest = await send('查商人', '10002')
    assert.match(admin.menu, /shangxueink\/roco-merchant：.*订阅/)
    assert.match(admin.menu, /steam-friend-status：/)
    assert.ok(admin.direct?.ok, JSON.stringify(admin.direct))
    assert.ok(!admin.names.includes('aura-tool-steam_friends'))
    assert.ok(!admin.afterDirect.includes('aura-tool-steam_friends'))
    assert.equal(guest.direct, null)
    assert.match(admin.menu, /bilibili-dynamic：/)
    assert.equal(admin.receipt.loaded, 3)
    for (const list of admin.lists) assert.ok(list?.ok, JSON.stringify(list))
    assert.match(guest.menu, /roco-merchant：查询洛克王国远行商人当前商品/)
    assert.doesNotMatch(guest.menu, /steam-friend-status：|bilibili-dynamic：|alpha：/)
    assert.equal(guest.receipt.loaded, 1)
    assert.deepEqual(guest.guestTools, ['aura-tool-roco_merchant'])
    const router = app.modules.services.require('subscriptions')
    const target = panel.targets.find(t => t.key === shop.targets[0])
    let bindings = ['A', 'B', 'C']
    const stopAudit = router.register('sample-audit', {
      name: '沙盒玩家',
      features: [{ id: 'steam:C', name: 'C' }],
      origins: () => bindings.map(binding => ({ ...target, binding })),
      async deduplicate(request) {
        assert.ok(request.valid())
        assert.deepEqual(request.bindings, bindings)
        bindings = ['C']
        return { ok: true, removed: 2 }
      },
    })
    auditing = true
    const audit = await send('帮我梳理一下本群订阅，移除重复', '10001')
    assert.equal(audit.lookup?.duplicateGroups, 1, JSON.stringify(audit))
    assert.ok(audit.lookup.rows.some(r => r.feature === shop.id))
    assert.equal(audit.cleanup?.removed, 2, JSON.stringify(audit.cleanup))
    assert.equal(audit.check.total, 0)
    auditing = false
    stopAudit()
    const receipt = await router.publish('shangxueink/roco-merchant', {
      source: panel.targets.find(t => t.key === shop.targets[0]), feature: shop.id,
      key: 'stop-by-quote', content: '远行商人本轮商品已刷新',
    })
    const quoteId = receipt.receipts[0]?.ids[0]
    assert.ok(quoteId, JSON.stringify(receipt))
    cancelling = true
    const reply = await send('以后别播这个了', '10001', quoteId)
    assert.equal(reply.lookup?.quoted?.feature, shop.id, JSON.stringify(reply.lookup))
    assert.equal(reply.removed?.ok, true, JSON.stringify(reply.removed))
    const after = (await fake.call('/subscriptions/board')).json()
    assert.deepEqual(after.sources.find(s => s.plugin === 'shangxueink/roco-merchant').features[0].targets, [])
    if (all) {
      const plugin = 'shangxueink/steam-friend-status'
      app.modules.stop(plugin)
      const read = async() => (await fake.call('/subscriptions/board')).json()
      await wait(async() => !(await read()).sources.some(s => s.plugin === plugin))
      await app.modules.reload(plugin)
      const source = await wait(async() => (await read()).sources.find(s => s.plugin === plugin))
      assert.deepEqual(source.features, [])
      app.modules.stop('subscriptions')
      await wait(() => !app.modules.services.get('subscriptions'))
      assert.equal(app.modules.services.get('subscriptions'), null)
    }
    t.diagnostic('社区插件在沙盒群中按管理员和普通成员分离。' + JSON.stringify(sample))
  }
})
