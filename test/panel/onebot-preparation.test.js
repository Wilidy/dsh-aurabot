import { test } from 'node:test'
import assert from 'node:assert/strict'
import { preparingOneBots, preparationStatus } from '../../client/shell/onebot-preparation.ts'

const base = 'adapter-onebot'
const copy = base + '@other'
const config = (mode, second, enabled = true) => ({
  ext: { [base]: { selfId: '100', connectionMode: mode, instances: [
    { id: 'other', enabled, config: { connectionMode: second, selfId: '200' } },
  ] } },
})

test('仅实际切换至内置的启用实例显示准备提示，保留对应账号', () => {
  const external = config('external', 'external')
  const mixed = config('external', 'notrainmeow')
  const both = config('notrainmeow', 'notrainmeow')
  assert.deepEqual(preparingOneBots(external, mixed, {}), [{ instanceId: copy, selfId: '200' }])
  assert.deepEqual(preparingOneBots(mixed, both, {}), [{ instanceId: base, selfId: '100' }])
  assert.deepEqual(preparingOneBots(both, external, {}), [])
  assert.deepEqual(preparingOneBots(mixed, mixed, {}), [])
  assert.deepEqual(preparingOneBots(external, config('external', 'notrainmeow', false), {}), [])
  assert.deepEqual(preparingOneBots(external, both, { enabled: false }), [])
})

test('内置服务就绪或其他实例在线时继续等待，目标账号在线才结束，失败展示原因', () => {
  const targets = [{ instanceId: copy, selfId: '200' }]
  const other = { instanceId: base, selfId: '100', status: 'online' }
  const row = { instanceId: copy, selfId: '200', status: 'connecting' }
  const read = (status, runtime = { phase: 'ready' }) => preparationStatus(targets, [other, { ...row, ...status }], runtime)
  assert.equal(read({}).kind, 'pending')
  assert.equal(read({}, { phase: 'extracting', stage: '解压中' }).text, '解压中')
  assert.equal(read({ status: 'online', selfId: '300' }).kind, 'pending')
  assert.equal(read({ status: 'online' }).kind, 'ready')
  assert.equal(read({ status: 'error', reason: '本机 QQ 未登录' }).text, '本机 QQ 未登录')
  assert.equal(read({}, { phase: 'failed', error: '下载失败' }).kind, 'error')
})
