import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { tempV2Dir } from '../helpers/v2-data.js'

async function until(check, timeout = 3000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await delay(25)
  }
  assert.fail('等待状态变化超时')
}

test('插件和机器人开关独立控制注册、外部连接与沙盒；卸载写入实时和归档日志', async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-host-switch-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const fake = createFakeDsh({ brain: async () => '<message>收到</message>' })
  t.after(() => {
    fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const id = 'probe'
  const path = join(root, 'modules', id)
  mkdirSync(path, { recursive: true })
  writeFileSync(
    join(path, 'package.json'),
    JSON.stringify({ name: id, type: 'module', main: 'index.mjs', aurabot: { api: 3 } }),
  )
  writeFileSync(
    join(path, 'index.mjs'),
    `
    export const name = 'probe'
    export function apply(ctx) {
      ctx.root.update(cfg => ({ ...cfg, modules: { ...cfg.modules, song: { enabled: true } } }))
      ctx.command('hostprobe', session => session.send('pong'))
      ctx.middleware(async (session, next) => session.content === 'hostmiddleware' ? session.send('middleware') : next())
    }
  `,
  )
  writeFileSync(join(path, '.aurabot-source.json'), JSON.stringify({ id, version: '1.0.0' }))
  const transport = join(root, 'modules', 'transport-probe')
  mkdirSync(transport, { recursive: true })
  writeFileSync(
    join(transport, 'package.json'),
    JSON.stringify({
      name: 'transport-probe',
      type: 'module',
      main: 'index.mjs',
      aurabot: {
        api: 3,
        kind: 'adapter',
        platforms: ['external'],
        settings: [{ key: 'endpoint', type: 'text' }],
      },
    }),
  )
  writeFileSync(
    join(transport, 'index.mjs'),
    `
    export const name = 'transport-probe'
    export const kind = 'adapter'
    export async function apply(ctx) {
      await ctx.adapter({ platform: 'external', connect: async () => ({ platform: 'external', id: 'bot', selfId: 'bot',
        status: 'online', sendMessage: async () => [], sendPrivateMessage: async () => [], supports: () => false }) })
    }
  `,
  )
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      modules: {
        'owner-commands': { enabled: false },
        song: { enabled: false },
        chat: { enabled: false },
      },
      ext: { 'owner-commands': { state: true }, sandbox: { platform: 'local-test' } },
    }),
  )
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const call = async (route, data) => (await fake.call(route, data)).json()
  const save = async (patch) => assert.notEqual((await call('/save', patch)).ok, false)
  const cmds = () => app.modules.commands()
  assert.equal(
    cmds().some((c) => c.name === 'state'),
    false,
  )
  assert.equal(app.modules.has(id), false)
  const adapter = (await call('/panel/adapters')).adapters.find((a) => a.id === 'transport-probe')
  assert.equal(adapter.fields[0].key, 'endpoint')
  await save({
    modules: {
      [id]: { enabled: true },
      'transport-probe': { enabled: true },
      'owner-commands': { enabled: true },
    },
  })
  assert.deepEqual(
    cmds()
      .filter((c) => c.name === 'state')
      .map((c) => c.module),
    ['owner-commands'],
  )
  await until(() => app.bots.get('bot', 'external'))
  assert.equal(app.modules.has('song'), false)
  assert.equal(app.modules.has('chat'), true, '旧聊天开关不阻止适配器的对话能力')
  assert.equal(app.modules.has('adapter-sandbox'), true)
  await save({ enabled: false, modules: { 'owner-commands': { enabled: false } } })
  assert.equal(app.bots.get('bot', 'external'), undefined)
  assert.equal(
    cmds().some((c) => c.name === 'state'),
    false,
  )
  assert.equal(cmds().length, 0)
  assert.equal(app.bots.list().length, 0)
  assert.ok(app.modules.status().every((m) => !m.running))
  assert.equal((await call('/sandbox/status')).code, 'DISABLED')
  await save({ enabled: true })
  assert.equal(cmds().filter((c) => c.name === 'hostprobe').length, 1)
  assert.equal(app.modules.has('owner-commands'), false)
  const sandbox = await until(async () => {
    const s = await call('/sandbox/status')
    return s.connected && s
  })
  const send = (text, kind = 'group') =>
    fetch(sandbox.url + '/_sandbox/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, kind, userId: 'admin' }),
    })
  const output = async () =>
    (await (await fetch(sandbox.url + '/_sandbox/state')).json()).messages.filter(
      (m) => m.direction === 'out',
    )
  for (const [input, expected] of [
    ['/hostprobe', 'pong'],
    ['hostmiddleware', 'middleware'],
  ]) {
    assert.ok((await send(input)).ok)
    await until(async () => (await output()).some((m) => m.content.includes(expected)))
  }
  await save({ modules: { [id]: { enabled: false } } })
  assert.equal(
    cmds().some((c) => c.name === 'hostprobe'),
    false,
  )
  const before = (await output()).length
  await send('/hostprobe')
  await send('hostmiddleware')
  await send('/state')
  await delay(120)
  assert.equal((await output()).length, before)
  assert.equal(app.modules.has('chat'), true)
  assert.equal((await call('/save', { modules: { chat: { enabled: true } } })).code, 'retired_settings')
  await save({ merge: { enabled: false } })
  await until(() => app.modules.has('chat'))
  assert.ok((await send('能收到我的消息吗', 'private')).ok)

  await until(
    async () => (await output()).some((m) => m.kind === 'private' && m.content.includes('收到')),
    20000,
  )
  assert.ok(
    fake.turns.some(
      (turn) =>
        turn.userText.includes('能收到我的消息吗') && turn.reply === '<message>收到</message>',
    ),
  )
  await save({ enabled: true })
  await until(() => app.bots.get('bot', 'external'))
  assert.equal(app.modules.has(id), false)
  assert.ok((await call('/modules/community/remove', { id })).ok)
  const logs = await call('/logs?area=modules')
  assert.ok(logs.entries.some((line) => line.text.includes('已卸载插件「probe」')))
  const files = await call('/logs/files')
  const tail = await call('/logs/tail?name=' + encodeURIComponent(files.files[0].name))
  assert.ok(tail.lines.some((line) => line.includes('已卸载插件「probe」')))
})
