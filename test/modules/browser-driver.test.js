import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { browserDriver } from '../../packages/modules/browser/driver.ts'
import { apply } from '../../packages/modules/browser/index.ts'
import { browserStatus } from '../../src/core/runtime/browser.ts'

test('宿主加载 debug 冲突时，浏览器服务复用独立驱动并能启动和截图', async (t) => {
  const entry = import.meta.resolve('puppeteer-core')
  const hooks = registerHooks({
    load(url, context, next) {
      if (url === entry) throw new TypeError('(0, debug_1.default) is not a function')
      return next(url, context)
    },
  })
  t.after(() => hooks.deregister())
  await assert.rejects(import('puppeteer-core'), /debug_1\.default\) is not a function/)
  const first = browserDriver()
  assert.equal(first, browserDriver())
  assert.equal(typeof (await first).launch, 'function')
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
