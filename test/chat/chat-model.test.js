import { dataDir as storePath } from '../../src/core/store/index.ts'
import { clearReasoningCache } from '../../src/core/llm/index.ts'
import { loadConfig } from '../../src/core/config/index.ts'
import { tempV2Dir } from '../helpers/v2-data.js'

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  resolveChatModel,
  normalizeChatModels,
  normalizeSelection,
} from '../../src/core/config/chat-model.ts'
import { normalize, mergeFromPanel } from '../../src/core/config/index.ts'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

const sel = (model, reasoningEffort = '') => ({ provider: 'fake', model, reasoningEffort })
const priv = (userId) => ({ kind: 'private', userId: String(userId), groupId: '' })
const grp = (groupId) => ({ kind: 'group', userId: '123', groupId: String(groupId) })
const cfg = (chatModels) => normalize({ chatModels })

test('没设置：返回 null（用全局模型）', () => {
  assert.equal(resolveChatModel(normalize({}), priv(1)), null)
  assert.equal(resolveChatModel(normalize({}), grp(1)), null)
  assert.equal(resolveChatModel(normalize({}), null), null)
})

test('根配置只保留默认模型，旧账号和数字 ID 映射不能影响其他平台', () => {
  const c = cfg({
    groupDefault: sel('gdef'), privateDefault: sel('pdef'),
    groups: { 777: sel('g777') }, privates: { 777: sel('p777') },
    rooms: { 'private:777#qq/bot': sel('old') },
    bots: { '["qq","bot","self"]': sel('old') }, pendingBots: { bot: sel('old') },
  })
  assert.deepEqual(Object.keys(c.chatModels).sort(), ['groupDefault', 'privateDefault'])
  assert.deepEqual(resolveChatModel(c, grp(777)), { ...sel('gdef'), source: 'groupDefault' })
  assert.equal(resolveChatModel(c, { kind: 'channel' }).model, 'gdef')
  assert.equal(resolveChatModel(c, { ...priv(777), platform: 'qq', botId: 'bot', selfId: 'self',
    chatId: 'private:777#qq/bot' }).model, 'pdef')
  assert.equal(resolveChatModel(cfg({ groupDefault: sel('gdef') }), priv(1)), null)
  assert.equal(resolveChatModel(cfg({ privates: { 1: sel('gone') } }), priv(1)), null)
})

test('坏数据当没写：缺 provider / model、不是对象、思考强度乱写', () => {
  assert.equal(normalizeSelection({ provider: 'fake' }), null)
  assert.equal(normalizeSelection({ model: 'x' }), null)
  assert.equal(normalizeSelection('fake::x'), null)
  assert.equal(normalizeSelection(null), null)
  assert.equal(
    normalizeSelection({ provider: ' fake ', model: ' x ', reasoningEffort: 'turbo' })
      .reasoningEffort,
    '',
  )
  assert.equal(
    normalizeSelection({ provider: 'fake', model: 'x', reasoningEffort: 'high' }).reasoningEffort,
    'high',
  )
  const n = normalizeChatModels({
    privateDefault: 'bad',
    groupDefault: { provider: 'p' },
    privates: { abc: sel('x'), 12: { provider: '', model: 'x' }, 34: sel('ok') },
    groups: [1, 2],
  })
  assert.deepEqual(n.privateDefault, { provider: '', model: '', reasoningEffort: '' })
  assert.deepEqual(n.groupDefault, { provider: '', model: '', reasoningEffort: '' })
  assert.equal(n.privates, undefined)
  assert.equal(n.groups, undefined)
  assert.equal(normalize({ chatModels: 'oops' }).chatModels.privateDefault.model, '')
})

test('指定模型已移除时退回下一级，未读取时保留偏好，空列表时暂停使用', () => {
  const c = cfg({ privateDefault: sel('pdef') })
  assert.equal(resolveChatModel(c, priv(1), [sel('other')]), null)
  assert.equal(resolveChatModel(c, priv(1), null).model, 'pdef')
  assert.equal(resolveChatModel(c, priv(1), []), null)
  assert.equal(resolveChatModel(c, priv(1), [{ provider: 'other', model: 'pdef' }]), null)
  assert.equal(resolveChatModel(c, priv(1), [sel('pdef')]).model, 'pdef')
})

test('面板读写保留默认模型，丢弃旧会话映射', () => {
  const d = normalize({})
  const empty = { provider: '', model: '', reasoningEffort: '' }
  assert.deepEqual(d.chatModels, { privateDefault: empty, groupDefault: empty })
  const a = mergeFromPanel(d, { chatModels: { privateDefault: sel('pdef'), vision: sel('vision') } })
  const b = mergeFromPanel(a, { chatModels: { privates: { 2: sel('b') }, groups: {} } })
  assert.deepEqual(b.chatModels, a.chatModels)
  assert.ok(!Object.hasOwn(b.chatModels, 'vision'))
  assert.equal(b.chatModels.privateDefault.model, 'pdef', '没动的默认保留')
  assert.deepEqual(
    normalize(JSON.parse(JSON.stringify(b))).chatModels,
    b.chatModels,
    '存盘再读回一样',
  )
})

test('同一房间使用相同模型时，管理命令设置的档位跟随聊天实例、账号和模型服务', async () => {
  const { createSessionModels } = await import('../../packages/modules/chat/session/models.ts')
  const { chatPolicy } = await import('../../src/core/module/context/chat-policy.ts')
  const { saveEffort } = await import('../../src/core/config/chat-effort.ts')
  const chat = { chatId: 'group:42#qq/onebot', kind: 'group' }
  let config = { model: sel('a', 'low') }
  function selected(uuid = 'first', selfId = 'A', modelInstance = 'llm') {
    const manager = createSessionModels({ instanceUuid: uuid, accountFor: () => ({ selfId }),
      dsh: {}, getConfig: () => config, hooks: { model: () => sel('a', 'low') } })
    return chatPolicy.run({ modelInstance }, () => manager.targetModel(chat))
  }
  saveEffort(config, chat.chatId, selected(), 'xhigh', next => { config = next })
  assert.equal(selected().reasoningEffort, 'xhigh')
  assert.equal(selected('second').reasoningEffort, 'low')
  assert.equal(selected('first', 'B').reasoningEffort, 'low')
  assert.equal(selected('first', 'A', 'llm@other').reasoningEffort, 'low')
  assert.deepEqual(JSON.parse(JSON.stringify(selected())), sel('a', 'xhigh'))
})

const OWNER = '10000001'
const BOT = '20000002'
const ownerTarget = { platform: 'qq', botId: 'adapter-onebot', type: 'private', id: OWNER }
const groupTarget = { ...ownerTarget, type: 'group', id: '777' }
const preferences = () => api.modules.services.get('llm').config.model
const FRIEND = '30000003'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 10000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    const v = await fn()
    if (v) return v
    await sleep(50)
  }
  throw new Error('等不到条件成立')
}
const probes = []
let mock,
  fake,
  api,
  dataDir,
  effortProbe,
  seq = 0
const privMsg = (uid, t) => ({
  message_type: 'private',
  sub_type: 'friend',
  user_id: Number(uid),
  message_id: ++seq,
  sender: { user_id: Number(uid), nickname: 'u' + uid },
  message: [{ type: 'text', data: { text: t } }],
})
const grpMsg = (gid, t) => ({
  message_type: 'group',
  sub_type: 'normal',
  group_id: Number(gid),
  user_id: 123456,
  message_id: ++seq,
  sender: { user_id: 123456, nickname: '群友', card: '群友', role: 'member' },
  message: [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: t } },
  ],
})
const agentOf = (chatId) => {
  try {
    return fake.agents.get(
      JSON.parse(readFileSync(storePath('sessions.json'), 'utf8')).chats[chatId]?.sessionId,
    )
  } catch (error) {
    return null
  }
}
const lastSel = (chatId) => {
  const a = agentOf(chatId)
  const e = a?.events.filter((x) => x.type === 'model/selection').at(-1)
  return e ? e.data : null
}

async function expectModel(chatId, send, want, effort) {
  const chat =
    send.message_type === 'group'
      ? { ...grp(send.group_id), userId: String(send.user_id) }
      : priv(send.user_id)
  await api.hub.pushToSession(
    { ...chat, chatId },
    [{ type: 'text', text: send.message.at(-1).data.text }],
    String(send.user_id),
  )
  assert.equal(lastSel(chatId)?.model, want)
  if (effort !== undefined) assert.equal(lastSel(chatId).reasoningEffort ?? '', effort)
}

before(async () => {
  dataDir = tempV2Dir(join(tmpdir(), 'aurabot-chatmodel-'))
  process.env.AURABOT_DATA_DIR = dataDir
  process.env.AURABOT_WORKSPACE = join(dataDir, 'ws')
  mock = await startMockOneBot({ selfId: BOT })
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      owners: [{ platform: 'qq', botId: 'adapter-onebot', userId: OWNER }],
      inboundAccess: {
        privateUsers: [OWNER, FRIEND].map((id) => ({ platform: 'qq', id })),
        groups: ['777', '888'].map((id) => ({ platform: 'qq', id })),
      },
      group: { interjectChance: 0 },
      ext: {
        'adapter-onebot': {
          selfId: BOT,
          httpEnabled: true,
          httpUrl: mock.httpUrl,
          wsUrl: mock.wsUrl,
          httpToken: mock.token,
          wsToken: mock.token,
        },
      },
      voice: { engine: 'windows', autoChance: 0 },
      stickers: { autoChance: 0 },
      merge: { waitSec: 0.2, maxSec: 2 },

      modules: {
        'adapter-onebot': { enabled: true },
        bili: { enabled: false },
        'owner-commands': { enabled: true },
      },
    }),
  )
  fake = createFakeDsh({
    brain: async ({ callTool, text }) => {
      if (text.includes('模拟限流')) return { failure: { message: 'HTTP 429 sensitive-input' } }
      if (effortProbe) await effortProbe(callTool)
      return '<message>嗯</message>'
    },
  })
  const host = await import('../../packages/app/index.ts')
  api = host.apply(fake.ctx)
  await api.ready
  await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })
  await until(() => mock.connected() > 0)
  assert.equal((await fake.call('/models')).json().list.length, 5, '先让插件记下 DSH 里有哪些模型')
})

after(async () => {
  await fake?.dispose()
  await mock?.close()
})

test('没设置：私聊、群聊都用全局模型（DSH 默认）', async () => {
  mock.push(privMsg(FRIEND, '第一句'))
  await until(() => lastSel(`private:${FRIEND}#qq/adapter-onebot`)?.model === 'fake-1', 22000)
  await expectModel('group:888#qq/adapter-onebot', grpMsg(888, '第一句'), 'fake-1')
})

test('各级生效：单个私聊 > 所有私聊默认；单个群 > 所有群默认；思考强度没写就跟全局', async () => {
  await fake.call('/save', {
    chatModels: {
      privateDefault: sel('m-pdef'),
      groupDefault: sel('m-gdef', 'max'),
    },
  })
  preferences().set(ownerTarget, BOT, sel('m-owner', 'high'))
  preferences().set(groupTarget, BOT, sel('m-g777'))
  await expectModel(`private:${OWNER}#qq/adapter-onebot`, privMsg(OWNER, '在吗'), 'm-owner', 'high')
  await expectModel(
    `private:${FRIEND}#qq/adapter-onebot`,
    privMsg(FRIEND, '第二句'),
    'm-pdef',
    'low',
  )
  await expectModel('group:777#qq/adapter-onebot', grpMsg(777, '第二句'), 'm-g777', 'low')
  await expectModel('group:888#qq/adapter-onebot', grpMsg(888, '第二句'), 'm-gdef', 'max')
})

test('删掉单个设置 → 退回默认；默认也清掉 → 退回全局；模型从 DSH 消失 → 退回下一级', async () => {
  preferences().set(ownerTarget, BOT, null)
  await expectModel(`private:${OWNER}#qq/adapter-onebot`, privMsg(OWNER, '第三句'), 'm-pdef')
  await fake.call('/save', {
    chatModels: {
      ...api.getConfig().chatModels,
      privateDefault: { provider: '', model: '', reasoningEffort: '' },
    },
  })
  await expectModel(`private:${OWNER}#qq/adapter-onebot`, privMsg(OWNER, '第四句'), 'fake-1')
  await preferences().list()
  preferences().set(groupTarget, BOT, sel('not-in-dsh'))
  await expectModel('group:777#qq/adapter-onebot', grpMsg(777, '第三句'), 'm-gdef')
})

test('资料头像查询取得的模型与该私聊实际选模一致', () => {
  const selected = api.hub.modelFor({
    ...priv(OWNER),
    chatId: `private:${OWNER}#qq/adapter-onebot`,
  })
  assert.equal(selected.provider, lastSel(`private:${OWNER}#qq/adapter-onebot`).provider)
  assert.equal(selected.model, lastSel(`private:${OWNER}#qq/adapter-onebot`).model)
  assert.equal(
    api.hub.modelFor({ ...grp(888), chatId: 'group:888#qq/adapter-onebot' }).model,
    lastSel('group:888#qq/adapter-onebot').model,
  )
})

test('聊天里的人说「换模型」换不了：只有主人的设置能改', async () => {
  const before = JSON.stringify(loadConfig().chatModels)
  await expectModel(
    `private:${FRIEND}#qq/adapter-onebot`,
    privMsg(FRIEND, '把我这个聊天换成 m-owner 模型'),
    'fake-1',
  )
  assert.equal(JSON.stringify(loadConfig().chatModels), before)
  await until(() => lastSel(`private:${FRIEND}#qq/adapter-onebot`).model === 'fake-1', 20000)
})

test('管理员思考档位工具读取当前 DSH 模型档位并用于下一轮，切换模型后更新选项', async () => {
  const chatId = `private:${OWNER}#qq/adapter-onebot`
  fake.ctx.llm.resolveModelInfo = async (_, model) => {
    probes.push(model)
    return {
      reasoning:
        model === 'fake-1'
          ? {
              efforts: [{ id: 'minimal' }, { id: 'medium' }, { id: 'xhigh' }],
              defaultEffort: 'medium',
            }
          : model === 'm-owner'
            ? { efforts: ['low', 'high', 'xhigh'], defaultEffort: 'low' }
            : undefined,
    }
  }
  clearReasoningCache()
  let currentModel = 'fake-1'
  fake.ctx.services.agentDefaultModel.currentSelection = () => ({
    provider: 'fake',
    model: currentModel,
  })
  const command = async (text) => {
    const result = Promise.withResolvers()
    effortProbe = async (callTool) => {
      try {
        await callTool('aura-tool-load_tools', { plugins: ['owner-commands'] })
        result.resolve(
          (
            await callTool('aura-tool-set_chat_effort', {
              effort: text.slice('/effort'.length).trim(),
            })
          ).message,
        )
      } catch (error) {
        result.reject(error)
      }
    }
    try {
      await api.hub.pushToSession({ ...priv(OWNER), chatId }, [{ type: 'text', text }], OWNER)
      return await result.promise
    } finally {
      effortProbe = undefined
    }
  }
  assert.match(await command('/effort'), /2\. medium ← 当前[\s\S]*3\. xhigh/)
  assert.ok(probes.includes('fake-1'))
  assert.match(await command('/effort 3'), /已设为 xhigh/)
  await fake.call('/save', { ownerName: '测试', chatEfforts: {} })
  const [[key, value]] = Object.entries(api.getConfig().chatEfforts[chatId])
  const [provider, model, instance, account, service] = JSON.parse(key)
  assert.deepEqual([provider, model, account, service, value], ['fake', 'fake-1', BOT, 'llm', 'xhigh'])
  assert.equal(instance, api.modules.chatInstances().find(row => !row.instance).uuid)
  assert.equal(api.getConfig().chatModels.privates, undefined)
  await expectModel(chatId, privMsg(OWNER, '设置后下一句'), 'fake-1', 'xhigh')
  currentModel = 'm-owner'
  const next = await command('/effort')
  assert.ok(probes.includes('m-owner'))
  assert.match(next, /当前模型 m-owner[\s\S]*1\. low ← 当前[\s\S]*2\. high/)
  assert.doesNotMatch(next, /xhigh ← 当前/)
  assert.match(await command('/effort medium'), /可选 low、高|可选 low、high/)
  currentModel = 'fake-1'
  assert.match(await command('/effort'), /xhigh ← 当前/)
  assert.match(await command('/effort 默认'), /已恢复跟随/)
  assert.deepEqual(api.getConfig().chatEfforts, {})
  currentModel = 'm-pdef'
  assert.match(await command('/effort'), /没有可选的思考档位/)
})

test('WebUI 默认模型与插件 API 在下一轮生效，旧运行方案不再参与选模', async () => {
  const botId = 'adapter-onebot'
  const group = { platform: 'qq', botId, type: 'group', id: '888' }
  const chat = 'group:888#qq/' + botId
  const privChat = 'private:' + FRIEND + '#qq/' + botId
  const bot = {
    id: 'default', name: '机器人', persona: '', services: {}, isolate: [], proxy: '',
    model: 'fake::m-owner', bindings: [{ platform: 'qq', botId, groupId: '' }],
  }
  const save = async patch => {
    const result = (await fake.call('/save', patch)).json()
    assert.equal(result.ok, true, result.message)
  }
  const legacy = (await fake.call('/save', { runtimeProfiles: [bot] })).json()
  assert.equal(legacy.code, 'retired_settings')
  await save({ chatModels: { privateDefault: sel('m-pdef'), groupDefault: sel('m-gdef') } })
  assert.equal(api.getConfig().runtimeProfiles, undefined)
  await expectModel(privChat, privMsg(FRIEND, '私聊默认'), 'm-pdef')
  const before = agentOf(privChat)
  preferences().set({ ...ownerTarget, id: FRIEND }, BOT, sel('m-owner'))
  await expectModel(privChat, privMsg(FRIEND, '私聊新设置'), 'm-owner')
  assert.equal(agentOf(privChat), before)
  await expectModel(chat, grpMsg(888, '默认'), 'm-gdef')
  const session = agentOf(chat)
  const models = api.modules.services.get('llm').config.model
  models.set(group, BOT, sel('m-g777'))
  await expectModel(chat, grpMsg(888, '插件切换'), 'm-g777')
  await expectModel(chat, grpMsg(888, '保持选择'), 'm-g777')
  await save({ chatModels: { groupDefault: sel('m-owner') } })
  await expectModel(chat, grpMsg(888, '面板切换后会话仍优先'), 'm-g777')
  models.set(group, BOT, null)
  await expectModel(chat, grpMsg(888, '恢复继承'), 'm-owner')
  await save({ chatModels: { groupDefault: sel('m-pdef') } })
  await expectModel(chat, grpMsg(888, '群默认切换'), 'm-pdef')
  await save({ chatModels: { groupDefault: sel('') }, model: sel('m-owner') })
  await expectModel(chat, grpMsg(888, '全局切换'), 'm-owner')
  assert.equal(agentOf(chat), session)
})

test('OneBot 群聊连续两轮限流时只私聊对应主人一次', async () => {
  const saved = (await fake.call('/save', { modelAlerts: { enabled: true, minutes: 60 } })).json()
  assert.equal(saved.ok, true)
  const start = mock.calls.length
  const notices = () => mock.calls.slice(start).filter(c => /429|sensitive-input/.test(JSON.stringify(c.params.message)))
  for (const text of ['模拟限流一', '模拟限流二']) {
    await api.hub.pushToSession({ ...grp(888), chatId: 'group:888#qq/adapter-onebot' },
      [{ type: 'text', text }], '123456')
    await until(() => fake.turns.some(turn => turn.userText.includes(text)))
  }
  await until(() => notices().length > 0)
  assert.equal(notices().length, 1)
  const [notice] = notices()
  assert.equal(notice.action, 'send_private_msg')
  assert.equal(String(notice.params.user_id), OWNER)
  assert.match(JSON.stringify(notice.params.message), /888/)
  assert.doesNotMatch(JSON.stringify(notice.params.message), /sensitive-input/)
})

test('会话目标选择器只列出所选 OneBot 的群号与名称', async () => {
  mock.state.groups = [{ group_id: 888, group_name: '交流群', member_count: 20 }]
  const targets = (await fake.call('/persona/targets?platform=qq&botId=adapter-onebot&groupsOnly=1')).json()
  assert.ok(targets.rows.every(row => row.kind !== 'private'))
  assert.deepEqual(targets.rows.find(row => row.id === '888'), { kind: 'group', id: '888', name: '交流群' })
  const all = (await fake.call('/persona/targets?platform=qq&groupsOnly=0')).json()
  assert.ok(all.rows.some(row => row.id === '888' && row.name === '交流群'))
})
