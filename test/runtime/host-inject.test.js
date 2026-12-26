import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from 'cordis'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

test('Cordis 按入口声明注入服务，启动后同时注册面板和工具复核', async (t) => {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-inject-'))
  const before = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const fake = createFakeDsh({ brain: async () => '' })
  const root = new Context()
  t.after(async () => {
    await root.fiber.dispose()
    await fake.dispose()
    if (before === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = before
  })
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    enabled: true, setupDone: true, workspaceDir: join(dir, 'workspace'),
  }))

  const services = { ...fake.ctx.services, sessions: {}, timer: { interval: fake.ctx.interval } }
  for (const name of ['agents', 'webServer', 'workspaceRegistry', 'attachments', 'systemPrompt', 'llm', 'tools'])
    services[name] = fake.ctx[name]
  await root.plugin((ctx) => {
    ctx.reflect.mixin('timer', ['interval'])
    for (const [name, value] of Object.entries(services)) ctx.provide(name, value)
  })
  const host = await import('../../dev.mjs')
  const fiber = root.plugin(host)
  const app = await fiber
  await app.ready
  assert.equal(fake.ctx.guards.size, 1)
  for (const path of ['/panel/bootstrap', '/state']) {
    const response = await fake.call(path, null, {}, '127.0.0.1')
    assert.equal(response.status, 200, path)
  }
  await fiber.dispose()
  assert.equal(fake.ctx.guards.size, 0)
})
