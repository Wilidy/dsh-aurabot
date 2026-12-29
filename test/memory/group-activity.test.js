import test from 'node:test'
import assert from 'node:assert/strict'
import { groupActivity } from '../../packages/modules/memory/activity.ts'
import { canReadGroup, sharingPolicy } from '../../src/chat/memory-sharing.ts'
import { roomKey } from '../../src/core/bot/room.ts'

const bot = { platform: 'qq', botId: 'instance' }
const target = (id, type = 'group') => ({ ...bot, type, id })
const owner = roomKey(target('owner', 'private'))
const A = target('A'), B = target('B'), C = target('C'), D = target('D')
function setup() {
  const choices = new Map()
  const cfg = sharingPolicy({
    persona: { current: 'fish' },
    owners: [{ ...bot, userId: 'owner' }, { ...bot, userId: 'admin', role: 4 }],
    inboundAccess: { groups: [A, B, C, D], privateUsers: [], blockedUsers: [] },
    memory: { sharing: 'owner' },
  }, { matchingPersonas: target => choices.get(target.id) ?? ['fish'] })
  const account = { selfId: 'one', status: 'online' }
  let time = new Date(2026, 10, 18, 23, 50).getTime()
  const service = groupActivity(() => cfg, () => account, () => time)
  const brief = (group = '') => service.brief(owner, account.selfId, 'fish', group)
  return { choices, cfg, service, brief, account, advance: ms => time += ms }
}

test('群动态按消息去重、跨午夜、统计去重人数，撤回与掉线不误报', () => {
  const { service, advance, brief, account } = setup()
  service.record(A, 'one', '1', 'u', true)
  service.record(A, 'one', '1', 'u', true)
  service.record(A, 'one', '2', 'one')
  service.record(A, 'one', 'out', '')
  advance(15 * 60000)
  service.record(A, 'one', '3', 'u')
  service.record(A, 'one', '4', 'v')
  assert.match(brief('A'), /近一小时":"3条\/2人","今日":"2条\/2人/)
  assert.doesNotMatch(brief('A'), /私密原文|技术开发/)
  service.invalidate({ ...bot, selfId: 'one', channelId: 'A', messageId: '1' })
  assert.match(brief('A'), /最近被提及":"未观测到/)
  advance(3600001)
  account.status = 'offline'
  assert.match(brief('A'), /账号离线.*近一小时":"0条\/0人","今日":"2条\/2人/s)
  advance(86400001)
  service.sweep()
  assert.doesNotMatch(brief('A'), /2条\/2人/)
})

test('策略在读取时核对来源、目标、账号和分群人格，仅向管理员和主人展示', () => {
  const { choices, cfg, service, account, brief } = setup()
  for (const t of [A, B, C, D, target('unlisted'), target('u', 'private')])
    service.record(t, 'one', '1', 'u', false, t.id + '名称')
  assert.match(brief('B'), /B名称/)
  assert.doesNotMatch(brief(), /unlisted|私密原文|u名称/)
  assert.match(brief('C'), /C名称/)
  for (const dst of [roomKey(A), roomKey(B), roomKey(target('u', 'private'))]) {
    assert.equal(service.brief(dst, 'one', 'fish'), '')
    assert.equal(canReadGroup(cfg, dst, roomKey(D), 'one', 'fish'), false)
  }
  const admin = roomKey(target('admin', 'private'))
  assert.match(service.brief(admin, 'one', 'fish'), /B名称/)
  assert.equal(canReadGroup(cfg, admin, roomKey(D), 'one', 'fish'), true)
  assert.equal(canReadGroup(cfg, owner, roomKey(B), 'one', 'fish'), true)
  assert.equal(canReadGroup(cfg, owner, roomKey(D), 'one', 'fish'), true)
  assert.equal(canReadGroup(cfg, owner, roomKey(D), '', 'fish'), false)
  assert.equal(canReadGroup(cfg, owner, roomKey({ ...D, botId: 'other' }), 'one', 'fish'), false)
  account.selfId = 'two'
  assert.doesNotMatch(brief(), /B名称|技术开发|1条\/1人/)
  account.selfId = 'one'
  choices.set('D', ['cat'])
  service.record(D, 'one', '2', 'v')
  assert.equal(brief('D'), '')
  assert.equal(canReadGroup(cfg, owner, roomKey(D), 'one', 'cat'), false)
  assert.equal(canReadGroup(cfg, owner, roomKey(D), 'one', 'fish'), false)
  cfg.memory.sharing = 'off'
  assert.equal(brief(), '')
})

test('同号频道的撤回不能抹去群消息', () => {
  const { service, brief } = setup()
  service.record(A, 'one', '1', 'u')
  const event = { ...bot, selfId: 'one', channelId: 'A', messageId: '1' }
  service.invalidate({ ...event, type: 'channel' })
  assert.match(brief('A'), /1条\/1人/)
  service.invalidate({ ...event, type: 'group' })
  assert.doesNotMatch(brief('A'), /1条\/1人/)
})

test('回拨日定时清理后仍保留本地今天凌晨的发言', t => {
  const previous = process.env.TZ
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous })
  process.env.TZ = 'America/New_York'
  const { cfg, account } = setup()
  let time = new Date(2026, 10, 1, 0, 5).getTime()
  const service = groupActivity(() => cfg, () => account, () => time)
  service.record(A, 'one', '1', 'u')
  time += 24.5 * 3600000
  service.sweep()
  assert.match(service.brief(owner, 'one', 'fish', 'A'), /今日":"1条\/1人/)
})
