import test from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../../src/core/config/index.ts'
import { h } from '../../src/core/message/element/element.ts'
import { parseInbound } from '../../packages/modules/chat/events/parse.ts'
import { queueIncomingMessage } from '../../packages/modules/chat/events/queue-message.ts'
import { createSessionTools } from '../../packages/modules/chat/hub-tools.ts'
import { createTurnQueue } from '../../packages/modules/chat/turn/queue.ts'
import { acceptInput, stageInput } from '../../packages/modules/chat/turn/principals.ts'

const owner = '10001'
const request = '查一下当前版本号'

async function receive(t, elements, { userId = owner, messageId = '42' } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const bot = { platform: 'qq', id: 'adapter-onebot', selfId: '888' }
  const session = { bot, type: 'private', channelId: userId, userId, messageId, elements }
  const msg = parseInbound(session)
  const cfg = normalize({
    enabled: true, owners: [{ platform: bot.platform, userId: owner }],
    chat: { inputWait: { mode: 'off' } }, voice: { asr: true },
  })
  const turnGuard = {
    groupChatAllowed: () => true, isBusy: () => false, clearRunning() {}, turnSignature: () => '',
    pending: new Map(), busyTurns: new Map(), busySessions: new Map(), busy: new Map(), RANK: {},
  }
  const state = {}
  const deps = { turnGuard, getConfig: () => cfg, log: console, isDisposed: () => false }
  const queue = createTurnQueue({
    ...deps, groups: {}, lastSpeaker: new Map(),
    pushToSession: async (chat, content, sender, opts) => {
      state.turnToken = opts.turnToken
      state.content = content
      stageInput(state, 'input', sender, opts, opts.messageId)
      acceptInput(state, 'input')
    },
  })
  const rank = userId === owner ? 5 : 1
  const tools = createSessionTools({
    ...deps, turnState: new Map([['sid', state]]), outbound: {}, botOf: () => bot,
    services: () => ({ read: () => rank }),
  }, { chatOfSession: () => msg.chatId })
  await queueIncomingMessage({
    ...deps, msg, session, cfg, senderAuthority: rank, mode: 'must', interaction: [],
    maybeReact() {}, wasCleared: () => false, logIncoming() {}, now: Date.now(),
    activity: { lastPrivateAt: new Map() }, transcribe: async () => '[语音] ' + request,
    imagesOf: async () => msg.media.map(() => ({ data: 'AA==', mediaType: 'image/png' })),
    animatedNote: () => '', enqueue: queue.enqueue,
  })
  t.mock.timers.tick(0)
  await new Promise(setImmediate)
  assert.ok(state.turnToken)
  return {
    state, cfg, check: name => tools.checkChatTool('sid', name),
    recall: () => queue.recall(msg, messageId, '撤回'),
  }
}

for (const [name, element, spoken] of [
  ['文字', h.text(request), true],
  ['语音识别', h('voice', { url: 'voice' }), true],
  ['平台语音转写', h('voice', {}, [h('translateVoice', {}, [h.text(request)])]), true],
  ['纯图片', h('image', { url: 'image' })],
  ['纯表情包', h('image', { url: 'image', sticker: true, alt: '图片备注' })],
  ['平台表情', h('face', { id: '14' })],
]) {
  test('主人私聊可核验本机工具来源 · ' + name, async t => {
    const { state, check, recall } = await receive(t, [element])
    if (spoken) assert.match(state.content[0].text, /查一下当前版本号/)
    for (const tool of ['pwsh', 'read', 'write']) assert.equal(check(tool), undefined)
    assert.equal(state.taskSourceId, '42')
    const source = state.turnToken.sourceMessages.get('42')
    assert.equal(source.userId, owner)
    assert.equal(source.text, element.type === 'text' ? request : '')
    assert.equal(recall(), true)
    assert.ok(check('pwsh'))
  })
}

test('没有本人附言的合并转发不作为任务来源', async t => {
  const forward = h('forward', {}, [h('message', {}, [h.text(request)])])
  const { state, check } = await receive(t, [forward])
  assert.equal(state.turnToken.sourceMessages.size, 0)
  assert.ok(check('pwsh'))
})

test('普通用户语音不能调用本机工具', async t => {
  const { check } = await receive(t, [h('voice', {})], { userId: '10002' })
  assert.ok(check('pwsh'))
})

test('缺少有效消息 ID 的主人语音不能调用本机工具', async t => {
  const { check, state } = await receive(t, [h('voice', {})], { messageId: '0' })
  assert.equal(state.turnToken.sourceMessages.size, 0)
  assert.ok(check('pwsh'))
})

test('主人图片消息仍受当前权限和任务分离配置约束', async t => {
  const { cfg, check } = await receive(t, [h('image', { url: 'image' })])
  cfg.separateTasks = true
  assert.ok(check('pwsh'))
  cfg.separateTasks = false
  cfg.ownerLevel = 'chat'
  assert.ok(check('read'))
})
