import test from 'node:test'
import assert from 'node:assert/strict'
import { toolGroups as browser } from '../../packages/modules/browser/index.ts'
import { createBrowserTools } from '../../packages/modules/browser/tools.ts'
import { toolGroups as subscriptions } from '../../packages/modules/subscriptions/index.ts'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'
import { deferredChatTools, loaderName } from '../../src/core/module/kernel/chat-tools.ts'
import { namedModuleDef } from '../../src/core/module/loader.ts'

function setup(toolGroups, builder, keys = ['example']) {
  const where = {
    sessionId: 'test', session: { authority: 5 }, level: 'full',
    target: { type: 'group', id: '1', platform: 'sandbox', botId: 'sandbox' },
    chat: { kind: 'group', chatId: 'group:1' },
  }
  const records = keys.map(key => ({
    key, moduleId: key.split('@')[0], source: 'user',
    def: namedModuleDef({ toolGroups, apply() {} }), tools: [builder],
  }))
  const registry = createContributions(new Map(records.map(rec => [rec.key, rec])), () => ({}), assert.fail, assert.fail)
  for (const rec of records) registry.validateTools(rec)
  const turn = Symbol()
  const view = allowTool => registry.chatTools(where, false, { turn, allowTool })
  return { registry, where, view }
}

test('浏览器只提供一个折叠工具，关闭搜索后旧工具也不能搜索', async () => {
  const config = { browser: { enableSearchTools: true } }
  let launches = 0
  const browserTools = createBrowserTools({ root: { config } }, { launch() { launches++; throw Error('无需启动') } })
  const { view, registry } = setup(browser, () => browserTools.buildForSession('test'), ['browser'])
  assert.deepEqual(view().map(t => t.name), [loaderName])
  const tools = deferredChatTools(view())
  assert.equal(tools.length, 1)
  const [tool] = tools
  assert.equal(tool.name, 'aura-tool-browser_actions')
  const preview = registry.modelToolCatalog([{ platform: 'sandbox', id: 'sandbox', status: 'online' }])
  assert.deepEqual(preview.resident.map(item => item.name), [loaderName])
  assert.equal(preview.groups.length, 1)
  assert.ok(preview.groups[0].names.includes('browser_open'))
  assert.ok(view()[0].description.includes('browser：' + preview.groups[0].description))
  assert.doesNotMatch(JSON.stringify(preview), /"properties"|"parameters"|"input"|"output"/)
  assert.deepEqual(view().map(t => t.name), [loaderName], '查看目录不得为该会话展开工具')
  assert.equal(registry.toolOwner(tool.name), 'browser')
  assert.deepEqual([...registry.registeredNames()], [tool.name])
  assert.ok(registry.toolCatalog()[0].aliases.includes('aura-tool-browser_open'))
  assert.equal(tool.parameters.properties.actions.enum.length, 11)
  assert.match(tool.slow({ actions: 'open' }), /网页/)
  assert.equal(tool.slow({ actions: 'close' }), undefined)
  assert.equal(tool.parameters.properties.visible, undefined)
  assert.equal(tool.parameters.properties.ref.type, 'integer')
  assert.equal(tool.parameters.properties.query.type, 'string')
  assert.match((await tool.execute({ actions: 'open' })).message, /url/)
  assert.match((await tool.execute({ actions: 'close', query: '不允许' })).message, /query/)
  assert.equal((await tool.execute({ actions: 'close' })).ok, true)
  config.browser.enableSearchTools = false
  const [restricted] = deferredChatTools(view())
  assert.equal(restricted.parameters.properties.actions.enum.length, 8)
  assert.equal(restricted.parameters.properties.query, undefined)
  assert.equal((await tool.execute({ actions: 'search_bing', query: 'test' })).ok, false)
  assert.equal(launches, 0)
})

test('订阅子工具旧名称可用来展开，操作分派保留输入校验与自定义渲染', async () => {
  const calls = []
  const { view, registry, where } = setup(subscriptions, () =>
    ['records', 'deduplicate', 'cancel'].map(op => ({
      name: 'subscription_' + op,
      description: op,
      properties: { messageId: { type: 'string' } },
      required: ['messageId'],
      execute(input, exec) { calls.push({ op, input, exec }); return { ok: true } },
      render: ({ messageId }) => [{ type: 'text', text: op + messageId }],
    })))
  const loader = view()[0]
  assert.equal((await loader.execute({ tools: ['subscription_records', 'subscription_cancel'] })).loaded, 1)
  const [group] = view()
  assert.equal(group.name, 'aura-tool-subscriptions')
  assert.deepEqual(group.parameters.required, ['actions', 'messageId'])
  assert.deepEqual(group.parameters.properties.actions.enum, ['records', 'deduplicate', 'cancel'])
  const args = { actions: 'records', messageId: '1' }
  assert.equal((await group.execute({ ...args, messageId: 1 })).ok, false)
  const result = await group.execute(args, 'execution')
  assert.deepEqual(calls, [{ op: 'records', input: { messageId: '1' }, exec: 'execution' }])
  assert.deepEqual(group.output.render(args, result), [{ type: 'text', text: 'records1' }])
  assert.equal(registry.buildTools({ ...where, viaCommand: true })[0].name, 'aura-tool-subscription_records')
})

test('折叠分组按子工具权限构建，执行时再次检查本轮可用操作', async () => {
  let enabled = true
  let calls = 0
  const { view, where, registry } = setup({
    sample: { summary: '示例', actions: { read: 'sample_read', admin: 'qq_group_admin' } },
  }, () => ['sample_read', 'qq_group_admin'].map(name => ({
    name, description: name,
    execute() { calls++; return { ok: true } },
  })))
  const [simulation] = registry.buildTools(where)
  const full = view(name => enabled || name !== 'aura-tool-qq_group_admin')
  const [tool] = deferredChatTools(full)
  assert.equal((await tool.execute({ actions: 'admin' })).ok, true)
  enabled = false
  assert.equal((await tool.execute({ actions: 'admin' })).ok, false)
  where.session.authority = 1
  assert.equal((await simulation.execute({ actions: 'admin' })).ok, false)
  const guest = view()
  const [restricted] = deferredChatTools(guest)
  assert.deepEqual(restricted.parameters.properties.actions.enum, ['read'])
  assert.doesNotMatch(restricted.description, /admin/)
  assert.equal((await guest[0].execute({ tools: ['qq_group_admin'] })).ok, false)
  assert.equal((await restricted.execute({ actions: 'admin' })).ok, false)
  assert.equal(calls, 1)
})

test('同一插件多个实例的操作分组分别发布，互不覆盖', () => {
  const { view, registry } = setup(subscriptions, () => [{
    name: 'subscription_records', description: '查询', execute: assert.fail,
  }], ['plugin@one', 'plugin@two'])
  const names = deferredChatTools(view()).map(t => t.name)
  assert.equal(new Set(names).size, 2)
  assert.ok(names.every(n => n.startsWith('aura-tool-subscriptions__i')))
  assert.deepEqual(registry.toolCatalog().map(t => t.name), names)
})
