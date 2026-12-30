import test from 'node:test'
import assert from 'node:assert/strict'
import { loadPanel, find, findAll, text } from '../helpers/panel-render.js'
import { dialogDocument } from '../helpers/dialog-document.js'

test('删除配置仅在当前页对应被删实例时跳转，刷新期间切换的页面保留', async () => {
  const { env, panelTest, calls } = loadPanel(['createPanelSidebar'])
  env.document = dialogDocument(() => true)
  async function remove(tab, instance, nextTab = tab, adapter = false) {
    const moduleId = adapter ? 'adapter-onebot' : 'voice'
    const activeTab = { current: tab }
    const tree = {
      rootId: 'root', revision: 1, groups: [{ id: 'root', enabled: true }],
      instances: ['', 'one', 'three'].map(id => ({
        id: 'row-' + id, groupId: 'root', moduleId, instance: id,
      })),
    }
    const events = []
    const sidebar = panelTest.createPanelSidebar({
      activeTab, folderTree: tree, data: {}, edits: {}, page: { navTabs: [] },
      actions: { reloadAccounts: async () => { activeTab.current = nextTab } },
      connectGroups: () => ({ tree, refresh: () => events.push('refresh') }),
      go: id => events.push(id), rename() {}, toast() {},
    })
    await sidebar.removeConfiguration({ id: moduleId, instance, kind: adapter ? 'adapter' : 'service' })
    const { url, body } = calls.at(-1)
    assert.equal(url, adapter ? '/aurabot/api/panel/connect/remove' : '/aurabot/api/modules/instance/remove')
    assert.equal(body.instance, adapter ? moduleId + '@' + instance : instance)
    return events
  }
  assert.deepEqual(await remove('ext:voice@one', 'three'), ['refresh'])
  assert.deepEqual(await remove('ext:voice@one', 'one'), ['refresh', 'modules'])
  assert.deepEqual(await remove('voice', 'three'), ['refresh'])
  assert.deepEqual(await remove('ext:voice@one', ''), ['refresh'])
  assert.deepEqual(await remove('voice', ''), ['refresh', 'modules'])
  assert.deepEqual(await remove('ext:voice@one', 'one', 'overview'), ['refresh'])
  const account = 'ext:adapter-onebot@one'
  assert.deepEqual(await remove(account, 'three', account, true), ['refresh'])
  assert.deepEqual(await remove(account, 'one', account, true), ['refresh', 'modules'])
})

function sidebar(legacy) {
  const { env, render, store, panelTest } = loadPanel(['NavBar', 'TABS'])
  env.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  env.window.addEventListener = env.window.removeEventListener = () => {}
  if (legacy) store.set('aurabot.nav-folded', JSON.stringify(legacy))
  const tabs = panelTest.TABS
  const visits = []
  const tree = {
    rootId: 'root', revision: 1,
    groups: [
      { id: 'root', parentId: null, label: '全局设置', enabled: true },
      { id: 'parent', parentId: 'root', label: '很长的插件分组名称', enabled: true, order: 1 },
      { id: 'child', parentId: 'parent', label: '语音服务', enabled: true, order: 0 },
    ],
    instances: [
      { id: 'db', groupId: 'root', moduleId: 'database', order: 0 },
      { id: 'voice-row', groupId: 'child', moduleId: 'voice', order: 0 },
    ],
  }
  const canvas = { tree, dirty: new Set(), move: () => assert.fail('导航排序不能移动插件配置') }
  const draw = (id = 'overview', route = id) => {
    const { tree } = render('NavBar', { tabs, route, cur: { id }, go: id => visits.push(id), canvas, mark: () => null })
    const settings = find(tree, node => node.props['data-region'] === 'settings')
    const headers = findAll(settings, node => node.props['data-nav-section'])
    const buttons = headers.map(header => find(header, node => node.type === 'button'))
    const branches = findAll(settings, node => node.props.className === 'v2-group-body ab-nav-branch' &&
      node.children[0]?.props?.className?.includes('canvas-entries'))
    return {
      headers, buttons, branches, tree,
      open: buttons.map(button => button.props['aria-expanded']),
      tabs: branches.map(branch => findAll(branch, node => node.props['data-tab']).map(node => node.props['data-tab'])),
    }
  }
  return { draw, visits, store, catalog: tree }
}

test('设置区只显示三个折叠入口，数据库只在系统管理中出现一次', () => {
  const { draw, visits } = sidebar()
  const { buttons, branches, open, tabs, tree } = draw()
  assert.deepEqual(buttons.map(button => text(button)), ['系统管理', '绘画与人格', '插件配置'])
  assert.deepEqual(open, [false, false, false])
  assert.equal(branches.length, 3)
  assert.ok(branches.every(node => node.props.inert))
  assert.deepEqual(tabs[0], ['manage', 'connect', 'security', 'database', 'backup'])
  assert.deepEqual(tabs[1], ['character', 'access', 'memory', 'mood', 'stickers', 'speakup'])
  assert.ok(!tabs[2].some(id => tabs[1].includes(id)))
  assert.ok(tabs[2].includes('global'))
  assert.equal(findAll(tree, node => node.props['data-tab'] === 'database').length, 1)
  assert.match(buttons[0].props['data-hint'], /数据库/)
  buttons[0].props.onClick()
  assert.deepEqual(draw().open, [true, false, false])
  assert.deepEqual(visits, [])
  const db = find(branches[0], node => node.props['data-order-id'] === 'database')
  assert.equal(db.props['data-canvas-id'], undefined)
  find(db, node => node.type === 'button').props.onClick()
  assert.deepEqual(visits, ['database'])
})

test('旧侧栏保留插件展开偏好，直接进入子页面展开对应导航，排序仅在本组生效', () => {
  const { draw, store } = sidebar(['custom-folder'])
  assert.deepEqual(draw().open, [false, false, true])
  draw('access')
  const { open, branches } = draw('access')
  assert.deepEqual(open, [false, true, true])
  assert.ok(JSON.parse(store.get('aurabot.nav-folded-v2')).includes('custom-folder'))
  const access = find(branches[1], node => node.props['data-order-id'] === 'access')
  access.props.onKeyDown({ altKey: true, key: 'ArrowUp', preventDefault() {}, stopPropagation() {} })
  assert.deepEqual(draw('access').tabs[1], ['access', 'character', 'memory', 'mood', 'stickers', 'speakup'])
  assert.deepEqual(draw('access').tabs[0], ['manage', 'connect', 'security', 'database', 'backup'])
})

test('刷新和加载分组目录保留每层折叠状态，搜索当前插件仍能定位到深层入口', () => {
  const key = 'aurabot.nav-folded-v2'
  const initial = sidebar()
  const toggles = tree => findAll(tree, node => node.props.className === 'v2-folder-toggle')
  const state = view => [...view.open, ...toggles(view.tree).map(button => button.props['aria-expanded'])]
  const current = initial.draw('voice')
  current.buttons[0].props.onClick()
  current.buttons[2].props.onClick()
  toggles(current.tree)[1].props.onClick()
  assert.deepEqual(state(initial.draw('voice')), [true, false, true, true, false])
  initial.draw('voice').buttons[2].props.onClick()
  const reload = sidebar()
  reload.store.set(key, initial.store.get(key))
  reload.draw('overview', 'voice')
  reload.draw('voice')
  reload.catalog.revision++
  const restored = reload.draw('voice')
  assert.deepEqual(state(restored), [true, false, false, true, false])
  assert.equal(reload.store.get(key), initial.store.get(key))
  const palette = find(restored.tree, node => node.props.className === 'v2-palette')
  find(palette, node => node.type === 'button' && text(node) === '语音').props.onClick()
  assert.deepEqual(state(reload.draw('voice')), [true, false, true, true, true])
})

test('顶级分组与自定义分组使用和插件入口相同的滚动标签', () => {
  const { tree, buttons } = sidebar().draw()
  const folders = findAll(tree, node => node.props.className === 'v2-folder-link')
  assert.equal(folders.length, 2)
  for (const button of [...buttons, ...folders]) {
    const label = find(button, node => node.props.className === 'v2-label v2-nav-name')
    assert.equal(label.children[0].type, 'span')
  }
})
