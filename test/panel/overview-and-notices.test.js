import { test } from 'node:test'
import assert from 'node:assert/strict'
import { serviceNotice } from '../../client/core/ui/service-notice.ts'
import { activityScale } from '../../client/tabs/overview/activity-scale.ts'

test('服务调用成功不驻留提示，待检测与失败状态保留，启动错误不重复', () => {
  const notice = serviceState => serviceNotice({ serviceState, running: true })
  assert.equal(notice('ready'), null)
  assert.equal(notice('untested').tone, 'warn')
  assert.equal(notice('configured').tone, 'warn')
  assert.match(notice('testing').text, /正在检测/)
  assert.equal(serviceNotice({ serviceState: 'failed', running: false }), null)
  assert.equal(serviceNotice({ serviceState: 'failed', running: true, serviceError: '超时' }).text, '服务检测失败。超时')
})

test('消息纵轴随实际范围变化，忽略缺测值并使用整数刻度', () => {
  assert.deepEqual(activityScale([0, 1, null]), { min: 0, max: 1, ticks: 1, step: 1 })
  assert.deepEqual(activityScale([0, 0]), activityScale([]))
  assert.equal(activityScale([98, 99, 100]).min, 98)
  for (const values of [[0], [8], [3, 6, 12], [1024, 1431], [100001, 100003]]) {
    const { min, max, step, ticks } = activityScale(values)
    assert.ok(min <= Math.min(...values) && max >= Math.max(...values))
    assert.ok(Number.isInteger(step) && step > 0 && max - min === step * ticks)
    assert.ok(ticks >= 1 && ticks <= 6)
  }
})
