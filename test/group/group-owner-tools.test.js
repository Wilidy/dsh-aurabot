import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { groupOwnerTools, levelFor, presetFor } from '../../src/chat/policy/rules/access.ts'
import { normalize, DEFAULTS } from '../../src/core/config/index.ts'
import { rulesText } from '../../src/persona/personas.ts'
import { readClientSource } from '../helpers/client-source.js'

import { hubSource } from '../helpers/hub-source.js'
const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8')
const GROUP = {
  kind: 'group',
  chatId: 'group:100200300#qq/adapter-onebot',
  groupId: '100200300',
  userId: '100200300',
}
const OTHER_GROUP = {
  kind: 'group',
  chatId: 'group:200300400#qq/adapter-onebot',
  groupId: '200300400',
}
const cfgWith = (group) =>
  normalize({
    owners: [{ platform: 'qq', userId: '10001' }],
    allow: { groups: ['100200300', '200300400'] },
    group,
  })

test('groupOwnerTools：默认仅管理员，群聊才有效，私聊一律 off', () => {
  assert.equal(groupOwnerTools(normalize({}), GROUP), 'owner')
  assert.equal(groupOwnerTools(cfgWith({ ownerTools: 'owner' }), GROUP), 'owner')
  assert.equal(groupOwnerTools(cfgWith({ ownerTools: 'members' }), GROUP), 'members')
  assert.equal(
    groupOwnerTools(cfgWith({ ownerTools: 'all' }), GROUP),
    'off',
    'all 模式已移除，写 all 一律按 off',
  )
  assert.equal(
    groupOwnerTools(cfgWith({ ownerTools: 'owner' }), { kind: 'private', userId: '10001' }),
    'off',
  )
  assert.equal(
    groupOwnerTools(cfgWith({ ownerTools: 'owner' }), { kind: 'system', system: 'autotelic' }),
    'off',
  )
})

test('群工具使用统一准入，旧工具群名单不再额外限制', () => {
  const cfg = cfgWith({ ownerTools: 'owner', ownerToolsGroups: ['100200300'] })
  assert.equal(groupOwnerTools(cfg, GROUP), 'owner')
  assert.equal(groupOwnerTools(cfg, OTHER_GROUP), 'owner')
  const all = cfgWith({ ownerTools: 'all', ownerToolsGroups: [] })
  assert.equal(groupOwnerTools(all, OTHER_GROUP), 'off', 'all 模式已移除')
})

test('levelFor：开了本机工具的群给 group-full，其余群仍旧 social', () => {
  assert.equal(levelFor(cfgWith({ ownerTools: 'owner' }), GROUP), 'group-full')
  assert.equal(levelFor(cfgWith({ ownerTools: 'all' }), GROUP), 'social', 'all 不再抬档')
  assert.equal(
    levelFor(normalize({ owners: [{ platform: 'qq', userId: '10001' }] }), GROUP),
    'group-full',
  )
  assert.equal(
    levelFor(normalize({ owners: [{ platform: 'qq', userId: '10001' }], ownerLevel: 'full' }), {
      kind: 'private',
      userId: '10001',
    }),
    'full',
  )
  assert.equal(
    levelFor(normalize({ owners: [{ platform: 'qq', userId: '10001' }], ownerLevel: 'full' }), {
      kind: 'private',
      userId: '20002',
    }),
    'social',
  )
})

test('presetFor：group-full 走专用 preset，不能落到 private', () => {
  assert.equal(presetFor('group-full', normalize({})), 'aurabot-group-owner')
  assert.equal(presetFor('social', normalize({})), 'aurabot-social')
  assert.equal(presetFor('full', normalize({ longTasks: false })), 'aurabot-private-long')
  assert.equal(presetFor('full', normalize({ longTasks: true })), 'aurabot-private-long')
})

test('配置归一化：默认仅管理员，非法值回落 off，旧工具群号不再写入配置', () => {
  assert.equal(DEFAULTS.group.ownerTools, 'owner')
  assert.equal(DEFAULTS.group.ownerToolsGroups, undefined)
  assert.equal(normalize({}).group.ownerTools, 'owner')
  assert.equal(normalize({ group: { ownerTools: 'owner' } }).group.ownerTools, 'owner')
  assert.equal(normalize({ group: { ownerTools: 'yes' } }).group.ownerTools, 'off')
  assert.equal(normalize({ group: { ownerTools: true } }).group.ownerTools, 'off')
  assert.equal(
    normalize({ group: { ownerTools: 'all' } }).group.ownerTools,
    'off',
    'all 模式必须归一到 off',
  )
  assert.deepEqual(
    normalize({ group: { ownerToolsGroups: '100200300, 200300400' } }).group.ownerToolsGroups,
    undefined,
  )
})

test('人格：授权群默认直接处理，旧策略不改变工具分配，普通群没有本机工具', () => {
  const base = normalize({ owners: [{ platform: 'qq', userId: '10001' }], ownerName: '主人' })
  const groupOwner = rulesText('group-owner', base)
  assert.match(groupOwner, /优先自己使用已授权工具/)
  assert.match(rulesText('group-owner', { ...base, taskStrategy: 'delegate' }), /优先自己使用已授权工具/)
  assert.match(groupOwner, /按发起人的实际授权/)
  assert.ok(groupOwner.includes('别把命令输出'), 'group-owner 要有群可见的收敛提示')
  assert.ok(!groupOwner.includes('你不能跑命令'), 'group-owner 不能再说自己没有工具')
  const social = rulesText('social', base)
  assert.ok(social.includes('你不能跑命令'), 'social 仍要明说没有工具')
})

test('接线契约：preset、人格变量、闸门、面板开关都在', () => {
  const yml = read('cordis.patch.yml')
  assert.ok(yml.includes('id: preset-aurabot-group-owner'), '缺 preset-aurabot-group-owner')
  assert.ok(yml.includes('id: aurabot-group-owner'), 'preset 的 id 要叫 aurabot-group-owner')
  assert.ok(yml.includes('{{aurabot_rules_group_owner}}'), 'preset 要挂 group-owner 的人格变量')
  assert.ok(/order: 62/.test(yml), 'order 62 与 social(61)/autotelic(63) 不能撞')

  const host = read('packages/app/environment.ts')
  assert.ok(
    host.includes("variable('aurabot_rules_group_owner'"),
    'host 没定义 aurabot_rules_group_owner',
  )
  assert.ok(host.includes("rulesText('group-owner'"), 'host 没把 group-owner 传给 rulesText')

  const hub = hubSource()
  assert.ok(
    hub.includes('applyGroupGate(key, turnSendersAllOwner(sessionId, st))'),
    'pushToSession 没按发言人开合',
  )
  assert.ok(hub.includes('const GROUP_GUEST_SAFE'), '非主人那一轮要有能力白名单')
  assert.ok(hub.includes('restrict({ allow })'), '闸门要用 allow 白名单收工具')
  assert.ok(hub.includes('knownGlobalNames(agent)'), '要按宿主真实工具名裁剪白名单')

  assert.ok(hub.includes('known global tools?\\s*[:：]'), '探测正则要匹配宿主原文格式')
  assert.ok(hub.includes('return null'), '问不出工具名时要能降级')
  assert.ok(!hub.includes('GROUP_TOOL_DENY'), 'deny 名单已废弃，别再引回来')
  const safeLine = /GROUP_GUEST_SAFE = \[([\s\S]*?)\]\r?\n/.exec(hub)
  assert.ok(safeLine, '没找到 GROUP_GUEST_SAFE 定义')
  const patterns = [...safeLine[1].matchAll(/\/((?:\\.|[^/\\])+)\//g)].map((m) => new RegExp(m[1]))
  assert.ok(patterns.length >= 5, '白名单正则没解析出来')
  const dangerous = [
    'bash',
    'read',
    'write',
    'edit',
    'glob',
    'grep',
    'read_image',
    'web_fetch',
    'spawn_teammate',
    'team_task_create',
    'team_task_update',
    'create_skill',
    'working_directory',
    'remote_upload_file',
    'remote_read_session',
    'job_kill',
    'schedule_create',
    'mcp__fastctx__run',
    'mcp__fastctx__run_background',
    'mcp__fastctx__replace',
    'mcp__fastctx__inspect_local_file',
  ]
  for (const bad of dangerous)
    assert.ok(!patterns.some((re) => re.test(bad)), `白名单不能匹配 ${bad}`)

  for (const ok of [
    'todo_write',
    'ask_user_question',
    'recall_memory',
    'web_search',
    'mcp__AkashaTerminal_mihoyoAll__akasha_search',
  ]) {
    assert.ok(
      patterns.some((re) => re.test(ok)),
      `白名单应当留下 ${ok}`,
    )
  }
  assert.ok(hub.includes("level === 'group-full'"), 'mount 没给 group-full 登记闸门')

  const client = readClientSource()
  assert.ok(client.includes("f.choices('group.ownerTools'"), '面板缺 group.ownerTools 选择')
  assert.ok(!/group\.ownerTools'[^)]*value: 'all'/.test(client), '面板不得再提供 all 档')
  assert.ok(!client.includes("f.list('group.ownerToolsGroups'"))
})

test('闸门：群里非主人说话时本机工具被收走', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.AURABOT_WORKSPACE = mkdtempSync(join(tmpdir(), 'aurabot-group-gate-'))
  const { createFakeDsh } = await import('../helpers/fake-dsh.js')
  const { createHub } = await import('../helpers/hub.js')

  const OWNER = '10001'
  const OTHER = '20002'
  const G = '100200300'
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    allow: { groups: [G] },
    longTasks: false,
    group: { ownerTools: 'owner' },
  })
  const fake = createFakeDsh({ brain: () => '好' })
  const log = { info() {}, warn() {}, debug() {}, error() {} }
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log,
    onebot: { call: async () => ({}) },
    buildTools: () => [],
  })
  const chat = {
    kind: 'group',
    chatId: `group:${G}#qq/adapter-onebot`,
    groupId: G,
    userId: OTHER,
    nickname: '别人',
  }

  await hub.pushToSession(chat, [{ type: 'text', text: '跑个 pwd' }], OTHER, {
    queryText: '跑个 pwd',
  })
  const agent = fake.agents.get([...fake.agents.keys()].pop())
  assert.ok(agent, '群会话没建起来')
  assert.ok(agent.guestLocked > 0, '非主人那一轮必须把全局工具整层收走（allow: []）')

  const sid = [...fake.agents.keys()].pop()
  hub.simulateTurn(sid, [OWNER])
  assert.equal(hub.turnSendersAllOwner(sid), true, '全是主人时应当放开')
  hub.simulateTurn(sid, [OWNER, OTHER])
  assert.equal(hub.turnSendersAllOwner(sid), false, '掺了别人就要收紧')
  hub.simulateTurn(sid, [OTHER])
  assert.equal(hub.turnSendersAllOwner(sid), false, '只有别人时收紧')
})

test('工具闸：新会话第一条消息就按说话人判定（首轮不再被锁成「不是主人」）', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.AURABOT_WORKSPACE = mkdtempSync(join(tmpdir(), 'aurabot-group-tools-first-'))
  const { createFakeDsh } = await import('../helpers/fake-dsh.js')
  const { createHub } = await import('../helpers/hub.js')

  const OWNER = '10001'
  const OTHER = '30003'
  const G = '100200300'
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    allow: { groups: [G] },
    longTasks: false,
    group: { ownerTools: 'owner' },
  })
  const chat = {
    kind: 'group',
    chatId: `group:${G}#qq/adapter-onebot`,
    groupId: G,
    userId: OWNER,
    nickname: '主人',
  }
  const build = () => {
    const fake = createFakeDsh({ brain: () => '好' })
    const log = { info() {}, warn() {}, debug() {}, error() {} }
    const hub = createHub({
      dsh: fake.ctx,
      getConfig: () => cfg,
      log,
      onebot: { call: async () => ({}) },
      buildTools: () => [],
    })
    return { fake, hub }
  }

  const first = build()
  await first.hub.pushToSession(chat, [{ type: 'text', text: 'pwd' }], OWNER, { queryText: 'pwd' })
  assert.equal(
    first.fake.agents.get([...first.fake.agents.keys()].pop())?.guestLocked,
    1,
    '主会话始终限制原生工具',
  )

  const second = build()
  await second.hub.pushToSession(
    { ...chat, userId: OTHER, nickname: '路人' },
    [{ type: 'text', text: 'pwd' }],
    OTHER,
    { queryText: 'pwd' },
  )
  assert.equal(
    second.fake.agents.get([...second.fake.agents.keys()].pop())?.guestLocked,
    2,
    '陌生人另加群访客限制',
  )
})
