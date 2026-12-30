import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { canvasTree } from '../../src/core/config/state/files.ts'

test('主人沙盒私聊核对两份同名设备工具，只调用客厅实例，普通用户无权查看配置', async t => {
  const root = tempV2Dir(join(tmpdir(), 'canvas-tools-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const turns = []
  const inspect = 'aura-tool-inspect_tool_config'
  const fake = createFakeDsh({ brain: async ({ offeredTools, callTool }) => {
    const names = await offeredTools()
    const devices = names.filter(name => name.startsWith('aura-tool-device_status'))
    const result = { devices, inspect: names.includes(inspect), configs: [], calls: [] }
    if (result.inspect) for (const tool of devices) {
      const info = await callTool(inspect, { tool })
      result.configs.push(info)
      if (info?.config?.room === '客厅') result.calls.push(await callTool(tool, {}))
    }
    turns.push(result)
    return '<message>已核对设备</message>'
  } })
  t.after(() => {
    fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const name = 'room-probe'
  const folder = join(root, 'modules', name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'package.json'), JSON.stringify({
    name, type: 'module', main: 'index.mjs', aurabot: { api: 3 },
  }))
  writeFileSync(join(folder, 'index.mjs'), `
    import { Schema } from 'aurabot'
    export const reusable = true
    export const config = Schema.object({
      room: Schema.string(), host: Schema.string(), pin: Schema.string().role('secret'),
    })
    export function apply(ctx, options) {
      ctx.tool({ name: 'device_status', description: '读取设备状态',
        execute: () => ({ ok: true, host: options.host }) })
    }
  `)
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, ownerLevel: 'full', modules: { [name]: { enabled: true } },
    ext: { [name]: { room: '卧室', host: '192.0.2.1', pin: 'private-1', instances: [
      { id: 'living', enabled: true, detached: true, config: { room: '客厅', host: '192.0.2.2', pin: 'private-2' } },
    ] } },
    owners: [{ platform: 'sandbox', userId: '10001' }],
    chat: { maxInputWaitSec: 1 },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const debug = () => JSON.stringify({ turns, logs: fake.logs.slice(-12) })
  for (const key of [name, name + '@living']) assert.ok(app.modules.running(key), key + debug())
  let state
  for (let i = 0; i < 120; i++) {
    state = await (await fake.call('/sandbox/status')).json()
    if (state.connected) break
    await delay(100)
  }
  assert.ok(state.connected, debug())
  async function send(userId) {
    const count = turns.length
    const res = await fetch(state.url + '/_sandbox/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'private', userId, userName: userId, text: '查一查客厅电视' }),
    })
    assert.ok(res.ok, debug())
    for (let i = 0; i < 200 && turns.length === count; i++) await delay(100)
    assert.equal(turns.length, count + 1, debug())
    return turns[count]
  }
  const owner = await send('10001')
  assert.equal(new Set(owner.devices).size, 2, debug())
  const ids = canvasTree().instances.filter(row => row.moduleId === name).map(row => row.id)
  assert.deepEqual(owner.configs.map(item => item?.instance).sort(), ids.sort(), debug())
  assert.doesNotMatch(JSON.stringify(owner), /private-|pin/)
  assert.deepEqual(owner.calls, [{ ok: true, host: '192.0.2.2' }])
  assert.equal((await send('10002')).inspect, false, debug())
})
