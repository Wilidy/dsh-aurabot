import { groupOrder, moveScopeHint, hitEdge, dragPlacement, edgeVelocity, GLOBAL_LINK, navigationMove } from '../../client/core/group-order.ts'
import { watchTouchDrag } from '../../client/core/touch-drag.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { groupPlugins, groupView, groupRegistrations, instanceDirectory } from '../../client/core/canvas.ts'

test('长按拖动只锁定当前行的单指移动，支持取消和卸载', () => {
  const row = new EventTarget()
  const move = (fingers, cancelable = true) => {
    const event = Object.assign(new Event('touchmove', { cancelable }), { touches: { length: fingers } })
    row.dispatchEvent(event)
    return event.defaultPrevented
  }
  let active = false
  const release = watchTouchDrag(row, () => active)
  assert.equal(move(1), false)
  active = true
  assert.equal(move(1), true)
  assert.equal(move(2), false)
  assert.equal(move(1, false), false)
  release()
  assert.equal(move(1), false)
})

const tree = {
  rootId: 'root',
  groups: [
    { id: 'b', label: '乙', parentId: 'root', enabled: false, order: 2 },
    { id: 'inner', label: '子组', parentId: 'b', enabled: true, order: 0 },
    { id: 'root', label: '全局设置', parentId: null, enabled: true, order: 0 },
    { id: 'a', label: '甲', parentId: 'root', enabled: true, order: 0 },
  ],
  instances: [
    { id: 'x', moduleId: 'voice', instance: '', groupId: 'root', order: 1 },
    { id: 'y', moduleId: 'voice', instance: '2', groupId: 'a', order: 0 },
    { id: 'z', moduleId: 'voice', instance: '3', groupId: 'a', order: 1 },
  ],
}

test('添加插件可用旧名称、图库子页、人物墙和群印象找到唯一对应入口', () => {
  const mods = [{ id: 'stickers', name: '表情包' }, { id: 'gallery', name: '图库' }, { id: 'memory', name: '记忆' }]
  for (const word of ['图库', '人格图库', '表情包', '账号表情库']) {
    assert.deepEqual(groupPlugins(tree, mods, word).map(row => row.name), ['图库插件'])
  }
  for (const word of ['记忆插件', '人物墙', '群印象', '用户印象'])
    assert.deepEqual(groupPlugins(tree, mods, word).map(row => row.id), ['memory'])
})

test('全局设置在根内排序不修改作用域，跨过快捷入口不会重载相邻插件', () => {
  const start = groupOrder(tree, [])
  const local = navigationMove(start, start.move(GLOBAL_LINK, 'x', 'after'))
  assert.deepEqual(local, { preceding: ['a', 'x'], change: undefined })
  const next = groupOrder(tree, local.preceding)
  assert.deepEqual(next.children.get(tree.rootId).map(row => row.id), ['a', 'x', GLOBAL_LINK, 'b'])
  assert.equal(next.move(GLOBAL_LINK, 'b', 'inside'), undefined)
  assert.equal(next.move(GLOBAL_LINK, 'y', 'after'), undefined)
  assert.equal(next.move('b', GLOBAL_LINK, 'inside'), undefined)
  assert.deepEqual(navigationMove(next, next.move('x', GLOBAL_LINK, 'after')),
    { preceding: ['a'], change: undefined })
  assert.deepEqual(navigationMove(next, next.move('y', GLOBAL_LINK, 'before')), {
    change: { type: 'move', id: 'y', groupId: 'root', before: 'b' }, preceding: ['a', 'x', 'y'],
  })
  assert.equal(navigationMove(next, next.move('z', GLOBAL_LINK, 'inside')).change.groupId, 'root')
  assert.deepEqual(groupOrder(tree).children.get('root').map(row => row.id), ['a', 'x', 'b'])
})

test('搜索时优先名称和包名，无法新增的配置始终排在可用结果后面', () => {
  const mods = [
    { id: 'emoji', name: '表情回应', description: 'OneBot 群聊' },
    { id: 'adapter-onebot', kind: 'adapter', name: 'QQ' },
    { id: 'local/onebot', name: '协议日志' },
    { id: 'voice', name: 'OneBot' },
  ]
  assert.deepEqual(groupPlugins(tree, mods, ' OneBot ').map(row => row.id),
    ['local/onebot', 'adapter-onebot', 'emoji', 'voice'])
  assert.equal(groupPlugins(tree, mods, '').at(-1).id, 'voice')
})

test('分组视图按树序混排，禁止移入自身及后代，停用祖先不改子项开关', () => {
  const view = groupView(tree, 'removed')
  assert.deepEqual(view.children.map(x => x.id), ['a', 'x', 'b'])
  assert.deepEqual(view.destinations('b').map(x => x.value), ['root', 'a'])
  assert.deepEqual(view.destinations('x').map(x => x.value), ['root', 'a', 'b', 'inner'])
  assert.deepEqual(view.shift(1, -1), { type: 'move', id: 'x', groupId: 'root', before: 'a' })
  assert.equal(view.shift(1, 1).before, undefined)
  assert.equal(view.shift(0, 1).before, 'b')
  assert.equal(view.shift(0, -1), undefined)
  assert.equal(view.shift(2, 1), undefined)
  const inner = groupView(tree, 'inner')
  assert.deepEqual(inner.breadcrumbs.map(row => row.id), ['root', 'b', 'inner'])
  assert.equal(inner.frozen, true)
  assert.equal(inner.current.enabled, true)
})

test('多份配置遵循侧栏顺序，手动关闭的配置优先显示停用，启用项才随祖先暂停', () => {
  const data = { ...tree, instances: [
    { id: 'v', moduleId: 'voice', instance: '4', groupId: 'inner', order: 2, enabled: false },
    { id: 'b0', moduleId: 'other', instance: '', groupId: 'a', order: 3 },
    { id: 'w', moduleId: 'voice', instance: '5', groupId: 'inner', order: 1, enabled: true },
    ...tree.instances,
  ] }
  const directory = instanceDirectory(data, 'voice')
  assert.deepEqual(directory.map(x => x.row.id), ['y', 'z', 'x', 'w', 'v'])
  assert.deepEqual(directory.map(x => x.status), ['已启用', '已启用', '已启用', '已暂停', '已停用'])
  assert.equal(directory[3].path, '全局设置 / 乙 / 子组')
})

test('分组只统计本组运行实例，主实例、附加实例、停用和适配器支持列表不混算', () => {
  const mods = [{
    id: 'voice', name: '语音', running: 'builtin', tools: ['speak'], commands: ['声音'],
    renderers: { components: ['voice'], standard: ['audio'], extensions: ['face'] },
    instances: [
      { id: '2', running: 'builtin', tools: ['speak_2'], services: ['tts'], commands: [], renderers: { components: ['voice'] } },
      { id: '3', running: null, tools: ['speak_3'] },
    ],
  }]
  const a = groupRegistrations(groupView(tree, 'a').children, mods)
  assert.deepEqual([a.commands, a.tools, a.renderers], [0, 1, 1])
  assert.equal(a.services, 1)
  assert.equal(a.entries.get('y').status.tools[0], 'speak_2')
  assert.equal(a.entries.get('z').status, undefined)
  const root = groupRegistrations(groupView(tree, 'root').children, mods)
  assert.deepEqual([root.commands, root.tools, root.renderers], [1, 1, 1])
})

test('侧栏拖放按 UUID 区分上方、下方、组内与根目录，不按视觉行号保存', () => {
  const index = groupOrder(tree)
  assert.equal(hitEdge(index, 'root', .1), 'inside')
  assert.deepEqual([.1, .5, .9].map(y => hitEdge(index, 'b', y)), ['before', 'inside', 'after'])
  assert.equal(hitEdge(index, 'x', .6), 'after')
  assert.deepEqual(index.move('y', 'x', 'after'), { type: 'move', id: 'y', groupId: 'root', before: 'b' })
  assert.equal(index.move('b', 'a', 'before').before, 'a')
  assert.equal(index.move('x', 'a', 'inside').groupId, 'a')
  assert.equal(index.move('inner', 'root', 'inside').groupId, 'root')
  assert.equal(index.move('inner', 'a', 'after').before, 'x')
  assert.equal(index.move('b', 'inner', 'inside'), undefined)
  assert.equal(index.move('b', 'inner', 'before'), undefined)
  assert.equal(index.move('root', 'a', 'inside'), undefined)
  assert.equal(index.move('x', 'b', 'before'), undefined)
  assert.equal(index.move('x', 'a', 'after'), undefined)
  assert.equal(index.move('y', 'a', 'inside').groupId, 'a')
  assert.equal(index.move('z', 'a', 'inside'), undefined)
})

test('快速经过和擦边只提示同级排序，停稳后才允许进入目标分组', () => {
  const index = groupOrder(tree)
  assert.deepEqual(dragPlacement(index, 'x', 'a', .46, false), { target: 'a', edge: 'before' })
  assert.deepEqual(dragPlacement(index, 'x', 'a', .56, false), { target: 'a', edge: 'after' })
  assert.deepEqual(dragPlacement(index, 'x', 'y', .4, false), { target: 'a', edge: 'after' })
  assert.deepEqual(dragPlacement(index, 'x', 'a', .51, true), { target: 'a', edge: 'inside' })
  assert.deepEqual(dragPlacement(index, 'x', 'a', .18, true), { target: 'a', edge: 'before' })
  assert.equal(dragPlacement(index, 'y', 'b', .46, false), undefined)
  assert.deepEqual(dragPlacement(index, 'y', 'root', .5, true), { target: 'root', edge: 'inside' })
  assert.equal(dragPlacement(index, 'a', 'y', .5, false), undefined)
  assert.equal(dragPlacement(index, 'x', 'gone', .4, true), undefined)
})

test('边缘滑动速度在两侧对称、居中停止、离开边缘后不会无限加速', () => {
  assert.equal(edgeVelocity(400, 140, 790), 0)
  assert.ok(edgeVelocity(784, 140, 790) > edgeVelocity(744, 140, 790))
  assert.equal(edgeVelocity(140, 140, 790), -edgeVelocity(790, 140, 790))
  assert.equal(edgeVelocity(1350, 140, 790), edgeVelocity(790, 140, 790))
  assert.equal(edgeVelocity(117, 100, 150), 0)
  assert.equal(edgeVelocity(110, 100, 100), 0)
})

test('禁止拖动未保存实例和祖先，独立的插件仍能移动，Hook 固定在根目录', () => {
  const index = groupOrder({ ...tree, instances: [...tree.instances,
    { id: 'hook', moduleId: 'hook', groupId: 'root', order: 3 },
    { id: 'pending', moduleId: 'voice', groupId: 'inner', order: 0 },
  ] })
  const dirty = new Set(['pending'])
  assert.deepEqual(index.ancestors('pending'), ['inner', 'b', 'root'])
  for (const id of ['pending', 'inner', 'b']) assert.equal(index.dirtySubtree(id, dirty), true)
  assert.equal(index.dirtySubtree('a', dirty), false)
  assert.equal(index.move('hook', 'a', 'inside'), undefined)
})

test('根目录和子组按同一份顺序混排，分组和配置可以互相插队', () => {
  const index = groupOrder(tree)
  assert.deepEqual(index.children.get('root').map(row => row.id), ['a', 'x', 'b'])
  assert.deepEqual(index.move('x', 'root', 'inside'), { type: 'move', id: 'x', groupId: 'root', before: undefined })
  assert.equal(index.move('z', 'x', 'before').before, 'x')
  assert.equal(index.move('b', 'x', 'before').before, 'x')
  assert.equal(index.move('x', 'a', 'before').before, 'a')
  assert.equal(index.move('x', 'a', 'after'), undefined)
  assert.equal(index.move('y', 'x', 'before').before, 'x')
  assert.equal(index.move('b', 'a', 'before').before, 'a')
  assert.equal(index.move('x', 'z', 'before').before, 'z')
  assert.equal(index.move('z', 'root', 'inside').groupId, 'root')
})

test('搜索按插件来源和名称匹配，过滤器只补一次，固定及不可复用项不可再次添加', () => {
  const mods = [
    { id: 'voice', name: '语音', builtin: true },
    { id: 'hook', name: 'Hook', builtin: true },
    { id: 'author/echo', name: '复读', description: '返回原始消息', localDevelopment: true, reusable: true },
    { id: 'image-recovery', name: '内部服务' },
  ]
  assert.equal(groupPlugins(tree, mods, '语音')[0].reason, '仅允许一份配置')
  assert.equal(groupPlugins(tree, mods, 'HoOk')[0].reason, '')
  assert.equal(groupPlugins(tree, mods, 'hook', 'a')[0].reason, '仅限全局设置')
  const installed = { ...tree, instances: [...tree.instances, { moduleId: 'hook', groupId: 'root' }] }
  assert.equal(groupPlugins(installed, mods, 'hook')[0].reason, '仅允许一份配置')
  assert.equal(groupPlugins(tree, mods, 'echo')[0].source, '本地插件')
  assert.equal(groupPlugins(tree, mods, '原始消息')[0].id, 'author/echo')
  assert.equal(groupPlugins(tree, mods, '内部服务').length, 0)
  const sandbox = { id: 'adapter-sandbox', name: 'adapter-sandbox', kind: 'adapter' }
  assert.deepEqual(groupPlugins(tree, [sandbox], '聊天沙盒'), [])
  assert.deepEqual(groupPlugins(tree, [sandbox], 'sandbox'), [])
  const [filter] = groupPlugins(tree, mods, '过滤器')
  assert.equal(filter.id, 'filter')
  assert.equal(groupPlugins(tree, [...mods, filter], 'filter').length, 1)
})

test('跨组拖动提示范围与停用状态，组内排序不打扰，过滤器移出子组不重复计算', () => {
  const index = groupOrder({ ...tree, instances: [...tree.instances,
    { id: 'f', moduleId: 'filter', instance: 'selector', groupId: 'a', order: 2 }] }, [])
  const hint = (source, target, edge = 'inside') => moveScopeHint(index, index.move(source, target, edge))
  assert.equal(hint('z', 'y', 'before'), '')
  assert.match(hint('z', 'inner'), /暂停/)
  assert.match(hint('x', 'a'), /沿用「甲」/)
  assert.match(hint('f', GLOBAL_LINK), /1 份/)
  assert.match(hint('f', 'b'), /2 份/)
})
