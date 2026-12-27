import test from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../../src/core/config/state/normalize.ts'
import { createUpdateChecker, developmentManifest } from '../../src/core/runtime/update.ts'
import { legacyManifest, releaseManifest } from '../../src/core/runtime/update-index.ts'
import { installedCommit } from '../../src/core/runtime/revision.ts'
import { frameworkVersions } from '../../src/core/runtime/releases.ts'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const pkg = { name: 'dsh-aurabot-qq', version: '2.0.0-beta.35' }
const commit = 'a'.repeat(40)
const installer = {
  url: 'https://github.com/aureth-labs/dsh-aurabot/releases/download/v2-development/aurabot-' + 'd'.repeat(64) + '.tgz',
  sha256: 'd'.repeat(64), size: 456,
}
const next = { ...pkg, installer, commit: 'b'.repeat(40), sha256: 'c'.repeat(64), size: 123 }

test('首次启动只读本包提交，编译版和源码版不会混用标识', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aura-revision-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'src/core/runtime'), { recursive: true })
  const file = join(root, 'src/core/runtime/revision.txt')
  for (const raw of ['', '$Format:%H$', 'deadbeef', '../' + commit]) {
    writeFileSync(file, raw)
    assert.equal(installedCommit(root), '')
  }
  writeFileSync(file, commit + '\n')
  assert.equal(installedCommit(root), commit)
  mkdirSync(join(root, 'lib/packages/app'), { recursive: true })
  writeFileSync(join(root, 'lib/packages/app/index.js'), '')
  assert.equal(installedCommit(root), '')
  writeFileSync(join(root, 'lib/revision.txt'), next.commit)
  assert.equal(installedCommit(root), next.commit)
})

test('开发版同版本检测、缓存、通道隔离和强制重查', async () => {
  assert.equal(normalize({}).update.channel, 'development')
  assert.equal(normalize({ update: { channel: 'stable' } }).update.channel, 'stable')
  assert.equal(normalize({ update: { channel: 'other' } }).update.channel, 'development')
  let channel = 'development'
  const urls = []
  const check = createUpdateChecker({ pkg, commit, channel: () => channel, fetchImpl: async (url) => {
    urls.push(url)
    if (url === developmentManifest) return Response.json(next)
    if (url === releaseManifest) return new Response(null, { status: 404 })
    if (url.endsWith('/releases?per_page=100'))
      return Response.json([{ tag_name: 'v2.1.0', draft: true }, { tag_name: 'v2.0.8', prerelease: true },
        { tag_name: 'v2.0.1' }, { tag_name: 'v2-development' }, { tag_name: 'v1.3.4' }])
    assert.ok(url.includes('/compare/' + commit + '...' + next.commit))
    return Response.json({ status: 'ahead', ahead_by: 1, commits: [{ commit: { message: '更新\n详情' } }] })
  } })
  const [a, b] = await Promise.all([check(), check()])
  assert.deepEqual(a, b)
  assert.equal(a.newer, true)
  assert.deepEqual(a.changes, ['更新'])
  assert.equal(a.download, installer.url)
  assert.equal(a.sha256, installer.sha256)
  assert.equal(a.size, installer.size)
  await check()
  assert.equal(urls.length, 2)
  await check({ force: true })
  assert.equal(urls.length, 4)
  channel = 'stable'
  assert.equal((await check()).latest, '2.0.1')
  assert.equal(urls.length, 6)
})

test('本地领先、相同提交、分叉和旧包无标识时均不误报有更新', async () => {
  for (const status of ['behind', 'diverged', 'identical']) {
    const check = createUpdateChecker({ pkg, commit, fetchImpl: async (url) =>
      Response.json(url === developmentManifest ? next : { status }) })
    assert.equal((await check()).newer, false)
  }
  for (const revision of [next.commit, '']) {
    const result = await createUpdateChecker({ pkg, commit: revision, fetchImpl: async (url) => {
      assert.equal(url, developmentManifest)
      return Response.json(next)
    } })()
    assert.equal(result.currentCommit, revision)
    assert.equal(result.newer, false)
    assert.equal(!!result.switchable, !revision)
  }
})

test('清单无效或不可用时不生成下载目标', async () => {
  for (const patch of [null, { installer: undefined }, { installer: { ...installer, size: 0 } },
    { installer: { ...installer, url: 'https://example.org/aurabot.tgz' } },
    { installer: { ...installer, sha256: '1'.repeat(64) } }, { version: '1.3.4' }, { name: 'fake' }, { commit: 'abc' }, { size: -1 }, { sha256: '' }]) {
    const check = createUpdateChecker({ pkg, commit, fetchImpl: async () =>
      patch ? Response.json({ ...next, ...patch }) : new Response(null, { status: 503 }) })
    const result = await check()
    assert.equal(result.ok, false)
    assert.equal(result.download, undefined)
  }
})

test('清单包含当前提交时无需再请求 GitHub 比较接口', async () => {
  const check = createUpdateChecker({
    pkg, commit, fetchImpl: async (url) => {
      assert.equal(url, developmentManifest)
      return Response.json({
        ...next, history: [{ sha: next.commit, subject: '修复面板' }, { sha: commit }],
      })
    },
  })
  const result = await check()
  assert.equal(result.newer, true)
  assert.equal(result.count, 1)
  assert.deepEqual(result.changes, ['修复面板'])
})

test('发行列表限流时只接受清单内来源和摘要均有效的历史包', async (t) => {
  const version = '2.0.0-beta.34'
  const name = 'aurabot-' + version + '.tgz'
  const url = 'https://github.com/aureth-labs/dsh-aurabot/releases/download/v' + version + '/' + name
  const asset = { name, size: 123, digest: 'sha256:' + next.sha256, state: 'uploaded', browser_download_url: url }
  t.mock.method(globalThis, 'fetch', async (request) => {
    if (!request.endsWith(legacyManifest)) return new Response(null, { status: 403 })
    return Response.json({
      ...next,
      releases: [asset, { ...asset, digest: '' }, { ...asset, browser_download_url: 'https://example.org/' }]
        .map((item) => ({ tag_name: 'v' + version, assets: [item] })),
    })
  })
  assert.deepEqual(await frameworkVersions(), [{ version, url, size: 123, sha256: next.sha256 }])
})

test('本地开发直接比较 GitHub v2，版本号相同也能提示新提交，绝不生成安装目标', async () => {
  const source = (revision) => createUpdateChecker({
    pkg, commit: revision, channel: () => 'source',
    sourceHead: async () => next.commit,
    fetchImpl: async (url) => {
      if (url.endsWith('/' + next.commit + '/package.json')) return Response.json(pkg)
      assert.ok(url.endsWith('/compare/' + commit + '...' + next.commit + '?per_page=10'))
      return Response.json({ status: 'ahead', ahead_by: 1, commits: [{ commit: { message: '更新' } }] })
    },
  })()
  const current = await source(next.commit)
  assert.match(current.message, /最新提交/)
  assert.equal(current.newer, false)
  assert.equal(current.latest, pkg.version)
  const newer = await source(commit)
  assert.equal(newer.latest, pkg.version)
  assert.equal(newer.newer, true)
  assert.equal(newer.commit, next.commit)
  assert.equal(newer.download, undefined)
  assert.equal(newer.switchable, undefined)
  assert.deepEqual(newer.changes, ['更新'])
  const unknown = await source('')
  assert.equal(unknown.switchable, undefined)
  assert.match(unknown.message, /无法读取本地提交/)
  const limited = await createUpdateChecker({
    pkg, commit, channel: () => 'source',
    sourceHead: async () => next.commit,
    fetchImpl: async () => new Response(null, { status: 403 }),
  })()
  assert.equal(limited.commit, next.commit)
  assert.equal(limited.newer, false)
  assert.match(limited.message, /无法确认提交先后/)
})

test('框架与社区历史版本共用系统 HTTP 代理和选中镜像，不向 GitHub 发起直连', async (t) => {
  const { pluginVersions } = await import('../../src/core/runtime/releases.ts')
  const saved = process.env.https_proxy
  process.env.https_proxy = 'http://127.0.0.1:34567'
  t.after(() => {
    if (saved === undefined) delete process.env.https_proxy
    else process.env.https_proxy = saved
  })
  const seen = []
  const fetcher = async (url, options) => {
    seen.push(url)
    assert.ok(options.dispatcher)
    return Response.json([])
  }
  t.mock.method(globalThis, 'fetch', fetcher)
  const mirrors = { proxies: ['hk'] }
  await assert.rejects(frameworkVersions(new AbortController().signal, mirrors), /发行清单无效/)
  await pluginVersions({ version: '2.0.0', artifact: { url: 'https://github.com/example/repo/releases/download/test-v2.0.0/test-v2.0.0.zip' } }, { fetcher, mirrors })
  assert.equal(seen.shift(), releaseManifest)
  assert.equal(seen.length, 3)
  assert.ok(seen.every((url) => url.startsWith('https://hk.gh-proxy.com/https://')))
  assert.ok(seen.some((url) => url.endsWith(legacyManifest)))
})

function release(version) {
  const name = 'aurabot-' + version + '.tgz'
  const url = 'https://github.com/aureth-labs/dsh-aurabot/releases/download/v' + version + '/' + name
  return { tag_name: 'v' + version, prerelease: true,
    assets: [{ name, size: 123, digest: 'sha256:' + next.sha256, state: 'uploaded', browser_download_url: url }] }
}

test('Beta、Canvas 和 Dive 从同一开发清单检查更新，跨预览版按发布提交顺序判断', async () => {
  for (const [version, latest] of [
    ['2.0.0-beta.67', '2.0.0-dive.1'],
    ['2.0.0-canvas.7', '2.0.0-dive.1'],
    ['2.0.0-dive.1', '2.0.0-dive.2'],
    ['2.0.0-dive.1', '2.0.0-echo.1'],
    ['2.0.0-beta.56', '2.0.0-canvas.6'],
    ['2.0.0-beta.67', '2.0.0-canvas.6'],
    ['2.0.0-canvas.6', '2.0.0-beta.68'],
    ['2.0.0-canvas.6', '2.0.0-canvas.10'],
  ]) {
    const file = release(latest).assets[0]
    const manifest = { ...next, version: latest, installer: { ...installer, url: file.browser_download_url },
      history: [{ sha: next.commit }, { sha: commit }] }
    const check = createUpdateChecker({ pkg: { ...pkg, version }, commit, readJson: async url => {
      assert.equal(url, developmentManifest)
      return manifest
    } })
    const result = await check()
    assert.equal(result.channel, 'development')
    assert.equal(result.newer, true)
    assert.equal(result.latest, latest)
    assert.equal(result.commit, next.commit)
    assert.equal(result.download, file.browser_download_url)
  }
})

test('Canvas 不把旧 Beta 当作更新，源码检出仍跟随 v2，稳定通道不推送预览版', async () => {
  const local = { ...pkg, version: '2.0.0-canvas.6' }
  const check = createUpdateChecker({ pkg: local, commit, readJson: async url =>
    url.includes('/compare/') ? { status: 'behind' } : next })
  assert.equal((await check()).newer, false)
  const source = createUpdateChecker({ pkg: local, commit, channel: () => 'source', sourceHead: async () => commit })
  assert.equal((await source()).channel, 'source')
  const stable = createUpdateChecker({ pkg: local, channel: () => 'stable',
    readJson: async () => ({ ...pkg, releases: [release('2.0.0-canvas.7'), release(pkg.version)] }) })
  assert.equal((await stable()).newer, false)
})

test('Beta 可列出可校验的 Canvas 发行包，拒绝非规范标签和不完整的附件', async t => {
  const version = '2.0.0-canvas.3'
  const malformed = release('2.0.0-canvas.11')
  malformed.assets[0].digest = ''
  const rows = [release(version), release('2.0.0-canvas.x'), release('2.0.0-canvas.012'), release('2.0.0-dive.01'), malformed,
    { ...release('2.0.0-canvas.13'), draft: true }, release(pkg.version)]
  const check = createUpdateChecker({ pkg, readJson: async () => ({ ...next, version: '2.0.0-canvas.x' }) })
  assert.equal((await check()).ok, false)
  const pages = []
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === releaseManifest) return new Response(null, { status: 404 })
    pages.push(url)
    return Response.json(pages.length === 1 ? Array(100).fill(release('1.3.4')) : rows)
  })
  assert.deepEqual((await frameworkVersions(AbortSignal.timeout(5000), { proxyEnabled: false }, pkg.version)).map(row => row.version),
    [version, pkg.version])
  assert.deepEqual(pages, [1, 2].map(n => 'https://api.github.com/repos/aureth-labs/dsh-aurabot/releases?per_page=100&page=' + n))
})
