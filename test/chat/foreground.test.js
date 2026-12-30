import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { cleanupDir } from '../helpers/cleanup.js'
const root = (process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'aura-foreground-')))
const { foregroundChat } = await import('../../packages/modules/chat/turn/foreground.ts')
const { createPersonaAttention } = await import('../../src/chat/persona-attention.ts')
const { normalize } = await import('../../src/core/config/index.ts')
const { seedPersonas } = await import('../../src/persona/personas.ts')
seedPersonas(true)
test.after(() => cleanupDir(root))
function fixture(t, askModel) {
  const bot = { platform: 'qq', id: 'one', selfId: '10000' }
  const room = 'group:772#qq/one'
  const cfg = normalize({ enabled: true, inboundAccess: { groups: [{ platform: 'qq', id: '772' }] } })
  const msg = {
    kind: 'group',
    userId: '10001',
    chatId: room,
    messageId: '42',
    platform: 'qq',
    botId: 'one',
    groupId: '772',
  }
  let valid = true
  const token = { working: true, login: bot.selfId, personaId: 'dafeiyu', replySenders: new Set(['other']) }
  const attention = createPersonaAttention()
  const life = new AbortController()
  const sent = [],
    queued = [],
    errors = []
  const worker = {
    busyTurns: new Map([[room, token]]),
    busySessions: new Map([[room, 'sid']]),
    isCurrentSession: () => true,
  }
  t.after(() => {
    attention.dispose()
    life.abort()
  })
  const start = foregroundChat({
    askModel,
    turnGuard: worker,
    botOf: () => bot,
    getConfig: () => cfg,
    isDisposed: () => false,
    isMuted: () => false,
    store: { pnow: () => token.personaId },
    hooks: { attention },
    mood: () => ({ label: '开心' }),
    recent: () => [],
    sessions: { targetModel: () => ({ model: 'same-main' }) },
    signal: life.signal,
    deliver: async (...args) => sent.push(args),
    log: { warn: (...a) => errors.push(a), debug: (...a) => errors.push(a) },
  })
  const submit = (text = '还在吗', mode = 'must') =>
    start({
      msg,
      authority: 1,
      groupEntry: { scene: { sceneId: 'talk' } },
      mode,
      text,
      valid: () => valid,
      enqueue: () => {
        queued.push(text)
      },
    })
  return {
    submit,
    attention,
    worker,
    sent,
    queued,
    errors,
    token,
    recall: () => {
      valid = false
    },
  }
}
test('同群工作未结束可另起无工具的同模型前台对话，答复不写入工作任务', async (t) => {
  const requests = []
  const f = fixture(t, async (q) => {
    requests.push(q)
    return '{"action":"say","text":"在呢，小声点喵"}'
  })
  assert.equal(f.submit(), true)
  await t.waitFor(() => assert.equal(f.sent.length, 1, JSON.stringify(f.errors)))
  assert.equal(requests[0].model.model, 'same-main')
  assert.ok(requests[0].noTools)
  assert.match(requests[0].text, /还在吗/)
  assert.match(f.sent[0][1], /小声点喵/)
  assert.equal(f.token.working, true)
  assert.equal(f.queued.length, 0)
  assert.deepEqual([...f.token.replySenders], ['other'])
  assert.equal(f.sent[0][2].sourceUserId, '10001')
  f.recall()
  assert.equal(f.sent[0][2].replyToken.superseded, true)
})
test('工作中同一话题积压的插话合看最新一轮，点名仍逐条保留，话题转移后不再消耗推理', async (t) => {
  const wait = Promise.withResolvers()
  const prompts = []
  const f = fixture(t, async (q) => {
    prompts.push(JSON.parse(q.text).现在.消息)
    if (prompts.length === 1) await wait.promise
    return '{"action":"silent"}'
  })
  f.submit('刚才说什么')
  await t.waitFor(() => assert.equal(prompts.length, 1))
  for (let i = 1; i <= 50; i++) f.submit('讨论 ' + i, 'interject')
  f.submit('能看到我吗')
  f.submit('这里还有一个问题')
  wait.resolve()
  await t.waitFor(() => assert.equal(prompts.length, 4))
  assert.deepEqual(prompts, ['刚才说什么', '讨论 50', '能看到我吗', '这里还有一个问题'])
  const room = 'group:772#qq/one'
  f.attention.observe('dafeiyu', room, '10000', '10001', '90')
  f.submit('这是旧话题', 'interject')
  f.attention.focus('dafeiyu', room, '10000', 'new-topic', 2, true)
  await new Promise(setImmediate)
  assert.equal(prompts.length, 4)
  assert.equal(f.queued.length, 0)
})

test('前台可选择沉默，操作原样入队，撤回后丢弃未送达的草稿', async (t) => {
  const wait = Promise.withResolvers()
  let count = 0
  const f = fixture(t, async () => ['{"action":"silent"}', '{"action":"dispatch"}', wait.promise][count++])
  f.submit('今天有点冷')
  f.submit('帮我查一下账单')
  f.submit('刚才在忙吗')
  await t.waitFor(() => assert.equal(count, 3, JSON.stringify(f.errors)))
  f.recall()
  wait.resolve('{"action":"say","text":"在忙呢"}')
  await new Promise(setImmediate)
  assert.deepEqual(f.sent, [])
  assert.deepEqual(f.queued, ['帮我查一下账单'])
})
