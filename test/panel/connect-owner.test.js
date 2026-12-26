import test from 'node:test'
import assert from 'node:assert/strict'
import { registerConnectionRoutes } from '../../packages/app/panel/platform/connect.ts'
import { createOwnerPairing, ownerCode } from '../../src/core/bot/owner-pairing.ts'
import { normalize } from '../../src/core/config/state/normalize.ts'

function fixture() {
  let cfg = normalize({})
  const pairing = createOwnerPairing(() => cfg, next => { cfg = next })
  const routes = new Map()
  const bot = { instance: 'adapter', platform: 'qq', selfId: 'self', id: 'adapter', status: 'online' }
  const messages = []
  let cancelled = 0
  let phase = 'idle'
  const snapshot = () => ({ phase })
  registerConnectionRoutes({
    pairing, getConfig: () => cfg,
    http: { route: (path, handler) => routes.set(path, handler), readBody: req => req.body },
    mods: { failedAdapters: () => [], navigationRevision: () => 1, adapterCatalog: { list: () => [] } },
    adapterRegistry: { connections: () => [{ ...bot }], get: () => bot },
    qqScans: {}, biliScans: {},
    notRainMeow: { snapshot, start() { phase = 'downloading'; return snapshot() }, cancel() { phase = 'cancelled'; cancelled++ } },
  })
  bot.sendPrivateMessage = async (id, msg) => { messages.push([id, msg]) }
  const post = (path, body) => routes.get('/panel/' + path)({ method: 'POST', body })
  const owner = (action, recipient, code) => post('connect/owner', { ...bot, botId: bot.id, action, recipient, code })
  return { bot, pairing, messages, owner, post, config: () => cfg, cancelled: () => cancelled }
}

test('主动验证码仅通过私聊送达，仅在控制台对指定账号一次生效', async () => {
  const ui = fixture()
  const reply = await ui.owner('send', '123')
  assert.equal(reply.ok, true)
  assert.equal(reply.code, undefined)
  assert.equal(ui.messages[0][0], '123')
  const code = ownerCode(ui.messages[0][1])
  assert.ok(code)
  assert.equal(ui.pairing.redeem('qq', 'adapter', 'self', '456', code), false)
  assert.equal((await ui.owner('verify', '456', code)).ok, false)
  assert.equal((await ui.owner('verify', '123', 'wrong')).ok, false)
  assert.equal((await ui.owner('verify', '123', code)).ok, true)
  assert.equal((await ui.owner('verify', '123', code)).ok, false)
  assert.equal(ui.config().owners[0].userId, '123')
  assert.equal(ui.config().inboundAccess.privateUsers[0].id, '123')
})
test('私聊失败、过期、手动验证码都不能通过主动验证', async t => {
  t.mock.timers.enable({ apis: ['Date'] })
  const ui = fixture()
  const manual = await ui.owner('issue')
  assert.equal((await ui.owner('verify', '123', manual.code)).ok, false)
  await ui.owner('send', '123')
  t.mock.timers.tick(300001)
  assert.equal((await ui.owner('verify', '123', ownerCode(ui.messages[0][1]))).ok, false)
  ui.bot.sendPrivateMessage = async () => { throw Error('offline') }
  assert.equal((await ui.owner('send', '123')).ok, false)
  assert.equal(ui.config().owners.length, 0)
})
test('下载只接受本次接入的取消，前端失联后自动终止', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ui = fixture()
  const call = (path, requestId = 'a'.repeat(32)) => ui.post('qq-notrainmeow/' + path, { requestId })
  assert.equal((await call('init')).ok, true)
  await call('cancel', 'b'.repeat(32))
  t.mock.timers.tick(80000)
  await call('status')
  t.mock.timers.tick(80000)
  assert.equal(ui.cancelled(), 0)
  t.mock.timers.tick(10001)
  assert.equal(ui.cancelled(), 1)
  await call('init')
  await call('cancel')
  assert.equal(ui.cancelled(), 2)
})
