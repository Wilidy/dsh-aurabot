import { registerCatalogTests } from './panel-bootstrap-catalog.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'

const OWNER = '10000001'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

let fake
let api
let dataDir

before(async () => {
  dataDir = tempV2Dir(join(tmpdir(), 'aurabot-panel-firstscreen-'))
  process.env.AURABOT_DATA_DIR = dataDir
  process.env.AURABOT_WORKSPACE = join(dataDir, 'ws')
  mkdirSync(join(dataDir, 'ws'), { recursive: true })

  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      enabled: true,
      modules: { 'broken-mod': { enabled: true } },
      owners: [{ platform: 'qq', userId: String(OWNER) }],
      ownerName: '主人',
      allow: { private: [OWNER], groups: [] },
      ext: {
        'adapter-onebot': { wsUrl: '', httpToken: 'tok-secret-6789', wsToken: 'tok-secret-1234' },
      },
      imageGen: { enabled: false, apiKey: 'img-key-98765' },
      voice: { engine: 'windows', autoChance: 0 },
      stickers: { autoChance: 0 },
    }),
  )

  const broken = join(dataDir, 'modules', 'broken-mod')
  mkdirSync(broken, { recursive: true })
  writeFileSync(
    join(broken, 'index.mjs'),
    "export const name = '坏模块'; export function apply() { throw new Error('boom-测试炸') }\n",
  )
  const voice = join(dataDir, 'modules', 'draft-voice')
  mkdirSync(voice, { recursive: true })
  writeFileSync(
    join(voice, 'package.json'),
    JSON.stringify({
      name: 'draft-voice',
      type: 'module',
      main: 'index.mjs',
      aurabot: { api: 3 },
    }),
  )
  writeFileSync(
    join(voice, 'index.mjs'),
    `import { Schema } from 'aurabot'
    export const config = Schema.object({
      audio: Schema.path({ filters: ['.wav'] }).required(),
      transcript: Schema.string().required().title('录音逐字稿'),
    })
    export function apply(ctx) { ctx.server.get('/ready', () => ({ ok: true })) }`,
  )
  const meter = join(dataDir, 'modules', 'metered-service')
  mkdirSync(meter, { recursive: true })
  writeFileSync(
    join(meter, 'package.json'),
    JSON.stringify({
      name: 'metered-service',
      type: 'module',
      main: 'index.mjs',
      aurabot: { api: 3, kind: 'service' },
    }),
  )
  writeFileSync(
    join(meter, 'index.mjs'),
    `export const kind = 'service'
    export function apply(ctx) {
      ctx.component('meter-demo', () => 'sample')
      const calls = globalThis.__aurabotProbeMeter
      ctx.provide('metered-work', { async run(status) { return new Response(null, { status }) } })
      return { checkService() { calls.local++; return true }, testService() { calls.real++; return true } }
    }`,
  )
  globalThis.__aurabotProbeMeter = { local: 0, real: 0 }
  fake = createFakeDsh({ brain: async () => '嗯' })
  fake.ctx.webServer.port = 5123
  const host = await import('../../packages/app/index.ts')
  api = host.apply(fake.ctx)
  await api.ready.catch(() => {})
})

after(async () => {
  try {
    fake.dispose()
  } catch (e) {}
  try {
    await api?.dispose?.()
  } catch (e) {}
})

async function callRaw(path, { method, headers = {}, body } = {}) {
  const full = '/aurabot/api' + path.split('?')[0]
  const r = fake.routes.get(full)
  assert.ok(r, `路由没注册：${path}`)
  let out = ''
  let status = 200
  const resHeaders = {}
  const req = {
    url: '/aurabot/api' + path,
    headers: { host: '127.0.0.1:5123', ...headers },
    method: method || (body != null ? 'POST' : 'GET'),
    async *[Symbol.asyncIterator]() {
      if (body) yield JSON.stringify(body)
    },
  }
  const res = {
    set statusCode(v) {
      status = v
    },
    get statusCode() {
      return status
    },
    setHeader(k, v) {
      resHeaders[k.toLowerCase()] = v
    },
    end(s) {
      out = s
    },
  }
  await r.handler(req, res)
  let json = null
  try {
    json = JSON.parse(out)
  } catch (e) {}
  return { status, headers: resHeaders, json, raw: () => out }
}

test('面板可按字段读取保存的密钥，普通配置读取仍脱敏', async () => {
  const body = { path: 'imageGen.apiKey' }
  const headers = { 'x-aurabot-reveal': '1' }
  assert.equal((await fake.call('/panel/secret', body, headers)).json().value, 'img-key-98765')
  assert.equal((await fake.call('/panel/secret', body)).status, 403)
  assert.equal((await fake.call('/panel/secret', body, headers, '203.0.113.7')).status, 403)
  assert.equal(
    (await fake.call('/panel/secret', { path: 'ownerAuthorization' }, headers)).json().ok,
    false,
  )
  assert.equal((await fake.call('/panel/config')).json().config.imageGen.apiKey, '')
})

const get = (path) => fake.call(path)
const jsonOf = async (path) => (await fake.call(path)).json()



registerCatalogTests({ callRaw, jsonOf, UUID_RE, get }, {
  get api() { return api },
  get fake() { return fake },
  get dataDir() { return dataDir }
})

test('导航版本：模块停/起时 navigationRevision 递增，摘要同步变化', async () => {
  const mods = api.modules
  const revBefore = mods.navigationRevision()
  const initial = mods.summarizeModules().modules
  for (const id of ['song', 'video']) {
    const mod = initial.find((m) => m.id === id)
    assert.equal(mod.enabled, false)
    assert.equal(mod.running, null)
    assert.equal(mod.availability, 'disabled')
  }
  const on = (await fake.call('/save', { modules: { song: { enabled: true } } })).json()
  assert.equal(on.ok, true)
  assert.ok(mods.navigationRevision() > revBefore, '启用模块要递增导航版本')
  let song = mods.summarizeModules().modules.find((m) => m.id === 'song')
  assert.equal(song.availability, 'ready')
  assert.equal(song.running, 'builtin')
  assert.equal(song.enabled, true)

  const revOn = mods.navigationRevision()
  const off = (await fake.call('/save', { modules: { song: { enabled: false } } })).json()
  assert.equal(off.ok, true)
  assert.ok(mods.navigationRevision() > revOn, '停用模块要递增导航版本')
  song = mods.summarizeModules().modules.find((m) => m.id === 'song')
  assert.equal(song.availability, 'disabled', '停用后 availability=disabled')
  assert.equal(song.running, null)
  assert.equal(song.enabled, false)
})

test('首屏摘要只读取内存，不触发插件发现或工具构造', async () => {
  const { createModuleCatalog } = await import('../../src/core/module/kernel/catalog.ts')
  let probes = 0
  const forbidden = () => {
    probes++
    throw new Error('unexpected discovery')
  }
  const def = { id: 'example', name: 'Example', panel: 'dist/panel.js' }
  const record = { key: 'example', moduleId: 'example', source: 'user', def, tools: [forbidden] }
  const catalog = createModuleCatalog({
    live: new Map([[record.key, record]]),
    errors: new Map(),
    routes: new Map(),
    userSeen: new Map(),
    builtinDefs: new Map(),
    installed: new Map(),
    discover: forbidden,
    panelFile: forbidden,
    isUserOn: () => true,
    routesAtRoot: () => false,
    modCfg: () => ({}),
    revision: () => 7,
  })
  const summary = catalog.summarizeModules()
  assert.equal(summary.navigationRevision, 7)
  assert.equal(summary.modules[0].name, 'Example')
  assert.equal(summary.modules[0].running, 'user')
  assert.equal(summary.modules[0].hasPanel, true)
  assert.equal(probes, 0)
})
