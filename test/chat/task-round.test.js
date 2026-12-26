import test from 'node:test'
import assert from 'node:assert/strict'
import { runTaskBound, taskStep } from '../../packages/modules/chat/subagent/round.ts'

const task = 'aura-tool-task'
function parent() {
  const state = {}, calls = [], log = { warn() {} }
  let cancels = 0
  const agent = { cancel() { cancels++ } }
  return {
    state, calls, cancels: () => cancels, step: () => taskStep(state, agent, log),
    call: (action, result = { ok: true }, name = task, id) =>
      runTaskBound(state, agent, name, { action, id }, () => { calls.push(action); return result }, log),
  }
}

test('委派失败后阻断 status、旁路服务和重新加载目录，主会话只中止一次', async () => {
  const p = parent()
  const first = await p.call('start', { ok: false, message: '无法核验发起人' })
  assert.match(first.message, /无法核验发起人.*不再派遣/)
  assert.equal(p.cancels(), 0)
  await p.call('status')
  await p.call('state', undefined, 'aura-tool-mijia_control')
  await p.call('load', undefined, 'aura-tool-load_tools')
  await p.call('start')
  assert.deepEqual(p.calls, ['start'])
  assert.equal(p.cancels(), 1)
  assert.equal(parent().state.taskRound, undefined)
})

test('同轮接单后不重复创建，未知工具绕过执行器时也会中止', async () => {
  const p = parent()
  const pending = Promise.withResolvers()
  const first = p.call('start', pending.promise)
  assert.equal((await p.call('start')).ok, false)
  pending.resolve({ ok: true, message: '已接单' })
  assert.equal((await first).ok, true)
  assert.equal(p.step(), false)
  assert.equal(p.step(), true)
  assert.equal((await p.call('retry')).ok, false)
  assert.deepEqual(p.calls, ['start'])
  assert.equal(p.cancels(), 1)
})

test('可以先查再追加，重复轮询停止，其他会话不受影响', async () => {
  const p = parent(), other = parent()
  await p.call('status')
  assert.equal((await p.call('steer')).ok, true)
  assert.equal((await p.call('status', undefined, task, 'abc')).ok, false)
  assert.equal((await p.call('start')).ok, false)
  assert.deepEqual(p.calls, ['status', 'steer'])
  assert.equal((await other.call('start')).ok, true)
})
