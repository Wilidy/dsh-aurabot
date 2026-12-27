import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createCommunity } from '../../src/core/module/market/community.ts'

const url = 'https://example.test/market.json'
function entry(owner, name, metadata = {}) {
  return {
    id: `${owner}/${name}`,
    owner,
    name,
    version: '1.0.0',
    api: 3,
    minPluginVersion: '1.0.0',
    source: `https://github.com/${owner}/${name}/blob/main/package.json`,
    artifact: { url: `https://example.test/${name}.zip`, size: 1, sha256: '0'.repeat(64) },
    ...metadata,
  }
}
function setup(entries) {
  const requests = []
  const community = createCommunity({
    mods: { status: () => [] },
    getConfig: () => ({}),
    version: '2.0.0',
    registryUrl: url,
    fetcher: async (target) => {
      requests.push(String(target))
      assert.equal(String(target), url)
      return Response.json({ schema: 2, entries })
    },
  })
  return { requests, community }
}

test('市场读取索引聚合的下载量，区分同名插件的作者并保留零次', async () => {
  const entries = [
    entry('first', 'song', { downloads: 17 }),
    entry('second', 'song', { downloads: 0 }),
  ]
  const { community, requests } = setup(entries)
  const { list } = await community.list()
  assert.deepEqual(
    list.map((m) => [m.id, m.downloads, m.source]),
    entries.map((m) => [m.id, m.downloads, m.source]),
  )
  assert.deepEqual(requests, [url])
})

test('缺少下载统计的条目仍可浏览', async () => {
  const { community } = setup([entry('first', 'pet')])
  const {
    list: [item],
  } = await community.list()
  assert.equal(item.id, 'first/pet')
  assert.equal(item.downloads, undefined)
  assert.equal(item.blocked, '')
})

test('索引缓存下载量，强制刷新读回新统计', async () => {
  const pet = entry('first', 'pet', { downloads: 2 })
  const { community, requests } = setup([pet])
  assert.equal((await community.list()).list[0].downloads, 2)
  pet.downloads = 5
  assert.equal((await community.list()).list[0].downloads, 2)
  assert.equal((await community.list({ force: true })).list[0].downloads, 5)
  assert.deepEqual(requests, [url, url])
})

test('索引提供发布日期与更新时间，缺省时间保持缺省', async () => {
  const publishedAt = '2025-10-02T01:00:00Z',
    updatedAt = '2026-04-03T00:00:00Z'
  const { community } = setup([
    entry('first', 'pet', { publishedAt, updatedAt }),
    entry('first', 'other'),
  ])
  const {
    list: [pet, other],
  } = await community.list()
  assert.equal(pet.publishedAt, publishedAt)
  assert.equal(pet.updatedAt, updatedAt)
  assert.equal(other.publishedAt, undefined)
})

const panel = readFileSync(
  new URL('../../client/tabs/system/PluginMarket.tsx', import.meta.url),
  'utf8',
)
const modulePanels = [panel, ...['ModulePanels.tsx', 'ExtensionPage.tsx'].map(file =>
  readFileSync(new URL('../../client/tabs/system/' + file, import.meta.url), 'utf8'),
)].join('\n')
test('市场面板显示下载量并可按热度排序', () => {
  assert.match(panel, /m\.downloads/)
  assert.match(panel, /按热度/)
  assert.match(panel, /sortMarketModules/)
})
test('市场面板连续滚动时延迟视口外卡片布局', () => {
  const css = readFileSync(new URL('../../client/core/ui/base-styles.css', import.meta.url), 'utf8')
  assert.match(css, /\.ab-market-grid\s*>\s*\.ab-card\s*\{[^}]*content-visibility:\s*auto\b/)
  assert.match(css, /\.ab-market-grid\s*>\s*\.ab-card\s*\{[^}]*contain-intrinsic-block-size:\s*auto\s+\d+px/)
})
test('市场面板版本链接使用 GitHub 清单来源', () => {
  assert.match(panel, /data-hint="在 GitHub 查看 package\.json"/)
  assert.match(panel, /aria-description="在 GitHub 查看 package\.json"/)
  assert.doesNotMatch(panel, /\btitle="在 GitHub 查看 package\.json"/)
  assert.doesNotMatch(modulePanels, /查看清单/)
  assert.match(panel, /href=\{url\}\s+target="_blank"\s+rel="noreferrer"/)
})
test('市场面板已移除模块市场地址选择并展示数据更新时间', () => {
  assert.equal(modulePanels.includes('title="模块市场地址"'), false)
  assert.match(panel, /此数据最后更新于/)
})
