import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { once } from 'node:events'
import { gatewayAddress } from '../../packages/adapters/qq/onebot-v11/src/endpoint.ts'
import { registerOneBotPanel } from '../../packages/adapters/qq/onebot-v11/src/panel.ts'
import { inboundOf } from '../../packages/adapters/qq/onebot-v11/src/inbound.ts'
import { OneBotMessageEncoder } from '../../packages/adapters/qq/onebot-v11/src/message/encoder.ts'
import { isDefiniteFailure } from '../../src/core/bot/delivery.ts'
import { migrateOneBot } from '../../src/core/config/state/migrate-onebot.ts'
import { legacyOneBot as old, oneBotModule as id } from '../../src/core/config/state/onebot.ts'

test('网关诊断支持容器服务名、加密端口、IPv6，隐藏用户和令牌', () => {
  assert.deepEqual(gatewayAddress('wss://user:secret@onebot/proxy?access_token=abc'), {
    host: 'onebot', port: 443, local: false, ws: true, display: 'wss://onebot',
  })
  assert.equal(gatewayAddress('http://onebot').port, 80)
  assert.equal(gatewayAddress('ws://[::1]:3001').host, '::1')
  assert.equal(gatewayAddress('file:///etc'), undefined)
})

test('诊断探测实际绑定的端口，连接尚未核验登录时不报成功', async (t) => {
  const socket = net.createServer(c => c.end())
  const host = process.env.AURABOT_TEST_GATEWAY || '127.0.0.2'
  socket.listen(0, host)
  await once(socket, 'listening')
  t.after(() => socket.close())
  const routes = new Map()
  const endpoint = { wsUrl: `ws://${host}:${socket.address().port}/onebot?access_token=hidden` }
  registerOneBotPanel({ server: { get: (path, fn) => routes.set(path, fn), post() {} } },
    () => endpoint, () => ({ client: { state: 'connected' }, verified: false }), { snapshot: () => ({}) })
  const result = await routes.get('/diagnose')()
  assert.equal(result.items.find(item => item.id === 'ws-port').ok, true)
  assert.equal(result.ok, false)
  assert.match(result.problem, /核验/)
  assert.doesNotMatch(JSON.stringify(routes.get('/status')()), /hidden/)
})

test('语音转码失败可确定没有投递，不尝试调用网关', async () => {
  const encoder = new OneBotMessageEncoder({ user_id: '1' }, () => assert.fail('不能发出'),
    undefined, undefined, async () => { throw Error('缺少 FFmpeg') })
  await assert.rejects(encoder.send([{ type: 'record', data: { file: 'base64://YWJj' } }]), isDefiniteFailure)
})

test('私聊只在消息为空时使用 raw_message', () => {
  const input = { message_type: 'private', user_id: 1, raw_message: '备用' }
  for (const message of [undefined, [], ''])
    assert.deepEqual(inboundOf({ ...input, message }).elements, inboundOf({ ...input, message: '备用' }).elements)
  assert.doesNotMatch(JSON.stringify(inboundOf({ ...input, message: '原文' }).elements), /备用/)
})

test('旧配置空壳不替换新版账号，新旧令牌或收信范围冲突时保留原配置', () => {
  const settings = { wsUrl: 'ws://onebot', wsToken: 'a' }
  const cfg = { ext: { [old]: {}, [id]: settings }, modules: { [old]: { enabled: true } } }
  assert.ok(migrateOneBot(cfg))
  assert.equal(cfg.modules[id].legacyOneBotInstances, undefined)
  assert.equal(migrateOneBot(cfg), false)
  for (const input of [
    { ext: { [old]: settings, [id]: { ...settings, wsToken: 'b' } } },
    { ext: { [old]: settings }, adapterRanges: { [old]: {}, [old + '@b']: { private: false }, [id + '@b']: { private: true } } },
  ]) {
    const copy = structuredClone(input)
    assert.throws(() => migrateOneBot(input), /冲突/)
    assert.deepEqual(input, copy)
  }
})
