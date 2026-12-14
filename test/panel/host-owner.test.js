import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHttp } from '../../packages/app/http.ts'
import { registerV1Migration } from '../../packages/app/panel/system/v1-migration.ts'
import { isHostOwner } from '../../src/core/runtime/host-owner.ts'

test('沿用宿主认证身份读取版本和确认回退，非所有者不能操作', async (t) => {
  const dev = process.env.AURABOT_DEV
  delete process.env.AURABOT_DEV
  t.after(() => { if (dev !== undefined) process.env.AURABOT_DEV = dev })
  const routes = new Map()
  const executed = []
  const manager = {
    listBundles: () => [{ name: 'dsh-aurabot-qq', installed: true, availability: 'profile', version: '2.0.0-beta.34' }],
    installBundle(file, options) {
      executed.push([file, options.expected.version])
      return { application: 'restart-required' }
    },
  }
  const admit = t.mock.fn(() => { throw Error('cannot get property "connection.authentication" without inject') })
  const ctx = {
    effect: (fn) => fn(),
    get: (key) => ({ connection: { admit }, pluginManager: manager })[key],
    webServer: { register: (route) => routes.set(route.path, route.handler) },
  }
  const getConfig = () => ({ enabled: true })
  const prefix = '/aurabot/api'
  const http = createHttp({
    ctx, prefix, getConfig, log: console,
    getMods: () => ({ routeAccess: () => 'panel', handle: (_, req) => ({ owner: isHostOwner(ctx, req) }) }),
  })
  registerV1Migration({
    http, ctx, getConfig, hub: { busy: () => false },
    checkUpdate: async () => ({ ok: true, channel: 'development', newer: true, commit: 'b'.repeat(40), latest: '2.0.0-beta.34' }),
    prepareV1: async () => ({ file: 'checked-v1.tgz', version: '1.3.3' }),
  })
  const request = async (path, peer, body) => {
    const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), {
      method: body ? 'POST' : 'GET', url: prefix + path,
      headers: { host: 'localhost', 'content-type': 'application/json' },
      peer: { principal: { kind: 'owner' } },
    })
    let result
    await (routes.get(req.url) || routes.get(prefix))(req, { end(data) { result = JSON.parse(data) } }, peer)
    return result
  }
  const owner = { principal: { kind: 'owner' } }
  const guest = { principal: { kind: 'guest' } }
  const versions = '/panel/v2/versions'
  const rollback = '/panel/v1/rollback'
  const confirm = { confirm: true, verify: 'rollback' }
  const version = '2.0.0-beta.34'
  const name = 'aurabot-' + version + '.tgz'
  const listing = t.mock.method(globalThis, 'fetch', async () => Response.json([{
    tag_name: 'v' + version, assets: [{ name, size: 128, state: 'uploaded', digest: 'sha256:' + 'a'.repeat(64),
      browser_download_url: 'https://github.com/aureth-labs/dsh-aurabot/releases/download/v' + version + '/' + name }],
  }]))
  for (const peer of [guest, {}, { ...owner, signal: AbortSignal.abort() }]) {
    assert.match((await request(versions, peer)).message, /所有者/)
    assert.match((await request('/panel/v2/install', peer, { confirm: true, version })).message, /所有者/)
    assert.match((await request(rollback, peer, confirm)).message, /所有者/)
    assert.equal((await request('/database/edit', peer, {})).owner, false)
  }
  assert.equal(listing.mock.callCount(), 0)
  assert.equal((await request('/database/edit', owner, {})).owner, true)
  assert.deepEqual((await request(versions, owner)).versions, [version])
  assert.match((await request('/panel/v2/install', owner, {})).message, /确认所选版本/)
  for (const commit of ['abc', 'a'.repeat(40)]) {
    const result = await request('/panel/v2/install', owner, { confirm: true, version, commit })
    assert.match(result.message, /请确认开发版提交|目标已变化/)
  }
  assert.match((await request(rollback, owner, {})).message, /请确认回退/)
  assert.deepEqual(executed, [])
  assert.equal((await request(rollback, owner, confirm)).ok, true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(executed, [['checked-v1.tgz', '1.3.3']])
  assert.equal((await request(rollback, owner)).rollback.restart, true)
  assert.equal(admit.mock.callCount(), 0)
  assert.match((await request(versions)).message, /所有者/)
})
