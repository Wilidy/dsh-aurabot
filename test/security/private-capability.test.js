import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../../src/core/config/index.ts'

test('保留私聊白名单并清除旧的私聊媒体授权', () => {
  const chat = { kind: 'private', platform: 'qq', botId: 'first', userId: '12345' }
  const cfg = normalize({
    inboundAccess: {
      privateUsers: [{ platform: chat.platform, botId: chat.botId, id: chat.userId }],
    },
    capabilityAllow: { image: ['12345', '99999'], song: ['12345'] },
  })
  assert.equal('capabilityAllow' in cfg, false)
  assert.equal(cfg.inboundAccess.privateUsers[0].id, chat.userId)
})
