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
