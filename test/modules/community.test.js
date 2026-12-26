import { tempV2Dir } from '../helpers/v2-data.js'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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

test('索引按配置寻址，拒绝旧格式和不兼容的发行版', async () => {
  const { market, index, id, entry, deps } = fixture('compat')
  assert.equal(market.registryUrl(), deps.getConfig().ext.market.registryUrl)
  assert.equal((await market.list()).list[0].id, id)
  for (const patch of [
    { api: 1 },
    { minPluginVersion: '2.0.0' },
    { requires: ['author/missing'] },
  ]) {
    const initial = { ...entry }
    Object.assign(entry, patch)
    assert.equal((await market.install(id)).ok, false)
    Object.assign(entry, initial)
    delete entry.requires
  }
  index.revoked.push({ id, versions: [entry.version], reason: '撤回' })
  assert.match((await market.install(id)).message, /撤回/)
  index.schema = 1
  await assert.rejects(market.list({ force: true }), /schema 2/)
})

test('发行包安装、加载失败回滚和卸载保留原文件', async () => {
  const { market, id, entry, target, fail, calls, deps } = fixture('transaction')
  const install = await market.install(id)
  assert.equal(install.ok, true, install.message)
  assert.equal(deps.getConfig().modules[id].enabled, false)
  assert.equal(market.progress(), null)
  assert(calls.includes('start'))
  fail('入口加载失败')
  assert.match((await market.install(id)).message, /入口加载失败/)
  assert.equal(readFileSync(join(target, 'local.txt'), 'utf8'), '原文件')
  fail('')
  entry.artifact.sha256 = '0'.repeat(64)
  assert.match((await market.install(id)).message, /校验/)
  assert.equal(market.source(id).version, entry.version)
  writeFileSync(join(target, 'local.txt'), '保留')
  assert.match((await market.install(id)).message, /本地已修改/)
  assert.equal((await market.list()).list[0].update, false)
  const removed = await market.remove(id)
  assert.equal(removed.ok, true)
  assert.equal(readFileSync(join(root, removed.archive, 'local.txt'), 'utf8'), '保留')
})

test('市场更新不重启同 ID 的开发源码，也不把源码错误当作安装失败', async () => {
  const { market, id, deps, target } = fixture('dev-shadow')
  assert.equal((await market.install(id)).ok, true)
  const config = deps.getConfig()
  config.modules[id].enabled = true
  config.ext[id] = { word: 'saved' }
  deps.mods.status = () => [{ id, localDevelopment: true, error: '源码未通过编译' }]
  deps.mods.stop = () => assert.fail('不能停止开发源码')
  const result = await market.install(id)
  assert.equal(result.ok, true, result.message)
  assert.equal(result.startError, undefined)
  assert.equal((await market.remove(id, { purge: true })).ok, false)
  assert.ok(existsSync(target))
  assert.equal((await market.remove(id)).ok, true)
  assert.equal(config.modules[id].enabled, true)
  assert.equal(config.ext[id].word, 'saved')
})

test('批量更新仅执行已确认的升级，单项失败回滚后继续', async () => {
  const cards = ['batch-fails', 'batch-stale', 'batch-ok', 'batch-absent'].map(fixture)
  const [broken, stale, good, absent] = cards
  const from = '1.0.0'
  for (const { market, id, target } of [broken, stale, good]) {
    assert.equal((await market.install(id)).ok, true)
    const file = join(target, '.aurabot-source.json')
    writeFileSync(file, JSON.stringify({ ...market.source(id), version: from }))
  }
  let reads = 0
  const market = createCommunity({
    ...good.deps,
    mods: { ...good.deps.mods, status: () => cards.flatMap((card) => card.deps.mods.status()) },
    fetcher: async (url) => {
      const card = cards.find((card) => card.entry.artifact.url === url)
      if (card) return new Response(card.bytes)
      reads++
      return Response.json({ schema: 2, entries: cards.map((card) => card.entry) })
    },
  })
  broken.fail('入口加载失败')
  const items = [broken, stale, absent, good].map((card) => ({
    id: card.id,
    from,
    to: card.entry.version,
  }))
  items[1].to = '1.1.0'
  const updating = market.updateMany(items)
  assert.equal((await market.updateMany(items)).ok, false)
  const result = await updating
  assert.equal(result.ok, false)
  assert.deepEqual(
    result.results.map((row) => row.ok),
    [false, false, false, true],
  )
  assert.match(result.results[0].message, /入口加载失败/)
  assert.equal(reads, 1)
  assert.equal(readFileSync(join(broken.target, 'local.txt'), 'utf8'), '原文件')
  assert.equal(market.source(broken.id).version, from)
  assert.equal(market.source(stale.id).version, from)
  assert.equal(market.source(absent.id), undefined)
  assert.equal(market.source(good.id).version, good.entry.version)
  assert.equal((await market.updateMany([items.at(-1)])).ok, false)
})

test('保留本地同名插件，网络错误可以重试', async () => {
  const { id, market, deps, target } = fixture('local')
  mkdirSync(target, { recursive: true })
  assert.match((await market.install(id)).message, /自己的文件夹/)
  let attempts = 0
  const offline = createCommunity({
    ...deps,
    fetcher: () => {
      attempts++
      throw Error('offline')
    },
  })
  await assert.rejects(offline.list(), /offline/)
  assert.equal(attempts, 2)
})

test('代理竞速只接受与受信 GitHub 索引一致的响应', async () => {
  const { fetchMarketBytes } = await import('../../src/core/module/market/transport.ts')
  const url = 'https://raw.githubusercontent.com/example/market/main/market.json'
  const bytes = Buffer.from('{"schema":2}')
  const sha = createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex')
  const fetcher = async (input, { signal }) => {
    if (input.includes('https://api.github.com/')) return Response.json({ sha })
    if (input === url)
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }),
      )
    if (input.startsWith('https://hk.')) return new Response(bytes)
    return new Response('{"schema":2,"forged":true}')
  }
  const value = await fetchMarketBytes(
    fetcher,
    [url],
    { proxies: ['edgeone', 'hk'] },
    'index',
    1000,
    4096,
    JSON.parse,
  )
  assert.deepEqual(value, bytes)
})

test('市场刷新时读取 HTTP 服务当前的镜像开关', async () => {
  const { index, deps, id } = fixture('http-config')
  const registryUrl = 'https://raw.githubusercontent.com/example/market/main/catalog.json'
  const mirrors = { proxies: ['hk'], proxyEnabled: true }
  const calls = []
  const market = createCommunity({
    ...deps,
    registryUrl,
    httpTransport: () => ({
      mirrors,
      fetcher: async (address, { signal }) => {
        calls.push(address)
        if (address.endsWith(registryUrl)) return Response.json(index)
        if (address.includes('/contents/catalog.json')) {
          const bytes = Buffer.from(JSON.stringify(index))
          return Response.json({ sha: createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex') })
        }
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        )
      },
    }),
  })
  assert.equal((await market.list()).list[0].id, id)
  assert.equal(calls.length, 2)
  assert.ok(calls.every((url) => url.startsWith('https://hk.')))
  assert.ok(calls.some((url) => url.endsWith(registryUrl)))
  calls.length = 0
  mirrors.proxyEnabled = false
  await market.list({ force: true })
  assert.deepEqual(calls, [registryUrl])
})

test('本机市场可离线安装，校验失败不覆盖已安装插件', async (t) => {
  const { LOCAL_REGISTRY } = await import('../../src/core/module/market/catalog.ts')
  const { id, entry, bytes, index, deps, target } = fixture('development')
  const dir = root + '.market-local'
  t.after(() => cleanupDir(dir))
  const artifact = join(dir, 'artifacts', entry.artifact.sha256 + '.zip')
  mkdirSync(join(dir, 'artifacts'), { recursive: true })
  writeFileSync(join(dir, 'market.json'), JSON.stringify(index))
  writeFileSync(artifact, bytes)
  const market = createCommunity({
    ...deps,
    registryUrl: LOCAL_REGISTRY,
    fetcher: () => assert.fail('本机源不依赖网络'),
  })
  assert.equal((await market.list()).list[0].id, id)
  assert.equal((await market.install(id)).ok, true)
  assert.equal(deps.getConfig().modules[id].enabled, false)
  writeFileSync(artifact, Buffer.alloc(bytes.length))
  assert.match((await market.install(id)).message, /校验失败/)
  assert.equal(
    JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')).version,
    entry.version,
  )
})

test('默认市场源并发竞速 GitHub Raw、Pages 与 5 个镜像，自动排除空响应与无效返回', async () => {
  const { index, deps, id } = fixture('race-default')
  const { REGISTRY_URL, PAGES_URL } = await import('../../src/core/module/market/catalog.ts')
  const rawConfig = { modules: {}, ext: {}, github: { proxyEnabled: true } }
  const calls = []
  const aborted = []
  const market = createCommunity({
    ...deps,
    getConfig: () => rawConfig,
    httpTransport: () => ({
      mirrors: { proxyEnabled: true },
      fetcher: async (address, { signal }) => {
        calls.push(address)
        signal?.addEventListener('abort', () => aborted.push(address), { once: true })
        if (address.startsWith(PAGES_URL)) {
          return Response.json(index)
        }
        if (address.startsWith('https://edgeone.gh-proxy.com/')) {
          return new Response('')
        }
        if (address.startsWith('https://hk.gh-proxy.com/')) {
          return new Response('<html>502 Bad Gateway</html>', { status: 200 })
        }
        if (address.startsWith('https://gh-proxy.com/')) {
          return Response.json({ schema: 2, generatedAt: index.generatedAt, entries: [] })
        }
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason || Error('aborted')), {
            once: true,
          }),
        )
      },
    }),
  })
  const result = await market.list({ force: true })
  assert.equal(result.list[0].id, id)
  assert.equal(result.generatedAt, index.generatedAt)
  assert.ok(
    !calls.some((u) => u.startsWith(REGISTRY_URL)),
    '镜像开启时无需直连 GitHub Raw',
  )
  assert.ok(
    calls.some((u) => u.startsWith(PAGES_URL)),
    '应并发请求 GitHub Pages 源',
  )
  assert.ok(
    calls.some((u) => u.startsWith('https://edgeone.gh-proxy.com/')),
    '应并发请求 EdgeOne 镜像',
  )
  assert.ok(
    calls.some((u) => u.startsWith('https://web-proxy.apifox.cn/')),
    '应并发请求 Apifox 镜像',
  )
  assert.ok(aborted.length > 0, '胜出后应自动取消其余在途请求')
})

test('市场按已安装清单的服务声明判断依赖，并指向实际提供方', async () => {
  const { index, entry, market, deps } = fixture('consumer')
  const provider = fixture('service-provider')
  entry.requires = ['bilibili']
  index.entries.push({ ...provider.entry, displayName: '网上冲浪', provides: ['bilibili'] })
  const status = async () => (await market.list({ force: true })).list[0].blocked
  assert.match(await status(), /网上冲浪/)
  await provider.market.install(provider.id)
  deps.mods.status = provider.deps.mods.status
  assert.match(await status(), /网上冲浪/)
  const path = join(provider.target, 'package.json')
  const pkg = JSON.parse(readFileSync(path, 'utf8'))
  pkg.aurabot.provides = ['bilibili']
  writeFileSync(path, JSON.stringify(pkg))
  assert.equal(await status(), '')
})

test('旧插件先以原压缩包校验解压内容，同版本新包也可更新，本地改动优先保护', async () => {
  const { market, id, target, entry } = fixture('old-digest')
  assert.equal((await market.install(id)).ok, true)
  const { localSha256, ...legacy } = market.source(id)
  const file = join(target, '.aurabot-source.json')
  writeFileSync(file, JSON.stringify(legacy))
  assert.equal((await market.list()).list[0].modified, false)
  assert.equal(market.source(id).localSha256, localSha256)
  entry.artifact.sha256 = 'a'.repeat(64)
  assert.equal((await market.list({ force: true })).list[0].update, true)
  writeFileSync(join(target, 'lib', 'index.js'), '// 修改过')
  const info = (await market.list()).list[0]
  assert.equal(info.update, false)
  assert.equal(info.modified, true)
  assert.equal((await market.updateMany([{ id, from: entry.version, to: entry.version, sha256: entry.artifact.sha256 }])).ok, false)
  assert.equal(readFileSync(join(target, 'lib', 'index.js'), 'utf8'), '// 修改过')
})

test('依赖服务有多个提供者时列出可选插件，并允许使用已启动的服务', async () => {
  const { market, entry, index, deps } = fixture('service-choice')
  entry.requires = ['tts']
  for (const name of ['first', 'other']) {
    index.entries.push({ ...entry, id: 'author/' + name, name, provides: ['tts'], requires: [] })
  }
  assert.match((await market.list()).list[0].blocked, /要先装：first 或 other/)
  deps.mods.services = { get: name => name === 'tts' ? {} : null }
  assert.equal((await market.list()).list[0].blocked, '')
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
