import test from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../../src/core/config/state/normalize.ts'
import { createUpdateChecker, developmentManifest } from '../../src/core/runtime/update.ts'
import { installedCommit } from '../../src/core/runtime/revision.ts'
import { frameworkVersions } from '../../src/core/runtime/releases.ts'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const pkg = { name: 'dsh-aurabot-qq', version: '2.0.0-beta.35' }
const commit = 'a'.repeat(40)
const next = { ...pkg, commit: 'b'.repeat(40), sha256: 'c'.repeat(64), size: 123 }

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
  assert.equal(a.download, 'https://github.com/aureth-labs/dsh-aurabot/archive/' + next.commit + '.tar.gz')
  await check()
  assert.equal(urls.length, 2)
  await check({ force: true })
  assert.equal(urls.length, 4)
  channel = 'stable'
  assert.equal((await check()).latest, '2.0.1')
  assert.equal(urls.length, 5)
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
  for (const patch of [null, { version: '1.3.4' }, { name: 'fake' }, { commit: 'abc' }, { size: -1 }, { sha256: '' }]) {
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
    if (request !== developmentManifest) return new Response(null, { status: 403 })
    return Response.json({
      ...next,
      releases: [asset, { ...asset, digest: '' }, { ...asset, browser_download_url: 'https://example.org/' }]
        .map((item) => ({ tag_name: 'v' + version, assets: [item] })),
    })
  })
  assert.deepEqual(await frameworkVersions(), [{ version, url, size: 123, sha256: next.sha256 }])
})
