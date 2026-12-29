import test from 'node:test'
import assert from 'node:assert/strict'
import { loadPanel } from '../helpers/panel-render.js'

test('会话限制页保留平台名单和权限页，不再提供旧群聊设置标签', () => {
  const { Access } = loadPanel(['Access']).panelTest
  const tree = Access({ st: { config: { allow: { groups: [] } } } })
  const buttons = tree.children.filter((node) => node?.type === 'div')
  const text = JSON.stringify(tree)
  assert.match(text, /白名单/)
  assert.match(text, /拦截名单/)
  assert.match(text, /用户等级/)
  assert.doesNotMatch(text, /群响应模式与旁听/)
  assert.doesNotMatch(text, /旧版群聊设置/)
})

test('插件市场把现有类别归并到工具、互动服务和提示词', () => {
  const { CATEGORY_LABEL, marketCategories } = loadPanel([
    'CATEGORY_LABEL',
    'marketCategories',
  ]).panelTest
  assert.deepEqual([...new Set(Object.values(CATEGORY_LABEL))].sort(), ['互动服务', '工具', '提示词'])
  assert.equal(marketCategories({ kind: 'service', category: 'social' })[0], 'social')
  assert.equal(marketCategories({ category: 'creative' })[0], 'prompt')
  assert.equal(marketCategories({ category: 'tool' })[0], 'tool')
  assert.equal(marketCategories({ category: 'platform' })[0], 'social')
  assert.equal(marketCategories({ category: 'manage' })[0], 'tool')
  assert.equal(marketCategories({ category: 'tool', kind: 'service' }).join(), 'tool')
  assert.equal(marketCategories({ tags: ['旧标签'] }).join(), 'tool')
})
