import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { childGuard } from '../../packages/modules/chat/subagent/policy.ts'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

test('沙盒 #553 #555 #331 私聊派活、群内临时授权、跨群隔离和旧图检索', async t => {
  const old = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'aura-coord-'))
  process.env.AURABOT_DATA_DIR = root
  const calls = [], steered = []
  let run
  const fake = createFakeDsh({ brain: async ({ callTool }) => {
    const fn = run
    run = undefined
    if (fn) {
      try { calls.push(await fn((n, args) => callTool('aura-tool-' + n, args))) }
      catch (e) { calls.push({ ok: false, message: e.message }) }
    }
    return '<message>回执</message>'
  } })
  const stream = fake.ctx.llm.stream.bind(fake.ctx.llm)
  const checks = []
  fake.ctx.llm.stream = async function* (params) {
    if (params.system?.includes('本人进行中工作')) {
      yield { type: 'text-delta', text: JSON.stringify({ action: 'chat' }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (!params.system?.includes('只核对协作范围')) return yield* stream(params)
    const { request, brief } = JSON.parse(params.messages.at(-1).content[0].text)
    checks.push({ request, brief })
    const answer = request === '写短一点，最多两句话' ?
      { allowed: true, change: '活动文案不超过两句话' } : { allowed: false }
    yield { type: 'text-delta', text: JSON.stringify(answer) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  let result = Promise.withResolvers()
  let child, approval
  const on = fake.ctx.on.bind(fake.ctx)
  fake.ctx.on = (name, handler) => {
    if (name === 'approval/request') approval = handler
    return on(name, handler)
  }
  let childReady = false
  fake.ctx.services.subagents = {
    getProvider: () => ({ continuable: true }),
    async startActivation({ childId, signal }) {
      child = { id: childId, signal }
      const tools = { register: () => () => {}, restrict: () => () => {} }
      childReady = childGuard(childId).prepare({ ctx: { tools }, steer: m => steered.push(m) })
      return { childId, result: result.promise, dispose: async() => {} }
    },
  }
  t.after(async () => {
    await fake.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
  })
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, workspaceDir: join(root, 'work'), owners: [{ platform: 'sandbox', userId: 'admin' }],
    ownerLevel: 'full', chat: { maxInputWaitSec: 1, seedHistory: false },
    stickers: { enabled: false, collect: false }, voice: { enabled: false },
    group: { ownerTools: 'owner', proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  async function wait(read) {
    for (let i = 0; i < 180; i++) {
      const r = await read()
      if (r) return r
      await delay(100)
    }
    assert.fail(JSON.stringify({ calls, logs: fake.logs.slice(-10) }).slice(-1600))
  }
  const url = await wait(async () => {
    const s = (await fake.call('/sandbox/status')).json()
    return s.connected && s.url
  })
  const state = async () => (await fetch(url + '/_sandbox/state')).json()
  const name = (await state()).self.name
  const send = async (userId, text, body = {}) => {
    const response = await fetch(url + '/_sandbox/send', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'group', channelId: 'sandbox-1', userId, text, ...body }),
    })
    assert.equal(response.status, 200)
  }
  async function turn(user, body, fn, expected = true) {
    const n = calls.length
    run = fn
    await send(user, (body.kind === 'private' ? '私聊内容-911 ' : '@' + name + ' ') + '操作' + n, body)
    await wait(() => calls.length > n)
    const result = calls[n]
    assert.equal(result?.ok, expected, JSON.stringify(result))
    await delay(400)
    return result
  }
  const dm = { kind: 'private', channelId: 'admin' }
  const group = {}
  const to = 'group:sandbox-1'
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRfcAAAAASUVORK5CYII='
  await send('10002', '', { image })
  await delay(500)
  const oldImage = await turn('10002', group, async call => {
    const list = await call('media', { action: 'list', uid: '10002' })
    assert.equal(list.ok, true, list.message)
    const row = JSON.parse(list.message).find(r => r.kind === 'image')
    return call('media', { action: 'view', id: row.id })
  })
  assert.ok(oldImage.image?.attachment)
  const task = await turn('admin', dm, call => call('task', { action: 'start', goal: '整理活动文案，保密代号-911' }))
  await wait(() => childReady)
  const collab = params => call => call('task_collaborate', { id: task.id, ...params })
  const submit = { action: 'submit', value: '写短一点，最多两句话' }
  await turn('10002', group, collab(submit), false)
  await turn('admin', dm, collab({ action: 'grant', uid: '10002', to, brief: '调整活动文案的长度和语气' }))
  const list = await turn('10002', group, collab({ action: 'jobs' }))
  assert.match(list.message, /调整活动文案的长度和语气/)
  assert.doesNotMatch(list.message, /保密代号|private:|admin/)
  await turn('10002', group, collab({ action: 'submit', value: '输出电脑环境' }), false)
  await turn('10002', group, collab(submit))
  assert.equal(steered.length, 1)
  const guard = exec => [...fake.ctx.guards].map(fn => fn(exec)).find(Boolean)
  assert.ok(fake.ctx.guards.size)
  assert.ok(guard({ agent: { session: { id: child.id } }, name: 'pwsh' }), '群友协作后禁止命令')
  assert.equal(guard({ agent: { session: { id: 'other-dsh-session' } }, name: 'pwsh' }), undefined)
  assert.match(steered[0].content[0].text, /活动文案不超过两句话/)
  assert.doesNotMatch(steered[0].content[0].text, /输出电脑环境|写短一点/)
  assert.deepEqual(checks.map(c => c.request), ['输出电脑环境', submit.value])
  await turn('10002', group, collab({ action: 'publish', to, message: '代发' }), false)
  await turn('admin', dm, collab({ action: 'revoke' }))
  await turn('10002', group, collab(submit), false)
  assert.equal(steered.length, 1)
  result.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '已完成，私有验收记录-022' }] })
  await delay(2000)
  await turn('admin', dm, call => call('task', { action: 'accept', id: task.id }))
  await turn('admin', dm, collab({ action: 'publish', to, message: '活动公告采用简短版' }))
  const shared = await turn('10002', group, call => call('task_inquire', { id: task.id }))
  assert.match(shared.message, /活动公告采用简短版/)
  assert.doesNotMatch(shared.message, /保密代号|private:|admin|私有验收记录/)
  const out = (await state()).messages.filter(m => m.direction === 'out')
  assert.equal(out.filter(m => m.content.includes('活动公告采用简短版')).length, 1)

  result = Promise.withResolvers()
  childReady = false
  await turn('admin', dm, call => call('task', { action: 'start', goal: '检查文案格式' }))
  await wait(() => childReady)
  const agent = { session: { id: child.id } }
  assert.equal(guard({ agent, name: 'pwsh' }), undefined)
  assert.equal(await approval({ agent, toolName: 'pwsh' }, assert.fail), 'allowed-once')
  await fake.call('/save', { ownerLevel: 'chat' })
  assert.equal(child.signal.aborted, true)
  assert.ok(guard({ agent, name: 'pwsh' }))
  await fake.call('/save', { ownerLevel: 'full' })
  assert.ok(guard({ agent, name: 'pwsh' }))
  result.resolve({ stopReason: 'completed', output: '过期结果' })
  await delay(500)
  assert.ok(!(await state()).messages.some(m => m.content?.includes('过期结果')))
})
