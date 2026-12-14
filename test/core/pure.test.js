import { groupScene } from '../helpers/group-scene.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseReply, stripMarkdown, bubbleDelay } from '../../src/chat/reply/index.ts'
import {
  decideGroupReply,
  engagedHint,
  policyFor,
  inQuietHours,
  DEFAULT_GROUP_POLICY,
} from '../../src/chat/policy/rules/group.ts'
import {
  parseMessageEvent,
  isStickerSegment,
} from '../../packages/adapters/qq/onebot-v11/src/message/parse.ts'
import { stickerSizeOk, imageSize } from '../../src/core/message/media/inspect.ts'
import { checkAllowed, levelFor, presetFor, isOwner } from '../../src/chat/policy/rules/access.ts'
import { redact, registerSecret } from '../../src/core/support/log/redact.ts'

test('parseReply 拆 ||| 成多条', () => {
  const r = parseReply('在呢|||刚睡醒 嗯…|||你呢')
  assert.equal(r.silent, false)
  assert.deepEqual(
    r.items.map((x) => x.value),
    ['在呢', '刚睡醒 嗯…', '你呢'],
  )
})

test('parseReply 识别语音和表情标记', () => {
  const r = parseReply('哼 谁要你夸 <sticker:卖萌>|||<voice>晚安啦</voice>')
  assert.deepEqual(r.items, [
    { kind: 'text', value: '哼 谁要你夸' },
    { kind: 'sticker', value: '卖萌' },
    { kind: 'voice', value: '晚安啦' },
  ])
  const r2 = parseReply('好耶<sticker:开心></sticker>')
  assert.deepEqual(
    r2.items.map((x) => x.kind),
    ['text', 'sticker'],
  )
})

test('中文参数标签 <参数 name="sticker"> 也转成真表情，不原样发出', () => {
  const r = parseReply('<参数 name="sticker">N05_刷刷<参数>')
  assert.deepEqual(r.items, [{ kind: 'sticker', value: 'N05_刷刷' }])
  const v = parseReply('<参数 name="voice">晚安啦<参数>')
  assert.deepEqual(v.items, [{ kind: 'voice', value: '晚安啦' }])
})

test('parseReply 沉默与空', () => {
  assert.equal(parseReply('[沉默]').silent, true)
  assert.equal(parseReply('   ').silent, true)
  assert.equal(parseReply('|||').silent, true)
})

test('stripMarkdown 洗掉 Markdown', () => {
  assert.equal(stripMarkdown('**好耶** `x` \n# 标题\n- 列表'), '好耶 x\n标题\n列表')
})

test('bubbleDelay 按下一条长短停顿', () => {
  assert.equal(
    bubbleDelay('嗯', () => 0),
    560,
  )
  assert.ok(
    bubbleDelay('这是一句比较长的话，要打好一会儿才打得完呢', () => 0) > bubbleDelay('嗯', () => 0),
  )
  assert.ok(bubbleDelay('x'.repeat(500), () => 1) <= 4500 * 1.3)
})

test('回复按行拆成多条气泡；列表、代码、长文不拆；最多 5 条', () => {
  const NL = String.fromCharCode(10)
  assert.deepEqual(
    parseReply(['白米饭！必须是白米饭', '别的都能省 饭不能省'].join(NL)).items.map((x) => x.value),
    ['白米饭！必须是白米饭', '别的都能省 饭不能省'],
  )
  assert.equal(parseReply(['1. 打开设置', '2. 点插件', '3. 保存'].join(NL)).items.length, 1)
  const seven = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].join(NL)
  assert.equal(parseReply(seven).items.length, 5)
  assert.equal(parseReply(seven).items[4].value, ['e', 'f', 'g'].join(NL))
})

const now = 10_000_000
function policyDecision(scene, overrides = {}) {
  return decideGroupReply({
    policy: DEFAULT_GROUP_POLICY, scene, now, hour: 12, recentCount: 3, rand: () => 0.01,
    ...overrides,
  })
}

test('群聊：被叫到和引用优先于概率、普通静默时段与短时发言刹车', () => {
  const burst = Array(8).fill(now - 1000)
  for (const scene of [groupScene({ called: true }), groupScene({ replyId: 'reply', quotedBot: true }, ['甲'])]) {
    assert.equal(policyDecision(scene, { hour: 3, botReplyTimes: burst, rand: () => 1 }).mode, 'must')
  }
  assert.equal(policyDecision(groupScene(), { botReplyTimes: burst }).reply, false)
})

test('群聊：明确叫到仍受每小时限额约束、主人例外、过期计数排除', () => {
  const scene = groupScene({ called: true })
  const policy = policyFor({ mustMaxPerHour: 3 }, {}, 1)
  const capped = { policy, mustTimes: [now - 1000, now - 2000, now - 3000] }
  assert.equal(policyDecision(scene, capped).reply, false)
  assert.equal(policyDecision(scene, { ...capped, fromOwner: true }).mode, 'must')
  assert.equal(policyDecision(scene, { policy, mustTimes: [now - 3600_000] }).mode, 'must')
  assert.equal(policyDecision(scene, { ...capped, policy: { ...policy, mustMaxPerHour: 0 } }).mode, 'must')
})

test('群聊：普通消息进入旁听预算，按概率、冷却、上限、静默和活跃度查看', () => {
  const publicMessage = groupScene({ text: '没有兴趣词也可以开口' })
  assert.equal(policyDecision(publicMessage).mode, 'interject')
  for (const limited of [
    { rand: () => 0.7 }, { interjectTimes: [now - 30000] },
    { interjectTimes: Array(12).fill(now - 200000) }, { hour: 3 }, { recentCount: 1 },
  ]) assert.equal(policyDecision(publicMessage, limited).reply, false)
})

test('冷群中紧随小绘的旁观评价可进入判断；明确在找别人时不抢答', () => {
  const reply = groupScene({ uid: '乙', text: '竟然还是联网的' }, ['甲'])
  assert.equal(reply.anchored, true)
  assert.equal(policyDecision(reply, { rand: () => 1, recentCount: 1 }).reply, true)
  const elsewhere = groupScene({ text: '人呢', atIds: ['丙'] }, ['甲'])
  assert.equal(policyDecision(elsewhere).reply, false)
  assert.equal(policyDecision(groupScene({ text: '人呢' }, ['甲'])).mode, 'engaged')
})

test('群聊：按群覆盖策略', () => {
  const policy = policyFor({ interjectChance: 0.05 }, { 123: { interjectChance: 0 } }, '123')
  assert.equal(policy.interjectChance, 0)
  assert.equal(policyDecision(groupScene(), { policy }).reply, false)
  assert.equal(policyFor({}, {}, 1).cooldownSec, DEFAULT_GROUP_POLICY.cooldownSec)
})

test('inQuietHours 跨零点', () => {
  assert.equal(inQuietHours(23, [23, 9]), true)
  assert.equal(inQuietHours(5, [23, 9]), true)
  assert.equal(inQuietHours(12, [23, 9]), false)
  assert.equal(inQuietHours(2, [1, 8]), true)
})

const SELF = '20000002'

test('parseMessageEvent：@、引用、图片、表情包、语音', () => {
  const e = {
    post_type: 'message',
    message_type: 'group',
    group_id: 555,
    user_id: 777,
    message_id: 42,
    self_id: SELF,
    sender: { nickname: '小明', card: '明明', role: 'member' },
    message: [
      { type: 'reply', data: { id: '41' } },
      { type: 'at', data: { qq: SELF } },
      { type: 'text', data: { text: ' 看这个' } },
      { type: 'image', data: { url: 'http://x/a.jpg', sub_type: 0 } },
      { type: 'mface', data: { emoji_id: 'abc', summary: '[开心]', url: 'http://x/b.gif' } },
      { type: 'image', data: { url: 'http://x/c.gif', sub_type: 1 } },
    ],
  }
  const m = parseMessageEvent(e, SELF)
  assert.equal(m.kind, 'group')
  assert.equal(m.chatId, 'group:555')
  assert.equal(m.nickname, '明明')
  assert.equal(m.mentioned, true)
  assert.equal(m.replyId, '41')
  assert.equal(m.images.length, 1)
  assert.equal(m.stickers.length, 2)
  assert.match(m.text, /看这个/)
})

test('isStickerSegment：普通照片不算表情', () => {
  assert.equal(isStickerSegment({ type: 'image', data: { sub_type: 0, url: 'x' } }), false)
  assert.equal(isStickerSegment({ type: 'image', data: { sub_type: '1' } }), true)
  assert.equal(isStickerSegment({ type: 'image', data: { emoji_id: 'e' } }), true)
  assert.equal(isStickerSegment({ type: 'mface', data: {} }), true)
})

test('stickerSizeOk 尺寸兜底', () => {
  assert.equal(stickerSizeOk({ width: 240, height: 240, bytes: 50_000 }), true)
  assert.equal(stickerSizeOk({ width: 1080, height: 1080, bytes: 50_000 }), false)
  assert.equal(stickerSizeOk({ width: 300, height: 100, bytes: 50_000 }), false)
  assert.equal(stickerSizeOk({ width: 240, height: 240, bytes: 2_000_000 }), true, '大小不限')
})

test('imageSize 读 PNG 宽高', () => {
  const png = Buffer.alloc(24)
  png[0] = 0x89
  png[1] = 0x50
  png.writeUInt32BE(200, 16)
  png.writeUInt32BE(180, 20)
  assert.deepEqual(imageSize(png), { width: 200, height: 180 })
})

const cfg = {
  owners: [{ platform: 'qq', userId: '10000001' }],
  ownerLevel: 'full',
  allow: { private: ['10000001'], groups: ['555'] },
}

test('白名单', () => {
  const cfg = {
    inboundAccess: {
      limitGroups: true,
      limitPrivate: true,
      groups: [{ platform: '*', id: '555' }],
      privateUsers: [{ platform: '*', id: '10000001' }],
      blockedUsers: [],
    },
  }
  assert.equal(checkAllowed(cfg, { kind: 'private', userId: '10000001' }).allowed, true)
  assert.equal(checkAllowed(cfg, { kind: 'private', userId: '999' }).allowed, false)
  assert.equal(checkAllowed(cfg, { kind: 'group', groupId: '555', userId: '1' }).allowed, true)
  assert.equal(checkAllowed(cfg, { kind: 'group', groupId: '556', userId: '1' }).allowed, false)
})

test('权限档位：主人私聊完整，群聊永远受限', () => {
  assert.equal(levelFor(cfg, { kind: 'private', userId: '10000001' }), 'full')
  assert.equal(
    levelFor({ ...cfg, ownerLevel: 'chat' }, { kind: 'private', userId: '10000001' }),
    'chat',
  )
  assert.equal(levelFor(cfg, { kind: 'group', userId: '10000001' }), 'social')
  assert.equal(presetFor('full'), 'aurabot-private')
  assert.equal(presetFor('full', { longTasks: true }), 'aurabot-private-long')
  assert.equal(presetFor('social', { longTasks: true }), 'aurabot-social')
  assert.equal(presetFor('social'), 'aurabot-social')
})

test('群管发起人校验：只认主人', () => {
  assert.equal(isOwner(cfg, '10000001'), true)
  assert.equal(isOwner(cfg, '12345'), false)
  assert.equal(isOwner(cfg, ''), false)
})

test('脱敏', () => {
  registerSecret('SuperSecretToken123')
  assert.equal(redact('token=abcdef123456'), 'token=***')
  assert.equal(redact('the value SuperSecretToken123 leaked'), 'the value *** leaked')
  assert.equal(redact('Authorization: Bearer abcdefghijklmnop'), 'Authorization: ***')
  assert.equal(redact('cookie: MUSIC_U=xyz12345'), 'cookie: ***')
  assert.equal(redact('普通的话'), '普通的话')
})

test('wantsVoice：明确要语音才算', async () => {
  const { wantsVoice } = await import('../../src/chat/reply/index.ts')
  for (const t of ['用语音跟我发晚安', '发个语音呗', '语音说一下', '给我来段语音', '录个语音'])
    assert.equal(wantsVoice(t), true, t)
  for (const t of ['晚安', '你的语音好好听', '不要语音', '刚才那条语音是啥'])
    assert.equal(wantsVoice(t), false, t)
})

test('引用回复：<reply:编号> 挂到下一条气泡上，不同气泡各自保留引用，写坏的标签去掉', async () => {
  const { parseReply } = await import('../../src/chat/reply/index.ts')
  assert.deepEqual(parseReply('<reply:3>粮收到 省着花\n刷视频那摊我少刷两条').items, [
    { kind: 'text', value: '粮收到 省着花', replyTo: '3' },
    { kind: 'text', value: '刷视频那摊我少刷两条' },
  ])
  assert.deepEqual(
    parseReply('哈哈\n<reply:2>你说的那个|||<reply:5>还有这个').items
      .map((i) => i.replyTo)
      .filter(Boolean),
    ['2', '5'],
  )
  assert.equal(parseReply('<reply:1><sticker:开心>').items[0].replyTo, '1')
  assert.deepEqual(parseReply('<reply:x>坏标签').items, [{ kind: 'text', value: '坏标签' }])
  assert.equal(parseReply('正常说话').items[0].replyTo, undefined)
})

test('规则：画画、唱歌只在功能真的能用时告诉她', async () => {
  const { rulesText } = await import('../../src/persona/personas.ts')
  const { normalize } = await import('../../src/core/config/index.ts')
  const off = rulesText('social', normalize({ imageGen: { enabled: true } }))
  assert.doesNotMatch(off, /你会画画|你会唱歌/, '没配生图服务就不说会画')
  const on = rulesText(
    'social',
    normalize({
      imageGen: { enabled: true, baseUrl: 'https://x/v1', model: 'm' },
      song: { enabled: true },
    }),
  )
  assert.match(on, /你会画画：只给管理者画/)
  assert.match(on, /你会唱歌/)
})

test('更新：版本比较、仓库名、更新命令、更新说明', async () => {
  const u = await import('../../src/core/runtime/update.ts')
  assert.ok(u.compareVersions('0.3.0', '0.2.9') > 0)
  assert.ok(u.compareVersions('0.10.0', '0.9.0') > 0)
  assert.equal(u.compareVersions('1.0.0', '1.0.0'), 0)
  const log = '# 更新记录\n\n## 0.3.0\n\n- 新的\n\n## 0.2.0\n\n- 旧的'
  assert.equal(u.changelogSection(log, '0.3.0'), '- 新的')
  assert.equal(u.changelogSection(log, '0.2.0'), '- 旧的')
  assert.equal(u.changelogSection(log, '9.9.9'), '')
  const check = u.createUpdateChecker({
    pkg: { name: 'test', version: '2.2.0' },
    channel: () => 'stable',
    fetchImpl: async () => Response.json([{ tag_name: 'v2.3.0' }]),
  })
  const r = await check()
  assert.equal(r.newer, true)
  assert.equal(r.latest, '2.3.0')
})

test('解析：合并转发记下 id，回复里的 <poke> 变成戳一戳', async () => {
  const { parseMessageEvent } = await import(
    '../../packages/adapters/qq/onebot-v11/src/message/parse.ts'
  )
  const { parseReply } = await import('../../src/chat/reply/index.ts')
  const m = parseMessageEvent(
    {
      message_type: 'group',
      group_id: 1,
      user_id: 2,
      message: [{ type: 'forward', data: { id: 'abc' } }],
    },
    '9',
  )
  assert.deepEqual(m.forwards, [{ id: 'abc', outerId: '', content: null }])
  assert.match(m.text, /合并转发/)
  const reply = '<message>干嘛<onebot:poke/></message>'
  assert.deepEqual(parseReply(reply, { modelReply: true }).items, [{ kind: 'text', value: '干嘛' }])
  const { OneBotBot } = await import('../../packages/adapters/qq/onebot-v11/src/bot.ts')
  const [item] = parseReply(reply, {
    modelReply: true,
    replyElements: new OneBotBot({}).replyElements,
  }).items
  assert.deepEqual(
    item.value.map((el) => el.type),
    ['text', 'onebot:poke'],
  )
})

test('清理历史名单档位，主人聊天管理不再受开关控制', async () => {
  const { normalize } = await import('../../src/core/config/index.ts')
  for (const config of [{}, { whitelistLevel: 'all' }, { profilePerms: { whitelist: 'all' } }]) {
    assert.equal(normalize(config).whitelistLevel, undefined)
    assert.equal('profilePerms' in normalize(config), false)
  }
  assert.equal(normalize({ whitelistLevel: 'off' }).whitelistLevel, undefined)
})

test('#32 工作区位置：面板填的绝对路径优先，相对路径 / 乱填的当没填', async () => {
  const { normalize } = await import('../../src/core/config/index.ts')
  const { workspaceDirOf, WORKSPACE_DIR } = await import('../../src/core/config/workspace.ts')
  assert.equal(normalize({}).workspaceDir, '')
  assert.equal(workspaceDirOf(normalize({})), WORKSPACE_DIR)
  assert.equal(
    workspaceDirOf(normalize({ workspaceDir: ' D:\\Aurabot\\qq-chats ' })),
    'D:\\Aurabot\\qq-chats',
  )
  assert.equal(
    workspaceDirOf(normalize({ workspaceDir: '/srv/aurabot/chats' })),
    '/srv/aurabot/chats',
  )
  assert.equal(normalize({ workspaceDir: 'chats' }).workspaceDir, '')
  assert.equal(normalize({ workspaceDir: '..\\x' }).workspaceDir, '')
})

test('群聊：未再次被叫时受连续回复上限限制，直接叫到仍然响应', () => {
  const scene = groupScene({}, ['甲'])
  const policy = { ...DEFAULT_GROUP_POLICY, engagedMax: 0 }
  assert.equal(policyDecision(scene, { policy }).reply, false)
  assert.equal(policyDecision(groupScene({ called: true }), { policy }).mode, 'must')
})

test('人设识图模型：旧配置、脏值、两半选择与面板合并', async () => {
  const { normalize, publicConfig, mergeFromPanel } = await import('../../src/core/config/index.ts')
  const empty = { provider: '', model: '' }
  for (const raw of [
    {},
    { personaLook: null },
    { personaLook: { visionModel: [] } },
    { personaLook: { visionModel: { provider: 'p' } } },
    { personaLook: { visionModel: { provider: {}, model: 'm' } } },
  ]) {
    assert.deepEqual(normalize(raw).personaLook.visionModel, empty)
  }
  const cfg = normalize({ personaLook: { visionModel: { provider: ' p ', model: ' v ' } } })
  assert.deepEqual(cfg.personaLook.visionModel, { provider: 'p', model: 'v' })
  assert.deepEqual(publicConfig(cfg).personaLook, cfg.personaLook)
  assert.deepEqual(
    mergeFromPanel(cfg, { personaLook: { visionModel: empty } }).personaLook.visionModel,
    empty,
  )
})

test('群聊：接话提示告诉她连着说了几次，让她自己停', () => {
  assert.doesNotMatch(engagedHint(1), /连着接了/)
  assert.match(engagedHint(3), /连着接了 2 次/)
  assert.match(engagedHint(3), /\[沉默\]/)
})

test('parseMessageEvent：群聊 @ 别人保留目标账号', () => {
  const e = {
    post_type: 'message',
    message_type: 'group',
    group_id: 555,
    user_id: 777,
    message_id: 43,
    self_id: SELF,
    sender: { nickname: '小明', card: '明明', role: 'member' },
    message: [
      { type: 'at', data: { qq: '888', name: '小红' } },
      { type: 'text', data: { text: ' 来唱一首' } },
    ],
  }
  const m = parseMessageEvent(e, SELF)
  assert.equal(m.mentioned, false)
  assert.equal(m.atOthers, true)
  assert.deepEqual(m.atTargets, [{ qq: '888', name: '小红' }])
})
