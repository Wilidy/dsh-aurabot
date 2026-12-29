import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'

export function registerUpgradesTests({ fixture }, state) {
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
    assert.equal(readFileSync(join(state.root, removed.archive, 'local.txt'), 'utf8'), '保留')
  })

  test('市场更新不重启同 ID 的开发源码，也不把源码错误当作安装失败', async () => {
    const { market, id, deps, target } = fixture('dev-shadow')
    assert.equal((await market.install(id)).ok, true)
    const config = deps.getConfig()
    config.modules[id].enabled = true
    config.ext[id] = { word: 'saved' }
    deps.mods.status = () => [{ id, localDevelopment: true, error: '源码未通过编译' }]
    const row = (await market.list()).list.find(item => item.id === id)
    assert.equal(row.localDevelopment, true)
    assert.equal(row.update, false)
    assert.equal(row.foreign, false)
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
    const market = state.createCommunity({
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
    const offline = state.createCommunity({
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
    const market = state.createCommunity({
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
    const dir = state.root + '.market-local'
    t.after(() => cleanupDir(dir))
    const artifact = join(dir, 'artifacts', entry.artifact.sha256 + '.zip')
    mkdirSync(join(dir, 'artifacts'), { recursive: true })
    writeFileSync(join(dir, 'market.json'), JSON.stringify(index))
    writeFileSync(artifact, bytes)
    const market = state.createCommunity({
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
    const market = state.createCommunity({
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

  test('本地开发版网上冲浪从实际目录提供服务，动态订阅不再重复报缺失', async () => {
    const { index, entry, market, deps, target } = fixture('bilibili-dynamic')
    const provider = fixture('bilibili-browse')
    const source = 'https://github.com/author/plugins/blob/main/data/modules/bilibili-browse/package.json'
    entry.requires = ['bilibili']
    entry.requiredPlugins = [source]
    index.entries.push({ ...provider.entry, source, displayName: '网上冲浪', provides: ['bilibili'] })
    const lookup = async () => (await market.list({ force: true })).list[0]
    const missing = await lookup()
    assert.deepEqual(missing.requirements, [{ label: '网上冲浪', query: provider.id, missing: true }])
    assert.match(missing.blocked, /网上冲浪/)
    const userDir = join(target, '..', 'local-browse')
    mkdirSync(userDir, { recursive: true })
    writeFileSync(join(userDir, 'package.json'), JSON.stringify({
      name: '@' + provider.id, version: '1.0.0', aurabot: { api: 3, provides: ['bilibili'] },
    }))
    deps.mods.status = () => [{ id: provider.id, localDevelopment: true, userDir }]
    const present = await lookup()
    assert.deepEqual(present.requirements, [{ label: '网上冲浪', query: provider.id, missing: false }])
    assert.equal(present.blocked, '')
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
}
