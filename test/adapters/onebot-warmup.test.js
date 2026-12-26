import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWarmup } from '../../packages/adapters/qq/onebot-v11/src/warmup.ts'

test('仅本机 OneBot 预热期间探测，连接、停止、超时均取消，断开可重新注册', async (t) => {
  let url = 'ws://127.0.0.1:3001'
  let probe,
    starts = 0,
    stops = 0
  const w = createWarmup(
    () => url,
    { info() {}, debug() {} },
    (fn) => {
      starts++
      probe = fn
      return () => {
        stops++
      }
    },
  )
  assert.equal(starts, 0)
  w.state('connecting')
  w.state('disconnected')
  w.state('connecting')
  assert.equal(starts, 1)
  w.state('connected')
  assert.equal(stops, 1)
  assert.equal(w.snapshot().since, 0)
  w.state('disconnected')
  assert.equal(starts, 2)
  t.mock.method(Date, 'now', () => w.snapshot().since + 300000)
  await probe()
  assert.equal(stops, 2)
  w.state('connecting')
  assert.equal(starts, 2)
  w.state('stopped')
  url = 'ws://gateway.example:3001'
  w.state('connecting')
  assert.equal(starts, 2)
  w.state('unconfigured')
  url = 'ws://localhost:3001'
  w.state('connecting')
  w.state('stopped')
  assert.equal(starts, 3)
  assert.equal(stops, 3)
})
