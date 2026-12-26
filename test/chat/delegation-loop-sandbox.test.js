import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

test('沙盒：同一发起人的文字和图片合并，派遣失败停止工具循环，下一轮恢复', async t => {
  const old = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'aura-loop-'))
  process.env.AURABOT_DATA_DIR = root
  const calls = [], gates = []
  let cancels = 0
  const hooks = new Map()
  function dispatch(name, event) {
    const handlers = [...(hooks.get(name) || [])]
    const next = () => handlers.length ? handlers.shift()(event, next) : 'allow'
    return next()
  }
  const fake = createFakeDsh({ brain: async ({ callTool }) => {
    const task = 'aura-tool-task'
    const start = { action: 'start', goal: '复核部署条件，整理成清单' }
    if (!calls.length) {
      const agent = [...fake.agents.values()].find(a => a.tools.has(task))
      agent.cancel = () => { cancels++ }
      calls.push(await callTool(task, start))
      gates.push(await dispatch('agent/pre-step', { agent }))
      gates.push(await dispatch('tools/pre-execute', { agent, name: 'aura-tool-mijia_control' }))
      for (const [step, name] of ['aura-tool-task', 'aura-tool-load_tools'].entries()) {
        fake.emit('session/event', agent.session, { type: 'assistant/message', data: {
          turn: 1, step: step + 2, message: { content: [{ type: 'tool-call', id: String(step), name }] },
        } })
      }
      gates.push(await dispatch('agent/pre-step', { agent }))
      calls.push(await callTool(task, { action: 'status' }))
      calls.push(await callTool(task, start))
      return '<message>不应继续派遣</message>'
    }
    const agent = [...fake.agents.values()].find(a => a.tools.has(task))
    gates.push(await dispatch('agent/pre-step', { agent }))
    calls.push(await callTool(task, { action: 'status' }))
    return '<message>已查过</message>'
  } })
  delete fake.ctx.tools.guard
  const on = fake.ctx.on.bind(fake.ctx)
  fake.ctx.on = (name, fn) => {
    const off = on(name, fn)
    if (name !== 'agent/pre-step' && name !== 'tools/pre-execute') return off
    if (!hooks.has(name)) hooks.set(name, new Set())
    const handlers = hooks.get(name)
    handlers.add(fn)
    return () => { handlers.delete(fn); off() }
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
  const send = async (text, image) => {
    const response = await fetch(url + '/_sandbox/send', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'private', channelId: 'admin', userId: 'admin', text, image }) })
    assert.equal(response.status, 200)
  }
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRfcAAAAASUVORK5CYII='
  const replies = async () => (await state()).messages.filter(m => m.direction === 'out').map(m => m.content)
  await send('复核部署条件，整理成清单')
  await send('', image)
  await wait(async () => (await replies()).length)
  assert.equal(calls.length, 3, JSON.stringify(calls))
  assert.match(calls[0].message, /宿主不支持独立子会话/)
  assert.match(calls[1].message, /本轮到此结束/)
  assert.match(calls[2].message, /本轮到此结束/)
  assert.match((await replies())[0], /DSH 子智能体服务不可用.*停止重复尝试/)
  await send('现在查下任务状态')
  await wait(async () => (await replies()).length >= 2)
  assert.equal(cancels, 1)
  assert.deepEqual(gates.map(g => g?.kind || g), ['allow', 'deny', 'reject', 'allow'])
  assert.equal(calls[3].message, '没有对应的任务')
  assert.equal((await replies()).length, 2)
})
