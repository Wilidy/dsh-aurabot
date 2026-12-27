import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { loadPanel, find, findAll, text } from '../helpers/panel-render.js'

const folder = {
  ok: true, rootId: 'top', revision: 12,
  groups: [{ id: 'top', label: '全局设置', parentId: null, enabled: true }],
  instances: [],
}
const provider = {
  id: 'local/feed', name: '测试订阅', usesSubscriptions: true,
  localDevelopment: true, configured: false, enabled: false,
}
const created = { moduleId: provider.id, id: 'slot', groupId: 'top', instance: '', enabled: false }
const button = (tree, label) => find(tree, node => node.type === 'button' && text(node) === label)

async function board(actions, modules = [provider], sources = []) {
  const page = loadPanel(['ExtPage'])
  page.setReply({ ok: true, sources, targets: [] })
  const center = { id: 'subscriptions', running: 'builtin', settings: [] }
  const render = () => page.render('ExtPage', {
    mod: center.id, st: { modules: [center, ...modules], config: {} }, draft: {}, ...actions,
  }).tree
  render()
  await flush()
  return render()
}

test('开发插件未配置时先打开全局选择器，按名称预填、按 ID 锁定，点击后才创建配置', async () => {
  const groups = loadPanel(['useGroups', 'instanceTab'])
  groups.env.AbortController = AbortController
  const fetch = groups.env.fetch
  groups.env.fetch = async (...args) => ({ status: 200, ok: true, ...await fetch(...args) })
  groups.setReply(folder)
  const connect = ready => groups.render('useGroups', ready).raw.connect({
    tab: 'ext:subscriptions', dirtyIds: () => [], reloadAccounts: async () => {}, toast: assert.fail,
  })
  connect(true)
  await flush()
  const routes = []
  const tree = await board({ canvas: connect(false), go: async id => { routes.push(id); return true } })
  assert.match(text(tree), /本地开发 · 还未配置/)
  assert.doesNotMatch(text(tree), /已停用|还没有可用的订阅来源/)
  await button(tree, '去配置').props.onClick()
  assert.deepEqual(routes, ['global'])
  const canvas = connect(false)
  assert.equal(canvas.picker, folder.rootId)
  assert.equal(canvas.pickerSearch, provider.name)
  const picker = loadPanel(['GroupPicker'])
  const mods = [{ ...provider, id: 'other/feed' }, provider]
  const render = () => picker.render('GroupPicker', {
    canvas, mods, onAdded: (_, row) => routes.push(groups.panelTest.instanceTab(row)),
  }).tree
  const dialog = render()
  const choices = findAll(dialog, el => el.props['data-module'])
  assert.equal(find(dialog, el => el.props.type === 'search').props.value, provider.name)
  assert.deepEqual(choices.map(el => el.props['data-module']), [provider.id])
  assert.equal(groups.calls.length, 0)
  groups.setReply({ ...folder, revision: 13, instances: [created], created: created.id })
  await choices[0].props.onClick()
  assert.deepEqual(groups.calls[0].body.change, { type: 'instance', moduleId: provider.id, groupId: 'top' })
  assert.deepEqual(routes, ['global', 'ext:local/feed'])
})

test('取消离开页面不打开添加弹窗，未声明订阅的插件和已注册实例不混入候选', async () => {
  const tree = await board({
    canvas: { tree: folder, pickRoot: assert.fail }, go: async () => false,
  }, [provider, { id: 'other', name: '普通插件' }, { ...provider, id: 'done', name: '已配置' }],
  [{ plugin: 'done@child', name: '已注册来源', features: [] }])
  assert.equal(findAll(tree, node => node.props.className === 'sp-pending').length, 1)
  assert.doesNotMatch(text(tree), /普通插件|已配置/)
  assert.match(text(tree), /已注册来源/)
  await button(tree, '去配置').props.onClick()
})

test('停用的独立实例直达对应配置，多份配置打开选择列表，不重复添加', async () => {
  const row = { ...created, instance: 'child' }
  const targets = []
  const actions = {
    canvas: { tree: { ...folder, instances: [row] }, pickRoot: assert.fail, setInstanceList: id => targets.push(id) },
    openPlugin: entry => targets.push(entry), go: assert.fail,
  }
  const tree = await board(actions)
  assert.match(text(tree), /已停用/)
  await button(tree, '去设置').props.onClick()
  actions.canvas.tree.instances.push({ ...created, id: 'base' })
  const multiple = await board(actions)
  assert.match(text(multiple), /2 份配置/)
  await button(multiple, '去设置').props.onClick()
  assert.deepEqual(targets, [row, provider.id])
})
