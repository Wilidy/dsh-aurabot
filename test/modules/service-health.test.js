import test from 'node:test'
import assert from 'node:assert/strict'
import { serviceHealth } from '../../src/core/module/kernel/service-health.ts'

test('服务实际执行成功才就绪，重载和改配置使结果失效', async () => {
  let finish
  const rec = {
    exports: {
      testService: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    },
  }
  const live = new Map([['voice', rec]])
  const config = { voice: { backend: 'first' } }
  const probes = serviceHealth(live, () => config)
  assert.equal(probes.state('voice'), 'untested')
  const pending = probes.test('voice')
  assert.equal(probes.state('voice'), 'testing')
  assert.equal((await probes.test('voice')).ok, false)
  finish()
  assert.equal((await pending).ok, true)
  assert.equal(probes.state('voice'), 'ready')
  config.voice.backend = 'next'
  assert.equal(probes.state('voice'), 'untested')
  rec.exports.testService = async () => {
    throw Error('服务离线')
  }
  probes.refresh()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(probes.state('voice'), 'untested')
  assert.equal((await probes.test('voice')).ok, false)
  assert.equal(probes.state('voice'), 'failed')
  assert.equal(probes.reason('voice'), '服务离线')
  live.delete('voice')
  assert.equal(probes.state('voice'), 'untested')
})

test('服务显式报告未就绪时显示失败', async () => {
  const rec = {
    def: { kind: 'service' },
    exports: { serviceReady: () => true, testService: () => ({ ok: false, message: '未配置' }) },
  }
  const health = serviceHealth(new Map([['svc', rec]]), () => ({}))
  assert.deepEqual(await health.test('svc'), { ok: false, message: '未配置' })
  assert.equal(health.state('svc'), 'failed')
})

test('修改其他服务配置不会重测 Silk，旧实例的检测不能覆盖新结果', async () => {
  const config = { local: {}, ext: {} }
  let finish
  let calls = 0
  const live = new Map([
    [
      'silk',
      {
        def: { kind: 'service' },
        exports: {
          testService() {
            calls++
            return new Promise((resolve) => {
              finish = resolve
            })
          },
        },
      },
    ],
  ])
  const health = serviceHealth(live, () => config)
  const previous = health.test('silk')
  config.local.image = true
  config.ext['dsh-image'] = { enabled: true }
  health.refresh()
  assert.equal(calls, 1)
  live.set('silk', { def: { kind: 'service' }, exports: { serviceReady: () => true } })
  assert.equal((await health.test('silk')).ok, true)
  finish(false)
  assert.equal((await previous).ok, false)
  assert.equal(health.state('silk'), 'ready')
  assert.equal(health.reason('silk'), undefined)
})

test('新内核复用同配置的磁盘记录，配置变化、重叠请求和实例隔离', async (t) => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-health-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'marks.json')
  let checks = 0,
    calls = 0
  const rec = {
    moduleId: 'gen',
    def: { kind: 'service' },
    exports: {
      checkService() {
        checks++
        return true
      },
      testService() {
        calls++
        return true
      },
    },
  }
  const cfg = { ext: { gen: { token: 'example-secret' } } }
  const live = new Map([
    ['gen', rec],
    ['gen@two', { ...rec, instance: 'two' }],
  ])
  const open = () =>
    serviceHealth(
      live,
      () => cfg,
      () => {},
      file,
    )
  let h = open()
  h.initialize('gen')
  await h.test('gen')
  h = open()
  h.initialize('gen')
  h.initialize('gen@two')
  assert.equal(h.state('gen'), 'ready')
  assert.equal(h.state('gen@two'), 'configured')
  assert.deepEqual([checks, calls], [2, 1])
  const old = h.begin('gen', rec),
    fresh = h.begin('gen', rec)
  fresh('ready')
  old('failed', 'late 502')
  assert.equal(h.state('gen'), 'ready')
  cfg.ext.gen.token = 'second-secret'
  h.refresh()
  fresh('failed', 'late 503')
  assert.equal(h.state('gen'), 'configured')
  assert.equal(h.reason('gen'), undefined)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /example-secret|second-secret/)
})

test('框架升级后重新检查内置浏览器，不沿用旧驱动的报错', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-browser-health-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const live = new Map([['browser', {
    source: 'builtin',
    def: { version: '2.0.0' },
    exports: { checkService: () => true, testService() { throw Error('old driver') } },
  }]])
  const open = (version) => {
    const health = serviceHealth(live, () => ({}), undefined, join(dir, 'marks.json'), undefined, version)
    health.initialize('browser')
    return health
  }
  await open('2.0.0-beta.38').test('browser')
  assert.equal(open('2.0.0-beta.38').reason('browser'), 'old driver')
  const upgraded = open('2.0.0-beta.40')
  assert.equal(upgraded.state('browser'), 'configured')
  assert.equal(upgraded.reason('browser'), undefined)
})
