import { registerUpgradesTests } from './community-upgrades.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { cleanupDir } from '../helpers/cleanup.js'

const zip = (files) => {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text)
    const path = Buffer.from(name)
    const body = deflateRawSync(data)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(0x0800, 6)
    head.writeUInt16LE(8, 8)
    head.writeUInt32LE(crc32(data), 14)
    head.writeUInt32LE(body.length, 18)
    head.writeUInt32LE(data.length, 22)
    head.writeUInt16LE(path.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    head.copy(central, 6, 4, 30)
    central.writeUInt32LE(offset, 42)
    locals.push(head, path, body)
    centrals.push(central, path)
    offset += head.length + path.length + body.length
  }
  const dir = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  const n = Object.keys(files).length
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(n, 8)
  end.writeUInt16LE(n, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, dir, end])
}

test('readZip 拒绝路径穿越、绝对路径和反斜杠', () => {
  for (const name of ['../evil.js', 'a/../../evil.js', '/etc/x', 'C:/x', 'a\\b.js'])
    assert.throws(() => readZip(zip({ [name]: 'x' })), /不安全/, name)
  assert.equal(
    readZip(zip({ 'a/b.js': 'hi' }))
      .get('a/b.js')
      .toString(),
    'hi',
  )
})

let root, createCommunity, readZip
before(async () => {
  root = tempV2Dir(join(tmpdir(), 'aurabot-market-'))
  process.env.AURABOT_DATA_DIR = root
  ;({ createCommunity, readZip } = await import('../../src/core/module/market/community.ts'))
})
after(() => cleanupDir(root))

function fixture(name) {
  const id = 'author/' + name
  const pkg = {
    name,
    type: 'module',
    main: 'lib/index.js',
    version: '2.0.0-beta.1',
    aurabot: { api: 3 },
  }
  const url = 'https://fixture.invalid/' + name + '.zip'
  const bytes = zip({
    'package.json': JSON.stringify(pkg),
    'lib/index.js': 'export function apply() {}',
    'local.txt': '原文件',
  })
  const entry = {
    id,
    name,
    owner: 'author',
    source: '',
    version: pkg.version,
    api: 3,
    minPluginVersion: '2.0.0-beta.1',
    artifact: { url, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
  }
  const index = { schema: 2, entries: [entry], revoked: [] }
  const target = join(root, 'modules', id)
  const calls = []
  let startError = ''
  const config = {
    modules: {},
    ext: { market: { registryUrl: 'https://fixture.invalid/catalog.json' } },
  }
  const deps = {
    mods: {
      status: () => (existsSync(target) ? [{ id, name, error: startError }] : []),
      sync: async () => {
        calls.push(market.progress()?.stage)
      },
      stop() {},
    },
    getConfig: () => config,
    setConfig: (next) => Object.assign(config, next),
    log: { info() {}, warn() {} },
    version: '2.0.0-beta.1',
    retryMs: 1,
    fetcher: async (link) => (link === url ? new Response(bytes) : Response.json(index)),
  }
  const market = createCommunity(deps)
  return {
    id,
    entry,
    bytes,
    target,
    index,
    deps,
    market,
    calls,
    fail: (message) => {
      startError = message
    },
  }
}

registerUpgradesTests({ fixture }, {
  get root() { return root },
  get createCommunity() { return createCommunity }
})

test('市场升级先停旧版，新版配置不全时保留新版并报启动失败，补齐配置后恢复', async (t) => {
  const { createModules } = await import('../../src/core/module/index.ts')
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-required-update-'))
  const before = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const id = 'shangxueink/balance'
  const log = { info() {}, debug() {}, warn() {}, error() {} }
  let config = { modules: {}, ext: {}, safeMode: false, debug: false }
  const state = { getConfig: () => config, setConfig: (next) => { config = next }, version: '2.0.0-beta.54' }
  const mods = createModules({ ...state, ctx: {}, core: {}, logger: { child: () => log }, builtins: [] })
  t.after(() => {
    mods.dispose()
    if (before === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = before
  })
  const url = 'https://fixture.invalid/balance.zip'
  const packageName = '@aurabot-plugin/balance'
  const archive = (version, entry) => zip({
    'package.json': JSON.stringify({ name: packageName, version, type: 'module', main: 'lib/index.js', aurabot: { api: 3 } }),
    'lib/index.js': entry ?? `
      import { Schema } from 'aurabot'
      export const name = '查余额'
      export const config = Schema.object({
        deepseekKey: Schema.string().role('secret').default('').title('官方密钥或完整中转站配置')
          ${version === '1.0.5' ? ".requiredUnless('relayUrl', 'relayKey')" : ''},
        relayUrl: Schema.string().default(''),
        relayKey: Schema.string().role('secret').default(''),
      })
      export function apply() {}
    `,
  })
  const from = '1.0.4'
  const to = '1.0.5'
  let version = from
  let bytes = archive(version)
  const digest = () => createHash('sha256').update(bytes).digest('hex')
  const market = createCommunity({
    ...state, mods, log, retryMs: 1, registryUrl: 'https://fixture.invalid/catalog.json',
    fetcher: async (address) => address === url ? new Response(bytes) : Response.json({
      schema: 2, entries: [{ id, owner: 'shangxueink', name: 'balance', packageName, version, api: 3,
        minPluginVersion: '2.0.0-beta.26', artifact: { url, size: bytes.length, sha256: digest() } }],
    }),
  })
  const status = () => mods.status().find((m) => m.id === id)
  await mods.boot()
  assert.equal((await market.install(id)).ok, true)
  config.modules[id].enabled = true
  config.ext[id] = { deepseekKey: '', relayUrl: '', relayKey: '' }
  await mods.sync()
  assert.equal(status().running, 'user', status().error)
  version = to
  bytes = archive(version)
  const sync = mods.sync
  let stoppedBeforeSync = false
  mods.sync = async () => {
    mods.sync = sync
    stoppedBeforeSync = !mods.running(id)
    throw Error('模拟同步失败')
  }
  const interrupted = await market.install(id, { from, version: to })
  assert.equal(interrupted.ok, false)
  assert.match(interrupted.message, /模拟同步失败/)
  assert.equal(stoppedBeforeSync, true)
  assert.equal(market.source(id).version, from)
  assert.equal(status().running, 'user')
  const batch = await market.updateMany([{ id, from, to, sha256: digest() }])
  assert.equal(batch.ok, true, batch.message)
  assert.equal(batch.results[0].ok, true)
  assert.match(batch.results[0].startError, /官方.*中转站/)
  assert.match(batch.message, /已更新 1 \/ 1 个插件，其中 1 个启动失败/)
  assert.equal(market.source(id).version, to)
  assert.equal(status().enabled, true)
  assert.equal(status().running, null)
  assert.equal(status().error, batch.results[0].startError)
  assert.equal(config.ext[id].deepseekKey, '')
  assert.ok(mods.missingRequired(id, config.ext[id]).length)
  assert.equal((await market.list({ force: true })).list[0].update, false)
  await mods.sync()
  assert.equal(status().running, null)
  assert.equal(status().error, batch.results[0].startError)
  const previous = config.ext
  config.ext = { [id]: { ...previous[id], relayUrl: 'https://fixture.invalid', relayKey: 'test-only' } }
  await mods.reloadOnConfigChange(previous, config.ext)
  assert.equal(status().running, 'user', status().error)
  assert.equal(status().error, '')

  version = '1.0.6'
  bytes = archive(version, "throw Error('入口加载失败')")
  const invalid = await market.install(id, { from: to, version })
  assert.equal(invalid.ok, false)
  assert.match(invalid.message, /入口加载失败/)
  assert.equal(market.source(id).version, to)
  assert.equal(status().running, 'user', status().error)

  version = '1.0.7'
  bytes = archive(version, "export function apply() { throw Error('初始化失败') }")
  const installed = await market.install(id, { from: to, version })
  assert.equal(installed.ok, true, installed.message)
  assert.match(installed.startError, /初始化失败/)
  assert.equal(market.source(id).version, version)
  assert.equal(status().running, null)

  config.modules[id].enabled = false
  await mods.sync()
  version = '1.0.8'
  bytes = archive(version)
  const disabled = await market.install(id, { from: '1.0.7', version })
  assert.equal(disabled.ok, true, disabled.message)
  assert.equal(disabled.startError, undefined)
  assert.equal(status().enabled, false)
  assert.equal(status().running, null)
  assert.equal(status().error, '')
  assert.equal(market.source(id).version, version)
})
