import { groupScene } from '../helpers/group-scene.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  groupSettingsTool,
  planGroupSettings,
} from '../../packages/modules/chat-tools/group-settings.ts'
import { normalize } from '../../src/core/config/index.ts'
import { DEFAULT_GROUP_POLICY, decideGroupReply, policyFor } from '../../src/chat/policy/rules/group.ts'
import { chatSettingsKey, roomSettings } from '../../src/chat/policy/room-settings.ts'
import { runBuiltin } from '../helpers/community-command-functions.js'
import { hostCtx } from '../helpers/chat-facade.js'
import { receivesGroupMemory, privacyScope } from '../../src/chat/memory-sharing.ts'

const OWNER = '10000001',
  OTHER = '10000002',
  G = '30000003',
  H = '40000004'
const chat = { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }
const target = { platform: 'qq', botId: 'adapter-onebot', type: 'private', id: OWNER }
const key = chatSettingsKey({ ...target, type: 'group', id: G })
function setup(patch = {}, { allOwner = true, beforeSave, failSave = false } = {}) {
  let cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    enabled: true,
    inboundAccess: { groups: [{ platform: target.platform, botId: target.botId, id: G }] },
    allow: { groups: [G] },
    ...patch,
  })
  let saves = 0
  const warnings = []
  const mutes = { until: () => undefined }
  const bot = { getGuildList: async () => [] }
  const api = {
    root: {
      get config() {
        return cfg
      },
      update(fn) {
        if (failSave) throw new Error('EACCES /home/private/secret-config.json\n at internal.js:12')
        if (beforeSave) cfg = normalize(beforeSave(cfg))
        cfg = normalize(fn(cfg))
        saves++
      },
    },
    ...hostCtx({ mutes: { until: (room) => mutes.until(room) } }),
    turnFromOwner: () => allOwner,
    logger: { warn: (...args) => warnings.push(args) },
  }
  const build = (c) => groupSettingsTool(api, { chat: c, sessionId: 's', bot, target })
  return {
    api,
    bot,
    mutes,
    build,
    tool: build(chat),
    cfg: () => cfg,
    saves: () => saves,
    set: (patch) => {
      cfg = normalize({ ...cfg, ...patch })
    },
    warnings,
  }
}
const call = (s, args = {}) => s.tool.execute({ action: 'set', group_id: G, ...args })
const read = (s) => call(s, { action: 'get' })

test('停用或移除记忆插件后，群设置与跨群回忆同步关闭', async () => {
  const s = setup({ canvasInitialized: true, canvasPluginPresetsV3: true,
    modules: { memory: { enabled: true } }, memory: { enabled: true, sharing: 'owner' } })
  assert.equal(receivesGroupMemory(s.cfg(), chat.chatId), true)
  const active = privacyScope(s.cfg())
  for (const modules of [{ memory: { enabled: false } }, { memory: { removed: true } }, {}]) {
    s.set({ modules })
    const { state } = await read(s)
    assert.equal(state.memory_enabled, false)
    assert.equal(state.memory_scope, 'none')
    assert.equal(receivesGroupMemory(s.cfg(), chat.chatId), false)
    assert.notEqual(privacyScope(s.cfg()), active)
  }
})

test('只挂主人私聊；名单权限 all 也不开放给别人或群，旧 off 不再关闭主人管理', () => {
  const s = setup({ whitelistLevel: 'all' })
  assert.ok(s.tool)
  for (const c of [
    { kind: 'private', userId: OTHER },
    { kind: 'group', userId: OWNER },
    { kind: 'system', userId: OWNER },
  ]) {
    assert.equal(s.build(c), null)
  }
  assert.ok(setup({ whitelistLevel: 'off' }).tool)
  assert.equal(setup({ owners: [{ platform: 'qq', userId: '' }] }).tool, null)
})
test('执行时复查主人、名单权限与本轮来源，不依赖已经挂好的工具', async () => {
  for (const patch of [
    { owners: [{ platform: 'qq', userId: String(OTHER) }] },
  ]) {
    const s = setup()
    s.set(patch)
    assert.equal((await call(s, { engaged: true })).ok, false)
    assert.equal((await read(s)).ok, false)
    assert.equal(s.saves(), 0)
  }
  const s = setup({}, { allOwner: false })
  assert.equal((await call(s, { engaged: true })).ok, false)
  assert.equal(s.saves(), 0)
})
test('查看不写配置、不返回私密字段；只开放固定参数', async () => {
  const s = setup({ onebot: { httpToken: 'test-private-token' } })
  const r = await read(s)
  assert.equal(r.ok, true)
  assert.equal(r.state.group_id, G)
  assert.equal(s.saves(), 0)
  assert.equal(JSON.stringify(r).includes('test-private-token'), false)
  assert.equal(s.tool.parameters.additionalProperties, false)
  assert.deepEqual(s.tool.parameters.properties.action.enum, ['list', 'get', 'set', 'reset'])
})
test('严格拒绝错误类型、多个群号、非法 ID、额外参数和混合 get/reset，整次不改', async () => {
  const s = setup(),
    before = structuredClone(s.cfg())
  for (const args of [
    {},
    { engaged: 'false' },
    { proactive: null },
    { passive_memory: 0 },
    { engaged: true, group_id: '30000003,40000004' },
    { engaged: true, group_id: '坏|号' },
    { engaged: true, group_id: '30000003 40000004' },
    { engaged: true, group_id: 30000003 },
    { engaged: true, group_id: '' },
    { engaged: true, group_id: 'g/../30000003' },
    { action: 'delete', engaged: true },
    { action: 'get', engaged: true },
    { action: 'reset', passive_memory: true },
    { engaged: true, owners: [{ platform: 'qq', userId: String(OTHER) }] },
    { engaged: true, passive_memory: 'false' },
  ]) {
    assert.equal((await call(s, args)).ok, false, JSON.stringify(args))
    assert.deepEqual(s.cfg(), before)
  }
  assert.equal(s.saves(), 0)
})
test('只改指定群指定开关，保留概率、其它限制、其它群及白名单；同样请求幂等', async () => {
  const s = setup({
    chatRooms: { [key]: { group: { cooldownSec: 93, interjectChance: 0.22 } } },
    group: { overrides: { [H]: { engagedEnabled: false } } },
  })
  const before = structuredClone(s.cfg())
  let r = await call(s, { proactive: false, engaged: true })
  assert.equal(r.ok, true)
  assert.equal(r.changed, true)
  assert.deepEqual(s.cfg().chatRooms[key].group, {
    cooldownSec: 93,
    interjectChance: 0.22,
    proactiveEnabled: false,
    engagedEnabled: true,
  })
  assert.deepEqual(s.cfg().group.overrides[H], before.group.overrides[H])
  assert.deepEqual(s.cfg().allow, before.allow)
  r = await call(s, { proactive: false, engaged: true })
  assert.equal(r.changed, false)
  assert.equal(s.saves(), 1)
})
test('群命令和工具使用同一份设置，quiet 后单独打开窗口立刻有效', async () => {
  const s = setup()
  await runBuiltin(
    'quiet',
    '',
    { kind: 'group', groupId: G, chatId: 'group:' + G + '#qq/' + target.botId },
    { getConfig: s.cfg, setConfig: (next) => s.set(next), commands: () => [] },
  )
  let r = await read(s)
  assert.equal(r.state.engaged, false)
  r = await call(s, { engaged: true })
  assert.equal(r.state.proactive, false)
  assert.equal(r.state.engaged, true)
  const { group } = roomSettings(s.cfg(), key)
  const policy = policyFor(group, group.overrides, G)
  assert.equal(
    decideGroupReply({
      policy,
      now: 10000,
      hour: 12,
      scene: groupScene({ text: '我也喜欢' }, ['甲']),
    }).mode,
    'engaged',
  )
})
test('开启主动插话时恢复零概率，并保留未指定的旧式窗口行为', async () => {
  for (const globalChance of [0, 0.25]) {
    const s = setup({
      group: { interjectChance: globalChance, overrides: { [G]: { interjectChance: 0 } } },
    })
    assert.equal((await read(s)).state.engaged, false)
    const r = await call(s, { proactive: true })
    assert.equal(r.state.proactive, true)
    assert.equal(r.state.engaged, false)
    assert.equal(r.state.interject_chance, globalChance || DEFAULT_GROUP_POLICY.interjectChance)
    assert.equal(s.cfg().group.interjectChance, globalChance)
  }
  const s = setup({ group: { interjectChance: 0 } })
  const r = await call(s, { proactive: true, engaged: true })
  assert.equal(r.state.engaged, true)
})
test('reset 对齐 /normal，只恢复群覆盖，不删除其它群，不恢复旧名单', async () => {
  const s = setup({
    chatRooms: {
      [key]: { group: { engagedEnabled: true, cooldownSec: 99 }, chat: { bubbleMinMs: 400 } },
    },
    group: { overrides: { [H]: { proactiveEnabled: false } } },
    memory: { passiveGroups: [G] },
  })
  let r = await call(s, { action: 'reset' })
  assert.equal(r.changed, true)
  assert.deepEqual(s.cfg().chatRooms[key], { chat: { bubbleMinMs: 400 } })
  assert.ok(s.cfg().group.overrides[H])
  assert.equal(structuredClone(s.cfg()).memory.passiveGroups, undefined)
  assert.equal(r.state.overrides.engaged, null)
  r = await call(s, { action: 'reset' })
  assert.equal(r.changed, false)
  assert.equal(s.saves(), 1)
})
test('旧名单字段和接话设置一起提交时拒绝整次请求', async () => {
  const s = setup({ memory: { enabled: false, passiveGroups: [G] } })
  const before = structuredClone(s.cfg())
  for (const value of [true, false]) {
    const r = await call(s, { group_id: H, engaged: true, passive_memory: value })
    assert.equal(r.ok, false)
    assert.deepEqual(s.cfg(), before)
  }
  assert.equal(s.saves(), 0)
})
test('debug 只预览，不保存；查看仍返回当前真实状态', async () => {
  for (const patch of [{ debug: true }]) {
    const s = setup(patch),
      before = structuredClone(s.cfg())
    const r = await call(s, { proactive: false })
    assert.equal(r.preview, true)
    assert.equal(r.changed, false)
    assert.match(r.message, /未保存/)
    assert.deepEqual(s.cfg(), before)
    assert.equal(s.saves(), 0)
    assert.equal((await read(s)).state.passive_memory, undefined)
  }
})
test('保存时在最新配置上规划，保留同时改的其它项', async () => {
  const s = setup(
    {},
    {
      beforeSave: (cur) => ({
        ...cur,
        group: {
          ...cur.group,
          overrides: { [G]: { cooldownSec: 99 }, [H]: { engagedEnabled: false } },
        },
        memory: { ...cur.memory, enabled: false },
      }),
    },
  )
  await call(s, { engaged: true })
  assert.equal(s.cfg().group.overrides[G].cooldownSec, 99)
  assert.ok(s.cfg().group.overrides[H])
  assert.equal(s.cfg().memory.enabled, false)
})
test('写入边界再次复核权限与调试，发生变化就拒绝', async () => {
  for (const patch of [
    { owners: [{ platform: 'qq', userId: String(OTHER) }] },
    { debug: true },
  ]) {
    const s = setup({}, { beforeSave: (cur) => ({ ...cur, ...patch }) })
    assert.equal((await call(s, { engaged: true })).ok, false)
    assert.equal(s.saves(), 0)
    assert.equal(s.cfg().group.overrides[G], undefined)
  }
})
test('保存异常不会把堆栈、宿主路径或密钥回到工具结果', async () => {
  const s = setup({}, { failSave: true })
  const r = await call(s, { engaged: true })
  assert.equal(r.ok, false)
  assert.match(r.message, /保存未确认/)
  assert.doesNotMatch(JSON.stringify(r), /home|secret|internal|EACCES/)
  assert.equal(s.warnings.length, 1)
})
test('规划器不修改输入对象', () => {
  const cfg = normalize({}),
    before = structuredClone(cfg)
  const plan = planGroupSettings(
    cfg,
    { action: 'set', group_id: G, proactive: false },
    target.platform,
  )
  assert.equal(plan.ok, true)
  assert.deepEqual(cfg, before)
})

test('查询把保存的设置和暂停、试运行、零上限区分开，恢复默认不解除暂停', async () => {
  const s = setup({
    chatRooms: { [key]: { group: { engagedEnabled: true } } },
    group: { maxPerHour: 0, engagedMax: 0 },
  })
  s.mutes.until = () => 0
  let r = await read(s)
  assert.equal(r.state.reply_paused, true)
  assert.equal(r.state.follows_defaults, false)
  assert.match(r.message, /这个群已暂停聊天/)
  assert.match(r.message, /每小时插话上限为 0/)
  assert.match(r.message, /连续接话次数为 0/)
  r = await call(s, { action: 'reset' })
  assert.equal(r.state.follows_defaults, true)
  assert.equal(r.state.reply_paused, true)
  assert.match(r.message, /已恢复跟随全局。/)
  s.mutes.until = () => Date.now() - 1000
  assert.equal(
    (await read(s)).state.reply_paused,
    false,
    '过期暂停不误报，也不调用会写文件的 muted',
  )
  s.set({ enabled: false })
  assert.match((await read(s)).message, /总开关已关闭，不会回复/)
  s.set({ enabled: true, debug: true })
  assert.match((await read(s)).message, /调试模式：不发消息/)
})
test('错误回执提供操作指导，不暴露接口字段名', async () => {
  const s = setup()
  for (const args of [{ action: 'unknown' }, { engaged: 'false' }, { extra: true }]) {
    const r = await call(s, args)
    assert.equal(r.ok, false)
    assert.doesNotMatch(r.message, /group_id|action|true|false|reset|set| get /)
    assert.match(r.message, /未修改设置/)
  }
})

test('一次查询给出完整群设置，区分白名单、发言开关、概率、窗口和记忆', async () => {
  const s = setup({
    group: {
      proactiveEnabled: false,
      engagedEnabled: true,
      interjectChance: 0.25,
      maxPerHour: 4,
      cooldownSec: 90,
      engagedMax: 3,
      quietHours: [0, 0],
    },
    memory: { enabled: true, passiveGroups: [H] },
  })
  let r = await read(s)
  assert.equal(r.state.chat_whitelisted, true)
  assert.equal(r.state.can_reply_by_settings, true)
  assert.equal(r.state.proactive, false)
  assert.equal(r.state.engaged, true)
  assert.equal(r.state.interject_chance, 0.25)
  assert.equal(r.state.proactive_max_per_hour, 4)
  assert.equal(r.state.engaged_max, 3)
  assert.equal(r.state.memory_enabled, true)
  assert.equal(r.state.memory_scope, 'whitelist')
  assert.equal(r.state.passive_memory, undefined)
  for (const label of [
    '聊天白名单：在',
    '被叫到时：按原规则回复',
    '主动加入话题：关',
    '基础概率 25%',
    '窗口内接话：开',
    '记忆开关：开',
    '静默时段：未设置',
  ])
    assert.ok(r.message.includes(label), label)
  r = await call(s, { action: 'get', group_id: H })
  assert.equal(r.state.can_reply_by_settings, false)
  assert.equal(r.state.memory_scope, 'none')
  assert.equal(r.state.passive_memory, undefined)
  assert.match(r.message, /聊天白名单：不在/)
  assert.match(r.message, /未放行此群/)
  assert.equal(s.saves(), 0)
})

test('全群总览含非白名单群，不改配置，分页明确且不遗漏', async () => {
  const s = setup({ memory: { passiveGroups: [H] } })
  const joined = Array.from({ length: 23 }, (_, n) => ({
    group_id: 30000000 + n,
    group_name: '测试群 ' + n,
  }))
  joined.push({ group_id: Number(H), group_name: '旁听群' })
  const actions = []
  s.bot.getGuildList = async () => {
    actions.push('list')
    return [...joined].reverse().map((g) => ({ id: String(g.group_id), name: g.group_name }))
  }
  const before = structuredClone(s.cfg())
  const first = await s.tool.execute({ action: 'list' })
  assert.equal(first.ok, true)
  assert.equal(first.total, 24)
  assert.equal(first.groups.length, 20)
  assert.equal(first.complete, false)
  assert.equal(first.next_offset, 20)
  assert.match(first.message, /还有未列出的群/)
  assert.equal(first.groups.find((g) => g.group_id === G).chat_whitelisted, true)
  assert.equal(first.groups[0].chat_whitelisted, false)
  assert.match(
    s.tool.output.render({ action: 'list' }, first)[0].text,
    /offset 填 20/,
    '模型实际读到的文本必须包含下一页参数',
  )
  const last = await s.tool.execute({ action: 'list', offset: first.next_offset })
  assert.equal(last.groups.length, 4)
  assert.equal(last.complete, true)
  assert.equal(last.next_offset, null)
  assert.equal(last.groups.find((g) => g.group_id === H).memory_scope, 'none')
  assert.equal(new Set([...first.groups, ...last.groups].map((g) => g.group_id)).size, 24)
  assert.deepEqual(actions, ['list', 'list'])
  assert.deepEqual(s.cfg(), before)
  assert.equal(s.saves(), 0)
})
test('全群查询保留平台原始 ID 和前导零', async () => {
  const s = setup()
  const ids = ['群30000003', 'g/30000003', '7', '07', '-10012345678901', 'team:design']
  s.bot.getGuildList = async () => ids.map((id) => ({ id }))
  const result = await s.tool.execute({ action: 'list' })
  assert.equal(result.ok, true)
  assert.deepEqual(new Set(result.groups.map((g) => g.group_id)), new Set(ids))
})

test('全群只读，不接受批量修改、群号 all 或不正确的分页参数', async () => {
  const s = setup()
  let calls = 0
  s.bot.getGuildList = async () => {
    calls++
    return []
  }
  for (const args of [
    { action: 'list', proactive: false },
    { action: 'list', group_id: 'all' },
    { action: 'list', offset: -1 },
    { action: 'list', offset: '20' },
    { action: 'list', offset: 0.5 },
    { action: 'set', group_id: 'all', engaged: false },
    { action: 'get' },
    { action: 'get', group_id: G, offset: 0 },
  ]) {
    assert.equal((await s.tool.execute(args)).ok, false)
  }
  assert.equal(calls, 0)
  assert.equal(s.saves(), 0)
  const r = await s.tool.execute({ action: 'list' })
  assert.equal(r.total, 0)
  assert.equal(r.complete, true)
  assert.match(r.message, /没有加入任何群/)
})
test('取群列表失败不冒充全群结果、不泄露路径；等待期间撤销权限也不返回列表', async () => {
  const s = setup()
  s.bot.getGuildList = async () => {
    throw new Error('/home/private/config secret')
  }
  let r = await s.tool.execute({ action: 'list' })
  assert.equal(r.ok, false)
  assert.match(r.message, /未完成全群查询/)
  assert.doesNotMatch(r.message, /home|secret/)
  assert.equal(r.groups, undefined)
  s.bot.getGuildList = async () => [{ id: 'bad/../id' }]
  assert.equal((await s.tool.execute({ action: 'list' })).ok, false)
  s.bot.getGuildList = async () => {
    s.set({ owners: [] })
    return [{ id: G }]
  }
  r = await s.tool.execute({ action: 'list' })
  assert.equal(r.ok, false)
  assert.equal(r.groups, undefined)
  assert.equal(s.saves(), 0)
})

test('模式已移除，工具既不能修改也不会返回旧字段', async () => {
  const s = setup()
  for (const mode of ['off', 'chat', 'modules']) {
    assert.equal((await call(s, { mode })).ok, false)
  }
  assert.equal(s.saves(), 0)
  assert.equal((await read(s)).state.response_mode, undefined)
  s.bot.getGuildList = async () => [{ id: G, name: '测试' }]
  const r = await s.tool.execute({ action: 'list' })
  assert.equal(r.groups[0].response_mode, undefined)
  assert.doesNotMatch(r.message, /仅模块|旁听/)
})
