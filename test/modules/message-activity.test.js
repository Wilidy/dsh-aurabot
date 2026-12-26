import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tempV2Dir } from '../helpers/v2-data.js'
import { messageActivity } from '../../packages/app/runtime/message-activity.ts'

test('消息逐小时统计，日活按平台与用户去重，重启与跨日不重复计数', () => {
  const file = join(tempV2Dir(join(tmpdir(), 'message-activity-')), 'counts.json')
  let clock = new Date(2026, 11, 25, 23, 55).getTime()
  const load = () => messageActivity(file, console, () => clock)
  let stats = load()
  stats.record('received', 'qq', 'account-123456')
  stats.record('sent')
  stats.flush()
  assert.doesNotMatch(readFileSync(file, 'utf8'), /account-123456/)
  stats = load()
  stats.record('received', 'qq', 'account-123456')
  stats.record('received', 'other', 'account-123456')
  clock += 600000
  stats.record('received', 'qq', 'account-123456')
  const { hours, days } = stats.report()
  assert.equal(hours.length, 24)
  assert.equal(days.length, 24)
  assert.deepEqual(hours.slice(-3).map(h => h.dau), [null, 2, 1])
  clock += 3600000
  stats.record('received', 'qq', 'account-123456')
  stats.record('received', 'qq', 'second')
  clock += 3600000
  stats.flush()
  stats = load()
  assert.deepEqual(stats.report().hours.slice(-4).map(h => h.dau), [2, 1, 2, 2])
  assert.deepEqual(hours.slice(-2).map(h => [h.received, h.sent]), [[3, 1], [1, 0]])
  assert.deepEqual(days.slice(-2).map(d => d.users), [2, 1])
  clock += 25 * 86400000
  assert.ok(stats.report().days.every(d => !d.users))
  assert.ok(stats.report().hours.every(h => !h.received && !h.sent))
  stats.flush()
})
