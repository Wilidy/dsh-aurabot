import test from 'node:test'
import assert from 'node:assert/strict'
import { resetAccounts } from '../../client/core/ui/reset-accounts.ts'
import { registerDiagnostics } from '../../packages/app/panel/platform/diagnostics.ts'

test('自测只发送到所选在线账号绑定的主人，发送前重新核对登录和授权', async () => {
  const routes = new Map()
  const accounts = ['home', 'work'].map((id) => ({
    id,
    platform: 'matrix',
    selfId: id,
    status: 'online',
  }))
  const config = { enabled: true, owners: [{ platform: 'matrix', userId: '@alice' }] }
  const sent = []
  let beforeSend = () => {}
  registerDiagnostics({
    http: { route: (path, fn) => routes.set(path, fn), readBody: (req) => req.body },
    getConfig: () => config,
    connections: () => accounts,
    mods: {},
    hub: {
      sendText: (room, _body, _reply, _missed, _user, opts) => {
        assert.equal(opts.queue, false)
        beforeSend()
        if (!opts.isCurrent()) return null
        sent.push(room)
        return { id: 'received' }
      },
    },
  })
  const post = (target) => routes.get('/test-send')({ method: 'POST', body: { target } })
  const work = {
    selfId: accounts[1].selfId,
    platform: 'matrix',
    botId: 'work',
    type: 'private',
    id: '@alice',
  }
  for (const target of [
    undefined,
    { ...work, type: 'group' },
    { ...work, id: 'outsider' },
    { ...work, platform: 'other' },
  ]) {
    assert.equal((await post(target)).ok, false)
  }
  assert.equal((await post(work)).ok, true)
  config.debug = true
  assert.equal((await post(work)).ok, false)
  config.debug = false
  config.owners = [{ platform: 'matrix', botId: 'work', userId: '@alice' }]
  accounts[1].status = 'offline'
  assert.equal((await post(work)).ok, false)
  accounts[1].status = 'online'
  beforeSend = () => {
    accounts[1].selfId = 'changed'
  }
  assert.equal((await post(work)).ok, false)
  beforeSend = () => {
    config.owners = []
  }
  assert.equal((await post(work)).ok, false)
  assert.deepEqual(sent, ['private:%40alice#matrix/work'])
})

test('只有概览明确请求且归档全部成功、登录未变化时才重置用量', async () => {
  const routes = new Map()
  const bot = { id: 'bot', platform: 'qq', selfId: 'a' }
  const calls = []
  let archive = () => ({ ok: false, message: '部分失败' })
  registerDiagnostics({
    http: { route: (path, fn) => routes.set(path, fn), readBody: (req) => req.body },
    getConfig: () => ({}),
    connections: () => [bot],
    mods: {},
    hub: { resetSessions: () => archive() },
    resetCounters: async (account) => {
      calls.push(account)
      return true
    },
  })
  const body = { platform: 'qq', botId: 'bot', selfId: 'a' }
  const reset = (resetUsage) =>
    routes.get('/sessions/reset')({ method: 'POST', body: { ...body, resetUsage } })
  assert.equal((await reset(true)).ok, false)
  archive = () => ({ ok: true, message: '归档完成' })
  assert.equal((await reset()).ok, true)
  assert.deepEqual(calls, [])
  assert.equal((await reset(true)).ok, true)
  assert.deepEqual(calls, [body])
  archive = () => {
    bot.selfId = 'b'
    return { ok: true }
  }
  assert.equal((await reset(true)).ok, false)
  assert.equal(calls.length, 1)
})

test('批量重开逐账号请求重置用量，去重并跳过沙盒，忙碌或连接失败不影响其余账号', async () => {
  const a = { id: 'a', platform: 'qq', selfId: '123' }
  const calls = []
  const rows = [a, a, { ...a, platform: 'sandbox' }, { ...a, platform: 'other' }, { id: 'b', platform: 'qq' }]
  const report = await resetAccounts(rows, async (path, body) => {
    assert.equal(path, '/sessions/reset')
    calls.push(body)
    if (body.platform === 'other') throw Error('断开')
    return body.botId === 'a' ? { ok: false, message: '忙碌' } : { ok: true }
  })
  assert.deepEqual(report, { done: 1, failed: ['a（qq）忙碌', 'a（other）断开'] })
  assert.deepEqual(calls, [
    { platform: 'qq', botId: 'a', selfId: '123', resetUsage: true },
    { platform: 'other', botId: 'a', selfId: '123', resetUsage: true },
    { platform: 'qq', botId: 'b', selfId: '', resetUsage: true },
  ])
})

test('批量归档期间机器人从未登录变成登录，跳过刚上线的身份', async () => {
  const routes = new Map()
  registerDiagnostics({
    http: { route: (path, fn) => routes.set(path, fn), readBody: (req) => req.body },
    getConfig: () => ({}), connections: () => [{ platform: 'qq', id: 'a', selfId: 'new' }],
    mods: {}, hub: { resetSessions: () => assert.fail('不应归档其他身份') },
  })
  const body = { platform: 'qq', botId: 'a', selfId: '' }
  assert.equal((await routes.get('/sessions/reset')({ method: 'POST', body })).ok, false)
})
