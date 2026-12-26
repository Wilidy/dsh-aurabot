import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { tempV2Dir } from '../helpers/v2-data.js'

async function until(check) {
  const deadline = Date.now() + 5000
  while (!check() && Date.now() < deadline) await delay(10)
  assert.ok(check())
}

test('总闸：冷启动不执行插件代码，停机回收定时调用、中止模型流，重开不复用旧接口', async (t) => {
  const previous = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'aurabot-master-'))
  process.env.AURABOT_DATA_DIR = root
  const fake = createFakeDsh({ brain: async () => 'ok' })
  const probe = globalThis.__auraPowerTest = { imports: 0, starts: 0, stops: 0, ticks: 0, calls: 0 }
  t.after(async () => {
    await fake.dispose()
    delete globalThis.__auraPowerTest
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const dir = join(root, 'modules', 'meter')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'meter', main: 'index.mjs', type: 'module', aurabot: { api: 3 },
  }))
  writeFileSync(join(dir, 'index.mjs'), `
    const probe = globalThis.__auraPowerTest
    probe.imports++
    export function apply(ctx) {
      probe.starts++
      probe.generate = () => ctx.llm.generate({ text: 'tick' })
      ctx.setInterval(async () => {
        probe.ticks++
        await ctx.llm.generate({ text: 'tick' })
      }, 30)
      ctx.on('dispose', () => { probe.stops++ })
    }
  `)
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: false, setupDone: true, bridge: { dshTools: true }, modules: { meter: { enabled: true } },
  }))
  fake.ctx.llm.stream = async function* (params) {
    probe.calls++
    if (params.system === 'hold') {
      probe.signal = params.signal
      await new Promise((resolve) => params.signal.addEventListener('abort', resolve, { once: true }))
      return
    }
    yield { type: 'text-delta', text: 'ok' }
  }
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const call = async (path, data) => (await fake.call(path, data)).json()
  const toggle = async (enabled) => {
    const result = await call('/save', { enabled })
    assert.ok(result.ok, result.message)
    assert.equal(result.config.enabled, enabled)
  }
  const idle = async () => {
    const before = [probe.ticks, probe.calls, probe.starts, probe.imports]
    assert.ok(app.modules.status().every((m) => !m.running))
    assert.equal(app.modules.services.get('llm'), null)
    assert.equal(app.modules.tasks().length, 0)
    assert.equal(app.modules.commands().length, 0)
    assert.equal(fake.variables.size, 0)
    assert.equal(fake.ctx.globalTools.size, 0)
    assert.equal((await app.bridge.ops.think({ prompt: 'test' })).ok, false)
    assert.equal((await app.bridge.ops.call({ module: 'meter', method: 'test' })).ok, false)
    assert.equal(app.bots.list().length, 0)
    assert.equal((await call('/model/ping', {})).code, 'DISABLED')
    assert.equal((await call('/debug/say', { text: 'test' })).code, 'DISABLED')
    assert.equal((await call('/panel/bootstrap')).controls.enabled, false)
    await app.modules.sync()
    await app.modules.reload('meter')
    await delay(140)
    assert.deepEqual([probe.ticks, probe.calls, probe.starts, probe.imports], before)
  }
  await idle()
  assert.equal(probe.imports, 0)
  assert.equal(probe.calls, 0)
  await toggle(true)
  assert.ok(fake.ctx.globalTools.size > 0)
  await until(() => probe.calls > 0)
  assert.ok(app.modules.tasks().some(t => t.owner === 'meter'))
  assert.ok((await call('/logs/tasks')).tasks.some(t => t.owner === 'meter'))
  const old = probe.generate
  const llm = app.modules.services.get('llm')
  const pending = assert.rejects(llm.generate({ system: 'hold', text: 'wait' }), { name: 'AbortError' })
  await until(() => probe.signal)
  await toggle(false)
  await pending
  assert.equal(probe.signal.aborted, true)
  assert.equal(probe.stops, 1)
  await idle()
  const count = probe.calls
  await toggle(true)
  await assert.rejects(async () => old())
  await assert.rejects(llm.generate({ text: 'stale' }))
  await until(() => probe.calls > count)
  assert.equal(probe.starts, 2)
  await toggle(false)
  assert.equal(probe.stops, 2)
  await idle()

  for (const enabled of [true, false, true, false]) {
    app.setConfig({ ...app.getConfig(), enabled })
  }
  await idle()
  assert.equal(probe.starts, 2)
  await toggle(true)
  assert.equal(probe.starts, 3)
  await toggle(false)
  assert.equal(probe.stops, 3)
})
