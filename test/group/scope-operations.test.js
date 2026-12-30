import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { normalize } from '../../src/core/config/index.ts'
import { groupSettingsTool } from '../../packages/modules/chat-tools/group-settings.ts'

function fixture() {
  const scope = { platform: 'discord', botId: 'bridge' }
  const bot = { platform: scope.platform, id: scope.botId, selfId: 'me:a', status: 'online' }
  const owner = 'owner:01', admin = 'admin:02'
  const rootId = randomUUID(), groupId = randomUUID(), adapterId = randomUUID(), pluginId = randomUUID()
  const group = { id: groupId, parentId: rootId, enabled: true, label: '读书会' }
  const tree = {
    rootId, revision: 11, groups: [{ id: rootId, label: '根目录', parentId: null }, group],
    instances: [
      { id: adapterId, groupId: rootId, moduleId: 'bridge' },
      { id: pluginId, groupId: rootId, moduleId: 'game' },
      { id: randomUUID(), groupId: rootId, moduleId: 'memory' },
      { id: randomUUID(), groupId, moduleId: 'filter' },
      { id: randomUUID(), groupId, moduleId: 'vocabulary' },
    ],
  }
  const target = { adapterId, platform: scope.platform, selfId: bot.selfId, type: 'channel',
    channelId: 'A:0001', guildId: 'S:01' }
  const filters = { rule: { field: 'channel', op: 'in', value: [target] } }
  let allowed = true
  let online = true
  const changes = []
  const token = randomUUID()
  const api = {
    tree, filters, adapterUuid: () => adapterId, isAdapter: key => key === 'bridge',
    online: (p, id, self) => online && p === scope.platform && id === scope.botId && self === target.selfId,
    isCoreModule: () => false,
    edit: (change, rev) => {
      assert.equal(rev, tree.revision)
      changes.push(change)
      tree.revision++
      return { undo: change.type === 'undo' ? undefined : token }
    },
    change: (change, rev) => {
      assert.equal(rev, tree.revision)
      changes.push(change)
      return { revision: ++tree.revision }
    },
    undo: revision => revision === tree.revision && token,
  }
  const root = { config: normalize({ owners: [
    { ...scope, userId: owner, role: 5 }, { ...scope, userId: admin, role: 4 },
  ] }) }
  const env = { root, scopeControl: () => api, turnFromOwner: () => allowed }
  const build = (userId = admin, kind = 'private') => groupSettingsTool(env, {
    bot, chat: { kind, userId }, target: { ...scope, type: kind, id: userId }, sessionId: 'session',
  })
  const tool = build()
  const call = (action, args = {}) => tool.execute({ action, ...args })
  return { build, call, changes, owner, bot, admin, root, filters, group, tree, groupId, pluginId, adapterId,
    deny: () => { allowed = false }, disconnect: () => { online = false } }
}

test('同一工具保留旧接话设置，仅当前账号的四级及以上私聊能管理分组，换号或混合发起人失效', async () => {
  const { build, call, owner, admin, bot, deny, disconnect, changes } = fixture()
  assert.equal(build('stranger'), null)
  assert.equal(build(admin, 'group'), null)
  assert.equal((await build(owner).execute({ action: 'groups' })).ok, true)
  assert.match((await call('groups')).message, /读书会/)
  bot.selfId = 'another'
  assert.equal((await call('groups')).ok, false)
  bot.selfId = 'me:a'
  disconnect()
  assert.equal((await call('groups')).ok, false)
  deny()
  assert.equal((await call('create', { channel_ids: ['1'], label: '测试' })).ok, false)
  assert.equal(changes.length, 0)
})

test('仅操作简单会话范围，保留原始字符串、服务器与其他会话，撤销绑定发起人', async () => {
  const { build, call, groupId, owner, changes, filters, tree, group } = fixture()
  const params = { scope_id: groupId, kind: 'channel', channel_ids: ['0009', '讨论:02', '0009'], guild_id: 'S:02' }
  const plan = await call('assign', params)
  assert.ok(plan.preview && plan.confirm)
  assert.equal(changes.length, 0)
  const save = await call('assign', { ...params, confirm: plan.confirm })
  assert.equal(save.ok, true)
  assert.equal(save.changed, true)
  assert.deepEqual(changes[0].rule.value.map(r => [r.guildId, r.channelId]),
    [['S:01', 'A:0001'], ['S:02', '0009'], ['S:02', '讨论:02']])
  assert.equal(filters.rule.value.length, 1)
  const undo = { action: 'undo', confirm: save.undo }
  assert.equal((await build(owner).execute(undo)).ok, false)
  assert.equal((await call('undo', { confirm: save.undo })).changed, true)
  assert.equal((await call('undo', { confirm: save.undo })).ok, false)
  assert.equal((await call('assign', { ...params, channel_ids: ['A:0001'], guild_id: undefined })).ok, false)
  tree.groups.push({ id: randomUUID(), parentId: group.id, label: '子分组' })
  assert.equal((await call('assign', params)).ok, false)
  tree.groups.pop()
  group.parentId = randomUUID()
  assert.equal((await call('assign', params)).ok, false)
  group.parentId = tree.rootId
  filters.rule = { any: [filters.rule] }
  assert.equal((await call('assign', params)).ok, false)
  assert.equal(changes.length, 2)
})

test('移入普通插件或停用最后一个会话需确认，参数、版本和发起人变化后原预览不可用', async () => {
  const { build, call, owner, tree, groupId, pluginId, adapterId, changes } = fixture()
  const params = { instance_id: pluginId, scope_id: groupId }
  assert.equal((await call('move', { ...params, instance_id: adapterId })).ok, false)
  assert.equal((await call('move', { ...params, instance_id: tree.instances[2].id })).ok, false)
  const preview = await call('move', params)
  assert.ok(preview.preview && preview.confirm)
  assert.equal(changes.length, 0)
  const confirm = { ...params, confirm: preview.confirm }
  assert.equal((await build(owner).execute({ action: 'move', ...confirm })).ok, false)
  assert.equal((await call('enable', { scope_id: groupId, enabled: false, confirm: preview.confirm })).ok, false)
  tree.revision++
  assert.equal((await call('move', confirm)).ok, false)
  const valid = await call('move', params)
  assert.equal((await call('move', { ...params, confirm: valid.confirm })).changed, true)
  assert.deepEqual(changes[0], { type: 'move', groupId, id: pluginId })
  const remove = { scope_id: groupId, channel_ids: ['A:0001'], kind: 'channel', guild_id: 'S:01' }
  const last = await call('remove', remove)
  assert.match(last.message, /保留最后/)
  assert.equal((await call('remove', { ...remove, confirm: last.confirm })).changed, true)
  assert.deepEqual(changes[1], { type: 'update', id: groupId, enabled: false })
})

test('调试与显式预览都不写配置，参数不完整或用途混淆拒绝改动', async () => {
  const { call, root, changes } = fixture()
  const params = { label: '新组', channel_ids: ['007'] }
  assert.equal((await call('create', { ...params, preview: true })).changed, false)
  assert.equal((await call('create', { ...params, group_id: '8' })).ok, false)
  assert.equal((await call('create', { ...params, channel_ids: [] })).ok, false)
  assert.equal((await call('create', { ...params, channel_ids: [1] })).ok, false)
  assert.equal((await call('create', { ...params, guild_id: 'g' })).ok, false)
  root.config = { ...root.config, debug: true }
  const dry = await call('create', params)
  assert.ok(dry.preview && !dry.changed && !dry.confirm)
  assert.equal(changes.length, 0)
})
