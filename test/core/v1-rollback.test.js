import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { cleanupDir } from '../helpers/cleanup.js'
import { githubDownload } from '../../src/core/net/github-download.ts'
import { registerAvatarRoutes } from '../../packages/app/panel/platform/avatar.ts'
import { rollbackV1, latestV1, prepareRollback } from '../../packages/app/panel/system/v1-rollback.ts'

test('回退仅访问选中的镜像，失败时不直连 GitHub', async () => {
  const seen = []
  const transport = {
    mirrorOnly: true,
    mirrors: { proxies: ['hk'] },
    fetcher: async (url) => { seen.push(url); throw Error('offline') },
  }
  const url = 'https://github.com/aureth-labs/dsh-aurabot/archive/test.tar.gz'
  await assert.rejects(githubDownload(transport, url, {}, () => {}), /offline/)
  transport.mirrors.proxies = []
  await assert.rejects(githubDownload(transport, url, {}, () => {}), /镜像/)
  assert.deepEqual(seen, ['https://hk.gh-proxy.com/' + url])
})

test('镜像包校验失败时不调用插件安装器', async (t) => {
  const previous = process.env.AURABOT_DEV
  process.env.AURABOT_DEV = '0'
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DEV
    else process.env.AURABOT_DEV = previous
  })
  const install = t.mock.fn()
  const manager = {
    listBundles: () => [{ installed: true, name: 'dsh-aurabot-qq', version: '2.0.0', availability: 'profile' }],
    installBundle: install,
  }
  const ctx = { get: key => key === 'pluginManager' ? manager : null }
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/main/package.json')) return Response.json({ name: 'dsh-aurabot-qq', version: '1.3.3' })
    if (url.endsWith('.json')) return Response.json({ version: '1.3.3', bytes: 3, sha256: '0'.repeat(64) })
    return new Response('bad')
  })
  const updates = []
  await assert.rejects(rollbackV1(ctx, { proxies: ['hk'] }, p => updates.push(p)), /校验/)
  assert.equal(updates.at(-1).received, 3)
  assert.equal(install.mock.callCount(), 0)
})

test('切换插件安装目录后仍可读取仓库的默认头像', (t) => {
  const ROOT = mkdtempSync(join(tmpdir(), 'aurabot-avatar-'))
  t.after(() => cleanupDir(ROOT))
  const routes = {}
  const file = join(ROOT, 'data', 'assets', 'dafeiyu.jpg')
  const portrait = readFileSync(new URL('../../data/assets/dafeiyu.jpg', import.meta.url))
  mkdirSync(join(ROOT, 'data', 'assets'), { recursive: true })
  writeFileSync(file, portrait)
  const http = {
    route: (path, fn) => { routes[path] = fn },
    query: () => ({ default: '1' }),
    send: (_, code, data, type) => {
      assert.equal(code, 200)
      assert.equal(type, 'image/jpeg')
      assert.deepEqual(data, portrait)
    },
  }
  registerAvatarRoutes({ http, ROOT })
  unlinkSync(file)
  return routes['/avatar']({})
})

test('main 选择最新可重新升级的 V1 正式版，拒绝旧版本、预览版和 V2', async (t) => {
  let version = '1.3.5'
  t.mock.method(globalThis, 'fetch', async url => {
    assert.ok(url.endsWith('/main/package.json'))
    return Response.json({ name: 'dsh-aurabot-qq', version: url.includes('edgeone.') ? '1.3.3' : version })
  })
  assert.equal(await latestV1({ proxies: ['edgeone', 'hk'] }), '1.3.5')
  for (version of ['1.3.2', '1.5.0-beta.1', '2.0.1', '1.3.3/other']) {
    await assert.rejects(latestV1({ proxies: ['hk'] }), /无效/)
  }
})

test('分步重试清单与断流，联网恢复后复用已校验的包', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-retry-v1-'))
  const orig = process.env.DSH_HOME
  process.env.DSH_HOME = root
  t.after(() => {
    if (orig === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = orig
    cleanupDir(root)
  })
  const version = '1.4.0'
  const hash = createHash('sha256').update('abcdef').digest('hex')
  let checks = 0, metadata = 0, downloads = 0
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/main/package.json')) {
      if (++checks === 1) throw Error('fetch failed')
      return Response.json({ name: 'dsh-aurabot-qq', version })
    }
    assert.ok(url.includes('/download/v1.4.0/aurabot-1.4.0.'))
    if (url.endsWith('.json')) {
      if (++metadata === 1) return new Response('', { status: 503 })
      return Response.json({ version, bytes: 6, sha256: hash })
    }
    return new Response(++downloads === 1 ? 'abc' : 'abcdef')
  })
  const retries = []
  const prepare = () => prepareRollback({ proxies: ['hk'] }, p => { if (p.retry) retries.push(p.retry) }, async () => {})
  const result = await prepare()
  assert.equal(result.version, version)
  assert.equal(readFileSync(result.file, 'utf8'), 'abcdef')
  assert.deepEqual(retries, [2, 2, 2])
  assert.deepEqual([checks, metadata, downloads], [2, 2, 2])
  await prepare()
  assert.equal(downloads, 2)
})

test('V2 同版本也重装，降级校验目标版本，不匹配时不会写入', async t => {
  const dev = process.env.AURABOT_DEV
  process.env.AURABOT_DEV = '0'
  t.after(() => {
    if (dev === undefined) delete process.env.AURABOT_DEV
    else process.env.AURABOT_DEV = dev
  })
  const name = 'dsh-aurabot-qq'
  const version = '2.0.0-beta.31'
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-legacy-'))
  t.after(() => cleanupDir(dir))
  const root = join(dir, 'node_modules', name)
  mkdirSync(join(root, 'dist'), { recursive: true })
  mkdirSync(join(root, 'lib/packages/app'), { recursive: true })
  for (const file of ['lib/packages/app/index.js', 'index.mjs', 'cordis.patch.yml', 'dist/client.js'])
    writeFileSync(join(root, file), 'legacy')
  const archive = join(dir, 'test.tgz')
  writeFileSync(archive, 'fixture')
  const profile = join(dir, 'package.json')
  writeFileSync(profile, '{}')
  const installed = []
  const manager = {
    listBundles: () => [{ installed: true, name, version, availability: 'profile' }],
    installBundle: async (file, opts) => {
      installed.push(opts.expected)
      writeFileSync(profile, JSON.stringify({ dependencies: { [name]: 'file:' + file } }))
      writeFileSync(join(root, 'package.json'), JSON.stringify(opts.expected))
      return { application: 'restart-required' }
    },
  }
  const services = { pluginManager: manager, profileContext: { name: 'desktop', dir }, hmr: {} }
  const ctx = { get: key => services[key] }
  const run = (wanted, actual = wanted) => rollbackV1(ctx, {}, () => {}, async () => ({ file: archive, version: actual }), wanted)
  assert.deepEqual(await run(version), { restart: true })
  await run('2.0.0-beta.30')
  await assert.rejects(run(version, '1.3.5'), /无效/)
  assert.deepEqual(installed, [{ name, version }, { name, version: '2.0.0-beta.30' }])
})
