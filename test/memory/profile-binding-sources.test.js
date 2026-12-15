import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boundSources } from '../../packages/modules/memory/account-follow.ts'
import { roomKey } from '../../src/core/bot/room.ts'

const key = (botId) => JSON.stringify(['qq', botId])
const target = { platform: 'qq', botId: 'new', key: key('new') }
const bot = (botId, platform = 'qq') => ({
  kind: 'bot',
  platform,
  botId,
  key: JSON.stringify([platform, botId]),
})

test('绑定了别的机器人：只接那一份，房间键从它的实例名改过来', () => {
  assert.deepEqual(
    boundSources({
      target,
      source: bot('old'),
      scopes: [key('old'), key('other')],
      stateOf: () => ({}),
    }),
    [{ scope: key('old'), fromBotIds: new Set(['old']) }],
  )
})

test('绑定成「只用自己的」、选的档案不存在、跨平台或指回自己时，什么都不接', () => {
  const scopes = [key('old'), key('new'), JSON.stringify(['discord', 'old'])]
  const none = (source) => boundSources({ target, source, scopes, stateOf: () => ({}) })
  assert.deepEqual(none({ kind: 'self' }), [])
  assert.deepEqual(none(bot('missing')), [])
  assert.deepEqual(none(bot('old', 'discord')), [])
  assert.deepEqual(none(bot('new')), [])
})

test('绑定默认机器人：接空作用域那份，房间键里出现过的实例名都改过来', () => {
  const state = {
    items: [
      { id: 'a', chatId: roomKey({ platform: 'qq', botId: 'legacy', type: 'group', id: '1' }) },
    ],
  }
  assert.deepEqual(
    boundSources({
      target,
      source: { kind: 'default' },
      scopes: ['', key('old')],
      stateOf: () => state,
    }),
    [{ scope: '', fromBotIds: new Set(['legacy']) }],
  )
  assert.deepEqual(
    boundSources({
      target,
      source: { kind: 'default' },
      scopes: [key('old')],
      stateOf: () => state,
    }),
    [],
  )
})
