import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { editTree } from '../../src/core/config/canvas/edit.ts'
import { bindInstances, emptyTree } from '../../src/core/config/canvas/tree.ts'
import { moveOptions } from '../../client/core/canvas.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempV2Dir } from '../helpers/v2-data.js'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { canvasTree, readSettings, writeSettings, validateCanvasBackup, backupSettings } from '../../src/core/config/state/files.ts'
import { editScope } from '../../src/core/config/state/scoped-edit.ts'
import { botIdentity, channelIdentity, personaAssignments, ruleConflict } from '../../src/core/config/canvas/scope.ts'
import { groupState } from '../../src/core/module/kernel/groups.ts'
import { createGroupAccess } from '../../src/core/module/kernel/group-access.ts'
import { indexChatPolicies } from '../../src/core/module/kernel/chat-policy.ts'
import { adapterChatPolicy, adapterChatPatch } from '../../src/core/config/adapter-chat.ts'

function profile(t) {
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'scopes-'))
  t.after(() => { if (old == null) delete process.env.AURABOT_DATA_DIR; else process.env.AURABOT_DATA_DIR = old })
  prepareStorage()
  const cfg = { enabled: true, canvasInitialized: true, modules: { gateway: { enabled: true }, cmd: { enabled: true } },
    ext: { cmd: { color: 'blue' } }, adapterChat: { gateway: { personaId: 'cat', waitMode: 'fixed' } } }
  writeSettings(cfg, {})
  const tree = canvasTree()
  const bot = { adapterId: tree.instances.find(row => row.moduleId === 'gateway').id, platform: 'discord', selfId: 'me-02' }
  const room = (id, guildId = 'server-01') => ({ ...bot, type: 'channel', channelId: id, guildId })
  const edit = change => editScope(change, canvasTree().revision)
  const assignment = (ids, options = {}) => ({ type: 'scope', label: '游戏群', personaId: 'dog',
    rule: { field: 'channel', op: 'in', value: ids.map(id => room(id)) }, ...options })
  return { tree, bot, room, edit, assignment }
}

test('快捷分配原子写入真实分组与过滤器，保留旧绑定直至显式确认，备份和撤销能还原', t => {
  const { tree, bot, edit, assignment } = profile(t)
  const before = readSettings()
  assert.throws(() => edit(assignment(['001'])), /固定/)
  assert.deepEqual(canvasTree(), tree)
  const result = edit(assignment(['001', 'A:B'], { allowOverrides: true }))
  const cfg = readSettings()
  assert.equal(cfg.adapterChat.gateway.personaMode, 'default')
  assert.equal(cfg.adapterChat.gateway.waitMode, 'fixed')
  assert.equal(canvasTree().revision, tree.revision + 1)
  const [item] = personaAssignments(canvasTree(), cfg, bot.adapterId)
  assert.equal(item.editable, true)
  assert.equal(item.personaId, 'dog')
  assert.equal(item.group.id, result.groupId)
  assert.deepEqual(item.channels.map(c => c.channelId), ['001', 'A:B'])
  validateCanvasBackup(backupSettings())
  assert.throws(() => edit(assignment(['001'])), /已分配/)
  assert.throws(() => editScope(assignment(['003']), tree.revision), /已更新/)
  const changed = edit(assignment(['000'], { id: item.group.id, personaId: 'whale' }))
  assert.equal(personaAssignments(canvasTree(), readSettings(), bot.adapterId)[0].personaId, 'whale')
  edit({ restore: changed.snapshot })
  assert.deepEqual(readSettings(), cfg)
  edit({ restore: result.snapshot })
  assert.deepEqual(readSettings(), before)
  assert.equal(canvasTree().instances.length, tree.instances.length)
})

test('普通插件按上级和自身过滤器取交集，预览不保存，移动后快捷入口不会覆写自定义分组', t => {
  const { bot, room, edit, assignment } = profile(t)
  const parent = edit({ type: 'scope', rule: { field: 'bot', op: 'eq', value: bot }, label: '机器人 A' })
  const child = edit({ type: 'scope', parentId: parent.groupId, label: '娱乐', rule: assignment(['001']).rule })
  const item = canvasTree().instances.find(row => row.moduleId === 'cmd')
  const move = groupId => canvasTree({ type: 'move', groupId, id: item.id }, canvasTree().revision)
  const state = groupState(move(child.groupId))
  const access = createGroupAccess({ state: () => state, config: () => child.raw, bot: () => bot, instanceOf: () => 'gateway' })
  const actor = { platform: bot.platform, botId: 'live', type: 'channel', channelId: '001', guildId: 'server-01' }
  assert.ok(access.allows('cmd', actor))
  assert.ok(!access.allows('cmd', { ...actor, guildId: 'server-02' }))
  const path = [parent.groupId, child.groupId]
  const steps = access.explain(actor, path, { rule: { field: 'userId', op: 'eq', value: 'admin:00' } })
  assert.deepEqual(steps.map(s => s.pass), [true,true,null])
  assert.deepEqual(access.explain(actor, path).map(s=>s.pass), [true,true])
  const simple = edit(assignment(['A'], { allowOverrides: true }))
  move(simple.groupId)
  assert.equal(personaAssignments(canvasTree(), readSettings(), bot.adapterId)[0].editable, false)
  assert.throws(() => edit(assignment(['B'], { id: simple.groupId })), /原分组/)
  assert.notEqual(channelIdentity(room('001')), channelIdentity(room('001','server-02')))
  assert.notEqual(botIdentity(bot), botIdentity({ ...bot, selfId: 'new' }))
  assert.deepEqual(readSettings().ext.cmd, { color: 'blue' })
})

test('互斥条件提示只处理可以确定的冲突，空条件和无效绑定不落盘', t => {
  const { edit, tree, assignment } = profile(t)
  const user = value => ({ field: 'userId', op: 'eq', value })
  assert.match(ruleConflict({ all: [user('u1'), user('u2')] }), /互斥/)
  assert.equal(ruleConflict({ any: [user('u1'), user('u2')] }), '')
  assert.throws(() => edit({ type: 'scope', label: 'a', rule: { all: [user('u1'), user('u2')] } }), /互斥/)
  assert.throws(() => edit(assignment([])), /过滤条件/)
  assert.deepEqual(canvasTree(), tree)
})

test('旧策略保留首分支和固定人格，独立模式只合并不同字段，同字段仍按顺序和继承关系选择', t => {
  const { tree, edit, bot } = profile(t)
  const rule = { field: 'platform', op: 'eq', value: bot.platform }
  const add = (label, parentId) => edit({ type: 'scope', rule, label, parentId }).groupId
  const a = add('模型'), b = add('人格'), c = add('子人格', b), d = add('另一个人格')
  const state = groupState(canvasTree())
  const live = new Map()
  function provider(key, group, values) {
    state.placement.set(key, { id:key, ancestors:group ? [group] : [], folders:group ? [group] : [], order:0 })
    live.set(key, { key, exports:{}, chatDefaults:{ values, generation: Symbol() } })
  }
  const model = name => ({ provider: 'mock', model:name })
  provider('llm','',{model:model('normal')}); provider('persona','',{personaId:'origin'})
  provider('llm@a', a,{model:model('special')}); provider('persona@b', b,{personaId:'b'})
  provider('persona@c', c,{personaId:'c'}); provider('persona@d', d,{personaId:'d'})
  const select = indexChatPolicies(state, () => false,live)
  const hit = { allows:()=>true, filtered:()=>true }
  const read = (independent,trace) => select('chat',{},hit,undefined,independent,trace)
  assert.equal(read(false).personaId,'origin')
  assert.deepEqual(read(false),read(false,[]))
  assert.equal(read(true).personaId,'c')
  assert.equal(read(true).model.model,'special')
  assert.deepEqual(read(true),read(true,[]))
  const fixed=adapterChatPatch({personaId:'legacy'})
  assert.equal(adapterChatPolicy(read(true),fixed,false,true).personaId,'legacy')
  assert.equal(adapterChatPolicy(read(true),{...fixed,personaMode:'default'},false,true).personaId,'c')
  assert.equal(adapterChatPolicy(read(true),{...fixed,personaMode:'default'},false,false).personaId,'legacy')
  assert.equal(tree.format,1)
})

test('同号频道的服务器交集、通配和否定条件不会互相误伤', t => {
  const { room, bot } = profile(t)
  const allow = channel => ({ field: 'channel', op: 'eq', value: channel })
  const deny = channel => ({ field: 'channel', op: 'neq', value: channel })
  const one = room('01')
  const two = room('01', 'server-02')
  const any = { ...one, guildId: undefined }
  assert.match(ruleConflict({ all: [allow(one), allow(two)] }), /会话条件互斥/)
  assert.match(ruleConflict({ all: [allow(one), deny(any)] }), /互斥/)
  assert.match(ruleConflict({ all: [allow(one), { field: 'bot', op: 'neq', value: bot }] }), /机器人条件互斥/)
  assert.equal(ruleConflict({ all: [allow(one), deny(two)] }), '')
  assert.equal(ruleConflict({ all: [allow(any), allow(two), deny(one)] }), '')
  assert.equal(ruleConflict({ all: [allow(any), deny(two)] }), '')
})

test('自定义分组可从适配器绑定追溯，其他平台、已停用上级和非人格插件分别判断', t => {
  const { bot, edit, assignment, tree } = profile(t)
  const save = edit(assignment(['01'], { allowOverrides: true }))
  const platform = { field: 'platform', op: 'eq', value: 'discord' }
  const custom = edit({ type: 'scope', id: save.groupId, label: '阅读', rule: platform })
  const parent = edit({ type: 'scope', label: '父组', rule: platform })
  const list = canvasTree()
  const view = p => personaAssignments(list, parent.raw, bot.adapterId, p)
  assert.equal(view('qq').length, 0)
  assert.equal(view('discord')[0].editable, false)
  const plugin = list.instances.find(i => i.moduleId === 'cmd')
  Object.assign(plugin, { groupId: custom.groupId, enabled: false })
  assert.ok(view('discord')[0].active)
  list.groups.find(g => g.id === save.groupId).parentId = parent.groupId
  list.groups.find(g => g.id === parent.groupId).enabled = false
  assert.equal(view('discord')[0].active, false)
  assert.equal(list.rootId, tree.rootId)
})

test('会话分配遵循用户拖动后的分组顺序，不依赖文件名顺序', t => {
  const { bot, edit, assignment } = profile(t)
  const first = edit(assignment(['01'], { allowOverrides: true }))
  const second = edit(assignment(['02'], { label: '第二个群' }))
  const tree = canvasTree()
  const ordered = () => personaAssignments(tree, second.raw, bot.adapterId).map(r => r.group.id)
  tree.groups.reverse()
  assert.deepEqual(ordered(), [first.groupId, second.groupId])
  const a = tree.groups.find(g => g.id === first.groupId)
  const b = tree.groups.find(g => g.id === second.groupId)
  a.order = b.order + 1
  assert.deepEqual(ordered(), [second.groupId, first.groupId])
})

test('移入已有配置按目录排序，一次移动 50 份普通插件，保留原开关、ID 和其他组的实例', () => {
  const root = emptyTree()
  const tree = editTree(root, { type: 'add', parentId: root.rootId, label: '分流' })
  const modules = Array.from({ length: 100 }, (_, i) => 'studio/plugin-' + i)
  const keys = [...modules, 'hook', 'filter', 'llm', 'persona', 'chat', 'gateway']
  const initial = bindInstances(tree, keys.map(id => ({ id, uuid: randomUUID() })))
  const groupId = initial.groups[1].id
  const mods = keys.map(id => ({ id, kind: id === 'gateway' ? 'adapter' : 'plugin' }))
  initial.instances[0].enabled = false
  initial.instances.reverse()
  const rows = moveOptions(initial, mods, groupId)
  assert.equal(rows.length, 100)
  const ids = rows.slice(0, 50).map(r => r.row.id)
  const change = { type: 'moveInstances', groupId, ids }
  const moved = editTree(initial, change)
  const actual = moved.instances.filter(r => r.groupId === groupId).sort((a,b) => a.order - b.order)
  assert.deepEqual(actual.map(r => r.id), ids)
  assert.deepEqual(actual.map(r => r.enabled), rows.slice(0,50).map(r => r.row.enabled))
  assert.equal(moveOptions(moved, mods, groupId).length, 50)
  assert.equal(moveOptions(moved, mods, moved.rootId).length, 50)
  assert.throws(() => editTree(initial, change, new Set([ids.at(-1)])), /未保存/)
  assert.throws(() => editTree(initial, { ...change, ids: [...ids, ids[2]] }), /请选择/)
  assert.throws(() => editTree(initial, { ...change, ids: [...ids, initial.instances.find(i => i.moduleId === 'filter').id] }), /普通插件/)
  assert.throws(() => editTree(moved, change), /普通插件/)
  assert.ok(initial.instances.every(r => r.groupId === initial.rootId))
})
