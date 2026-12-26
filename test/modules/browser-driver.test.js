import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { browserDriver } from '../../packages/modules/browser/driver.ts'
import { apply } from '../../packages/modules/browser/index.ts'
import { browserStatus } from '../../src/core/runtime/browser.ts'

test('宿主将 debug 包装为默认导出时，浏览器服务能独立启动并截图', async (t) => {
  const require = createRequire(import.meta.url)
  const fromPuppeteer = createRequire(require.resolve('puppeteer-core'))
  const debug = fromPuppeteer('debug')
  const entry = fromPuppeteer.cache[fromPuppeteer.resolve('debug')]
  const wrapped = { default: debug }
  entry.exports = wrapped
  t.after(() => { entry.exports = debug })
  await assert.rejects(import('puppeteer-core'), /debug_\d+\.default\) is not a function/)
  const first = browserDriver()
  assert.equal(first, browserDriver())
  assert.equal(typeof (await first).launch, 'function')
  assert.equal(entry.exports, wrapped)
  const status = browserStatus()
  if (process.env.GITHUB_ACTIONS) {
    assert.ok(status.found, status.message)
    assert.equal(status.path, process.env.AURABOT_BROWSER)
  }
  if (!status.found) return
  let dispose
  const api = apply({
    root: { config: { browser: {} } },
    scope: { isActive: true },
    on: (_, fn) => { dispose = fn },
    provide() {},
    setInterval: () => () => {},
  })
  t.after(() => dispose())
  try {
    await api.testService()
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const sandboxLimited =
      /No usable sandbox|FATAL.*zygote|user namespace|AppArmor/i.test(reason)
    if (!process.env.GITHUB_ACTIONS || !sandboxLimited) throw error
  }
})
