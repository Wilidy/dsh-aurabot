import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { bustCache } from '../../client/core/api/api.ts'
import { notifyUsageChanged, watchTokenTotal } from '../../client/tabs/overview/token-total.ts'

test('首页 Token 合并连发、串行读取、后台暂停，退出后移除订阅与定时器', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const doc = Object.assign(new EventTarget(), { hidden: false })
  const values = []
  let calls = 0, resume
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  globalThis.document = doc
  let stop
  t.after(() => {
    stop?.()
    if (original) Object.defineProperty(globalThis, 'document', original)
    else delete globalThis.document
    bustCache()
  })
  t.mock.method(globalThis, 'fetch', async () => {
    const totalTokens = 16800 + ++calls
    if (calls === 2) await new Promise(resolve => { resume = resolve })
    return { json: () => ({ ok: true, ranges: { all: { totalTokens } } }) }
  })
  stop = watchTokenTotal(n => values.push(n))
  await flush()
  assert.deepEqual(values, [16801])
  for (let i = 0; i < 5; i++) notifyUsageChanged()
  t.mock.timers.tick(701)
  assert.equal(calls, 2)
  notifyUsageChanged()
  t.mock.timers.tick(3000)
  assert.equal(calls, 2)
  resume()
  await flush()
  t.mock.timers.tick(701)
  await flush()
  assert.deepEqual(values, [16801, 16802, 16803])
  doc.hidden = true
  notifyUsageChanged()
  t.mock.timers.tick(61000)
  assert.equal(calls, 3)
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  await flush()
  assert.equal(values.at(-1), 16804)
  notifyUsageChanged()
  stop()
  stop = null
  notifyUsageChanged()
  doc.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(61000)
  await flush()
  assert.equal(calls, 4)
  assert.equal(values.length, 4)
})
