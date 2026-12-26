import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadPanel, find, text } from '../helpers/panel-render.js'

test('ModuleRow 删除按钮覆盖社区模块与本地模块', () => {
  const p = loadPanel(['ModuleRow', 'DependencyActions', 'canUninstallPlugin'])
  const { canUninstallPlugin } = p.panelTest
  for (const community of [true, false]) assert.equal(canUninstallPlugin({ hasUser: true, community }), true)
  for (const flags of [{ locked: true }, { localDevelopment: true }, { builtin: true, kind: 'adapter' }])
    assert.equal(canUninstallPlugin({ hasUser: true, ...flags }), false)
  const paths = []
  const m = { id: 'vendor/widget', name: '插件', instance: 'demo', hasUser: true }
  const canvas = {
    tree: { instances: [{ moduleId: m.id, instance: m.instance }] },
    labelOf: () => '插件 · 第二份',
    pluginActions: () => ({ on: false, row: {}, running: null }),
  }
  const props = { m, canvas, go: path => paths.push(path) }
  const { tree } = p.render('ModuleRow', props)
  const name = find(tree, el => el.props?.className === 'ab-dependency-link')
  assert.equal(text(name), '插件 · 第二份')
  name.props.onClick()
  assert.deepEqual(paths, ['ext:vendor/widget@demo'])
  assert.doesNotMatch(text(tree), /去设置|卸载插件|删除配置/)
  find(tree, el => el.type === 'button' && text(el) === '操作').props.onClick()
  const menu = find(p.render('ModuleRow', props).raw, el => el.type === p.panelTest.DependencyActions)
  assert.equal(menu.props.mod.instance, 'demo')
  assert.match(text(menu.type(menu.props)), /已停用打开文件夹重载插件重命名插件删除配置卸载插件/)
})
