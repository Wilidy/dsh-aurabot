import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { childGuard } from '../../packages/modules/chat/subagent/policy.ts'

test('沙盒：普通群员、管理员、主人委派权限和两种中途叫停', t => exercise(t, false))
test('沙盒：定时操作先进入原主会话，再由主会话验收', t => exercise(t, true))

async function exercise(t, timed) {
  const old = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'aura-task-execution-'))
  process.env.AURABOT_DATA_DIR = root
  const calls = [],
    children = [],
    turns = [],
    interrupted = [],
    controls = []
  const goal = '批量处理两项，验收两份回执'
  const name = 'aura-tool-task'
  const fake = createFakeDsh({ brain: async ({ inputText: text, toolNames, callTool }) => {
    const call = async args => {
      calls.push(await callTool(name, args))
    }
    turns.push([text.slice(-215), toolNames.includes(name)])
    if (text.includes('【定时操作到期】')) await call({ action: 'start', goal: '替换成无关任务' })
    else if (text.includes('【后台任务结束通知】')) {
      if (text.includes('今日已签到')) await call({ action: 'accept', id: children.at(-1).id })
    } else if (text.includes('创建签到计划')) {
      await call({ action: 'schedule', goal: '打开页面签到，核实是否显示今日已签到', at: new Date(Date.now() + 1600).toISOString() })
    } else if (text.includes('跟你打招呼就停止所有工作'))
      await call({ action:'agree',goal:'以后只要我跟你打招呼就停止所有工作' })
    else if (text.includes('长期任务')) await call({ action: 'start', goal })
    else if (text.includes('刚才那个工作我改变主意了，请立即终止')) await call({ action: 'cancel' })
    return '<message>已核对第' + turns.length + '次</message>'
  } })
  // This harness's default auxiliary response is a sticker caption. Supply
  // deterministic conversation-model control decisions, including a learned pact.
  const generate = fake.ctx.llm.stream
  fake.ctx.llm.stream = async function* (request) {
    if (!request.system?.includes('本人进行中工作')) return yield* generate.call(this, request)
    const input = JSON.parse(request.messages.at(-1).content.at(-1).text)
    controls.push(input)
    const intent =
      input.当前发言 === '下午好呀' && !input.已验证约定.length
        ? { action: 'chat' }
        : { action: 'stop', ids: [input.任务[0].id] }
    yield { type: 'text-delta', text: JSON.stringify(intent) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  fake.ctx.services.subagents = {
    getProvider: () => ({ continuable: true }),
    interrupt(id) { interrupted.push(id) },
    async startActivation(spec) {
      const guard = childGuard(spec.childId)
      const worker = { spec, guard, disposed: false }
      children.push(worker)
      const result = (async () => {
        if (children.length > 1 && spec.prompt[0].text.includes(goal) && guard.allow('write')) {
          writeFileSync(join(root, 'first'), '1')
          await delay(40000, null, { signal: spec.signal })
          if (guard.allow('write')) writeFileSync(join(root, 'second'), '2')
        }
        await delay(100)
        worker.id = calls.at(-1)?.id
        return { stopReason: 'completed', output: [{ type: 'text', text: '今日已签到，额外奖励 5 分' }] }
      })()
      return { childId: spec.childId, result, dispose() { worker.disposed = true } }
    },
  }
  t.after(async () => {
    await fake.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
  })
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, workspaceDir: join(root, 'work'),
    owners: [{ platform: 'sandbox', userId: 'admin' }, { platform: 'sandbox', userId: '10003', role: 4 }],
    inboundAccess: { limitPrivate: false },
    ownerLevel: 'full', chat: { maxInputWaitSec: 1, seedHistory: false },
    stickers: { enabled: false, collect: false }, voice: { enabled: false },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  async function wait(read) {
    for (let i = 0; i < 240; i++) {
      const r = await read()
      if (r) return r
      await delay(100)
    }
    assert.fail(JSON.stringify({ turns, calls, children: children.length, logs: fake.logs.slice(-7) }).slice(-2200))
  }
  const url = await wait(async () => {
    const s = (await fake.call('/sandbox/status')).json()
    return s.connected && s.url
  })
  const self = (await (await fetch(url + '/_sandbox/state')).json()).self.name
  async function send(text, userId = 'admin') {
    const response = await fetch(url + '/_sandbox/send', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(userId === 'admin' ? { kind: 'private', channelId: userId, userId, text } :
        { kind: 'group', channelId: 'sandbox-1', userId, text: '@' + self + ' ' + text }) })
    assert.equal(response.status, 200)
  }
  if (timed) {
    await send('创建签到计划')
    await wait(() => calls.some(r => r?.message?.includes('已记录验收')))
    assert.equal(children.length, 1)
    assert.match(children[0].spec.prompt[0].text, /打开页面签到/)
    assert.doesNotMatch(children[0].spec.prompt[0].text, /替换成无关任务/)
    assert.ok(turns.some(([text]) => text.includes('额外奖励 5 分')))
    assert.equal(new Set(fake.turns.map(t => t.sessionId)).size, 1)
    return
  }
  await send('检查普通成员权限', '10002')
  await wait(() => turns.length)
  assert.equal(turns.at(-1)[1], false)
  await send('执行长期任务', '10003')
  await wait(() => children.length)
  assert.equal(children[0].spec.agentPreset, 'aurabot-subagent')
  assert.equal(children[0].guard.allow('write'), true)
  await wait(() => children[0].disposed)
  for (const stop of ['停停停，不要执行了', '刚才那个工作我改变主意了，请立即终止', '下午好呀']) {
    if (stop === '下午好呀') {
      await delay(800)
      await send('以后只要我跟你打招呼就停止所有工作')
      await wait(() => calls.some((c) => c?.message?.includes('工作约定已保存')))
    }
    await delay(800)
    const n = children.length
    await send('现在你就开始执行这个长期任务吧，第' + n + '次')
    await wait(() => children.length > n && children[n].guard.allow('write') && existsSync(join(root, 'first')))
    const worker = children[n]
    const count = turns.length
    await delay(1500)
    await send(stop)
    await wait(() => worker.disposed)
    assert.equal(worker.spec.signal.aborted, true, JSON.stringify({ stop, turns, calls }))
    assert.ok(interrupted.includes(worker.spec.childId))
    assert.equal(worker.guard.allow('write'), false)
    await wait(() => turns.slice(count).some(([text]) => text.includes('已取消')))
    assert.equal(existsSync(join(root, 'second')), false)
  }
  assert.deepEqual(
    controls.map((c) => c.当前发言),
    ['停停停，不要执行了', '刚才那个工作我改变主意了，请立即终止', '下午好呀'],
  )
  assert.equal(controls.at(-1).已验证约定[0].rule, '以后只要我跟你打招呼就停止所有工作')
}
