import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PROFILE_DEFAULT,
  PROFILE_SELF,
  changedProfileBindings,
  normalizeProfileBindings,
  profileBindingOf,
  profileSource,
  withProfileBinding,
} from '../../src/core/bot/profile-bindings.ts'

const key = (platform, botId) => JSON.stringify([platform, botId])
const row = (botId, profile, platform = 'qq') => ({ platform, botId, profile })

test('档案绑定只认同一个平台下的另一个机器人，或「只用自己的」「默认机器人」', () => {
  assert.deepEqual(profileSource(row('a', PROFILE_SELF)), { kind: 'self' })
  assert.deepEqual(profileSource(row('a', PROFILE_DEFAULT)), { kind: 'default' })
  assert.deepEqual(profileSource(row('a', key('qq', 'b'))), {
    kind: 'bot',
    platform: 'qq',
    botId: 'b',
    key: key('qq', 'b'),
  })
  assert.equal(profileSource(row('a', key('discord', 'b'))), null, '跨平台不行')
  assert.equal(profileSource(row('a', key('qq', 'a'))), null, '不能绑回自己')
  assert.equal(profileSource(row('a', 'nonsense')), null)
  assert.equal(profileSource(undefined), null)
})

test('清理配置里的档案绑定：去掉无效的，同一个连接只留最后一条', () => {
  assert.deepEqual(normalizeProfileBindings(undefined), [])
  assert.deepEqual(normalizeProfileBindings({}), [])
  assert.deepEqual(
    normalizeProfileBindings([
      null,
      { platform: 'qq' },
      row('a', key('qq', 'b')),
      row('a', key('qq', 'a')),
      row('c', key('discord', 'd')),
      { platform: ' qq ', botId: ' a ', profile: PROFILE_SELF },
      row('e', PROFILE_DEFAULT),
    ]),
    [row('a', PROFILE_SELF), row('e', PROFILE_DEFAULT)],
  )
})

test('设置和清空某个连接的档案绑定，不影响别的连接', () => {
  let rows = withProfileBinding([], 'qq', 'a', key('qq', 'b'))
  rows = withProfileBinding(rows, 'qq', 'c', PROFILE_SELF)
  assert.deepEqual(rows, [row('a', key('qq', 'b')), row('c', PROFILE_SELF)])
  assert.deepEqual(profileBindingOf({ profileBindings: rows }, 'qq', 'a'), row('a', key('qq', 'b')))
  assert.equal(profileBindingOf({ profileBindings: rows }, 'discord', 'a'), undefined)
  rows = withProfileBinding(rows, 'qq', 'a', null)
  assert.deepEqual(rows, [row('c', PROFILE_SELF)])
  assert.deepEqual(withProfileBinding(rows, 'qq', 'c', ''), [])
})

test('找出两份配置之间绑定有变化的连接', () => {
  const before = [row('a', key('qq', 'b')), row('c', PROFILE_SELF)]
  const after = [row('a', key('qq', 'd')), row('c', PROFILE_SELF), row('e', PROFILE_SELF)]
  assert.deepEqual(
    changedProfileBindings(after, before).map((x) => x.botId),
    ['a', 'e'],
  )
  assert.deepEqual(
    changedProfileBindings([], before).map((x) => x.botId),
    ['a', 'c'],
  )
  assert.deepEqual(changedProfileBindings(before, before), [])
  assert.deepEqual(changedProfileBindings(undefined, undefined), [])
})
