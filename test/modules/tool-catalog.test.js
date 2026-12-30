import { test } from 'node:test'
import { toolGroups } from '../../packages/modules/browser/index.ts'
import assert from 'node:assert/strict'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'

test('工具目录按当前加载实例显示真实声明，支持按频道生成的工具', () => {
  const input = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  const output = { type: 'object', properties: { count: { type: 'integer' } } }
  const tool = {
    name: 'items',
    description: '查询条目',
    parameters: input,
    outputSchema: output,
    execute: assert.fail,
  }
  const builder = (where) => (where.target.id === 'allowed' ? [tool] : [])
  builder.declaredNames = ['items']
  const record = {
    key: 'example@one',
    moduleId: 'example',
    def: { name: '示例' },
    tools: [builder],
    source: 'user',
  }
  const live = new Map([[record.key, record]])
  const registry = createContributions(live, () => ({}), assert.fail, assert.fail)
  registry.validateTools(record)
  assert.deepEqual([...registry.registeredNames()], ['aura-tool-items'])
  assert.equal(registry.toolCatalog()[0].name, 'aura-tool-items')
  assert.equal(registry.toolOwner('aura-tool-items'), 'example')
  assert.equal(registry.toolOwner('items'), 'example')
  registry.buildTools({ target: { platform: 'local', id: 'allowed' } })
  const [info] = registry.toolCatalog()
  assert.equal(info.instance, record.key)
  assert.equal(info.description, tool.description)
  assert.deepEqual(info.input.properties, input.properties)
  assert.deepEqual(info.input.required, input.required)
  assert.deepEqual(info.output, output)
  live.delete(record.key)
  assert.equal(registry.toolOwner('items'), undefined)
  assert.equal(registry.registeredNames().size, 0)
  assert.deepEqual(registry.toolCatalog(), [])
})

test('面板首次打开即展示已上线平台提供的工具，无需预先接收消息', () => {
  const accounts = [
    { platform: 'custom', id: 'work', status: 'online' },
    { platform: 'custom', id: 'other', status: 'offline' },
  ]
  const builder = ({ target }) =>
    target.platform === 'custom'
      ? [
          {
            name: 'tool_' + target.botId,
            description: '按账号提供的工具',
            execute: assert.fail,
          },
        ]
      : []
  const record = {
    key: 'example',
    moduleId: 'example',
    def: { platforms: ['custom'] },
    tools: [builder],
  }
  const registry = createContributions(
    new Map([[record.key, record]]),
    () => ({}),
    assert.fail,
    assert.fail,
  )
  const names = registry.toolCatalog(accounts).map((tool) => tool.name)
  assert.deepEqual(names, ['aura-tool-tool_work'])
})

test('模型预览按账号汇总实际工具，声明、缓存和离线工具不会冒充常驻项', () => {
  const active = { platform: 'custom', id: 'bot', status: 'online' }
  const owner = { platform: 'custom', botId: 'bot', userId: 'alice' }
  const builder = ({ session, target }) => target.platform === owner.platform && session.userId === owner.userId
    ? [{ name: 'ping', always: true, description: '立即响应', execute: assert.fail },
       { name: 'sample', summary: '查询样例', execute: assert.fail }] : []
  builder.declaredNames = ['ping', 'sample', 'admin_only']
  const record = { key: 'example', moduleId: 'example', source: 'user', def: {}, tools: [builder] }
  const chat = { key: 'chat', moduleId: 'chat', source: 'builtin', def: {},
    tools: [where => where.chatUtilities || []] }
  const registry = createContributions(new Map([['example', record], ['chat', chat]]),
    () => ({ owners: [owner] }), assert.fail, assert.fail)
  registry.validateTools(record)
  const initial = registry.toolCatalog([active])
  assert.ok(initial.find(row => row.name === 'aura-tool-admin_only'))
  const online = registry.modelToolCatalog([active], () => ({
    utilities: [{ name: 'media', summary: '检索历史媒体' }],
    task: { name: 'aura-tool-task', description: '任务管理' },
  }))
  assert.deepEqual(online.resident.map(t => t.name), ['aura-tool-ping', 'aura-tool-load_tools', 'aura-tool-task'])
  assert.deepEqual(online.groups.map(t => t.description), ['sample（查询样例）', 'media（检索历史媒体）'])
  assert.equal(online.offline, false)
  const offline = registry.modelToolCatalog([{ ...active, status: 'offline' }])
  assert.deepEqual(offline, { resident: [], groups: [], offline: true })
  assert.deepEqual(registry.toolCatalog([active]), initial)
})

test('强制委派时，主会话预览不把后台能力列为可直接用的工具，完整目录仍可查', () => {
  const record = { key: 'demo', moduleId: 'demo', def: {}, tools: [
    { name: 'browser_status', summary: '检查网页', execute: assert.fail },
    { name: 'autotelic_run_python', always: true, execute: assert.fail },
    { name: 'remember', always: true, execute: assert.fail },
  ] }
  const cfg = { separateTasks: true }
  const registry = createContributions(new Map([['demo', record]]), () => cfg, assert.fail, assert.fail)
  const bots = [{ platform: 'sandbox', id: 'bot', status: 'online' }]
  for (const accounts of [[], bots]) {
    const preview = registry.modelToolCatalog(accounts)
    assert.deepEqual(preview.resident.map(item => item.name), ['aura-tool-remember'])
    assert.deepEqual(preview.groups, [])
  }
  const full = registry.toolCatalog(bots, () => undefined)
  assert.ok(full.some(item => item.name === 'aura-tool-browser_status'))
  assert.ok(full.some(item => item.name === 'aura-tool-autotelic_run_python'))
  assert.ok(full.some(item => item.name === 'aura-tool-load_tools' && item.input.properties.plugins))
  cfg.separateTasks = false
  assert.ok(registry.modelToolCatalog(bots).groups[0].names.includes('browser_status'))
})

test('动态函数型 declaredNames 能在配置切换后即时反映工具目录与冲突校验', () => {
  let includeSearch = true
  const builder = Object.assign(() => [], {
    declaredNames: () =>
      includeSearch
        ? ['aura-tool-browser_open', 'aura-tool-browser_search_bing']
        : ['aura-tool-browser_open'],
  })
  const record = {
    key: 'browser',
    moduleId: 'browser',
    def: { name: '浏览器', toolGroups },
    tools: [builder],
    source: 'builtin',
  }
  const registry = createContributions(
    new Map([[record.key, record]]),
    () => ({}),
    assert.fail,
    assert.fail,
  )
  registry.validateTools(record)
  assert.deepEqual(registry.toolCatalog().map(item => item.name), ['aura-tool-browser_actions'])
  assert.deepEqual(registry.toolCatalog()[0].input.properties.actions.enum, ['open', 'search_bing'])
  includeSearch = false
  assert.deepEqual(registry.toolCatalog()[0].input.properties.actions.enum, ['open'])
})
