import { randomUUID } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { bindInstances, emptyTree, indexTree, upgradeRootPlacement } from '../../src/core/config/canvas/tree.ts'
import { editTree } from '../../src/core/config/canvas/edit.ts'
import { groupChanges, groupState } from '../../src/core/module/kernel/groups.ts'
import { groupOrder, previewMove } from '../../client/core/group-order.ts'
import { groupPlugins, groupView } from '../../client/core/canvas.ts'
import { appendOrder } from '../../src/core/config/canvas/placement.ts'

const fixed = ['hook', 'adapter-sandbox', 'database-sqlite', 'database', 'browser', 'ffmpeg', 'asr',
  'subscriptions', 'mood', 'memory', 'owner-commands', 'purpose', 'meme-wiki', 'autotelic', 'gif-to-grid']

function fixture() {
  const original = emptyTree()
  const tree = editTree(original, { type: 'add', parentId: original.rootId, label: '服务' })
  return bindInstances(tree, [...fixed, 'http', 'voice', 'llm', 'persona', 'chat', 'third-party/mood']
    .map(id => ({ uuid: randomUUID(), id })))
}

test('无论配置文件读取次序如何，新适配器都排在已有插件和分组之后', () => {
  const tree = fixture()
  tree.groups[1].order = 301
  const settings = tree.instances.map(row => ({ uuid: row.id, id: row.moduleId })).reverse()
  const created = randomUUID()
  const next = bindInstances(tree, [{ uuid: created, id: 'adapter-qq-official' }, ...settings])
  assert.equal(appendOrder([...tree.groups, ...tree.instances]), 302)
  assert.equal(groupView(next, tree.rootId).children.at(-1).id, created)
  assert.equal(groupOrder(next).children.get(tree.rootId).at(-1).id, created)
})

test('根单例能排序，前端选择、拖拽及持久化都禁止第二份或跨组', () => {
  const tree = fixture()
  const [, group] = tree.groups
  const index = groupOrder(tree)
  for (const row of tree.instances) {
    const moduleId = row.moduleId
    const move = { type: 'move', id: row.id, groupId: group.id }
    if (!fixed.includes(moduleId)) {
      assert.equal(index.move(row.id, group.id, 'inside').groupId, group.id)
      assert.doesNotThrow(() => editTree(tree, move))
      continue
    }
    assert.ok(index.move(row.id, group.id, 'before'))
    assert.equal(index.move(row.id, group.id, 'inside'), undefined)
    assert.throws(() => editTree(tree, move), /根分组/)
    const mods = [{ id: moduleId, reusable: true }]
    if (moduleId === 'adapter-sandbox') {
      assert.deepEqual(groupPlugins(tree, mods, moduleId, group.id), [])
      assert.deepEqual(groupPlugins(tree, mods, moduleId), [])
    } else {
      assert.equal(groupPlugins(tree, mods, moduleId, group.id)[0].reason, '仅限全局设置')
      assert.equal(groupPlugins(tree, mods, moduleId)[0].reason, '仅允许一份配置')
    }
    assert.throws(() => bindInstances(tree, [row.id, randomUUID()].map(uuid => ({ id: moduleId, uuid }))), /只能创建一份/)
  }
})

test('历史服务组移至根时保留身份、排序和暂停状态，其他插件与分组原样保留', () => {
  const tree = fixture()
  const group = tree.groups[1]
  const byId = id => tree.instances.find(row => row.moduleId === id)
  for (const id of ['memory', 'mood', 'voice'])
    Object.assign(byId(id), { groupId: group.id, enabled: true, label: id })
  group.enabled = false
  const original = structuredClone(tree)
  assert.equal(upgradeRootPlacement(tree), true)
  assert.equal(upgradeRootPlacement(tree), false)
  assert.deepEqual(indexTree(tree).children.get(tree.rootId).slice(-2).map(row => row.label), ['mood', 'memory'])
  assert.equal(byId('memory').enabled, false)
  assert.equal(byId('mood').enabled, false)
  assert.deepEqual(tree.groups, original.groups)
  assert.deepEqual(tree.instances.map(row => row.id), original.instances.map(row => row.id))
  assert.deepEqual(byId('voice'), original.instances.find(row => row.moduleId === 'voice'))
  assert.throws(() => upgradeRootPlacement({ ...original, groups: original.groups.slice(0, 1) }), /找不到所属/)
})

test('批量移动只提交最终位置，失败时不改变原目录或生命周期', () => {
  const tree = fixture()
  const voice = tree.instances.find(row => row.moduleId === 'voice')
  const hook = tree.instances.find(row => row.moduleId === 'hook')
  const first = { type: 'move', id: voice.id, groupId: tree.groups[1].id }
  const second = { type: 'move', id: voice.id, groupId: tree.rootId, before: hook.id }
  const next = editTree(tree, { type: 'moves', items: [first, second] })
  assert.deepEqual(next, previewMove(previewMove(tree, first), second))
  assert.equal(groupChanges(groupState(tree), groupState(next)).size, 0)
  assert.equal(groupChanges(groupState(tree), groupState(editTree(tree, first))).size, 1)
  assert.throws(() => editTree(tree, { type: 'moves', items: [first, { ...first, id: hook.id }] }), /根分组/)
  assert.throws(() => editTree(tree, { type: 'moves', items: [first, second] }, new Set([voice.id])), /未保存/)
  assert.throws(() => editTree(tree, { type: 'moves', items: Array(33).fill(first) }), /数量/)
  assert.equal(voice.groupId, tree.rootId)
})
