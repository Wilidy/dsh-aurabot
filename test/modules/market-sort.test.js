import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clientBundleText, injectExports, PanelScript } from '../helpers/client-bundle.js'
import { readClientSource } from '../helpers/client-source.js'

async function loadMarketTest(marketData) {
  const source = injectExports(
    await clientBundleText(),
    '{ marketTest: { Market: PluginMarket, sortMarketModules, marketTimeOf } }',
  )
  let loader
  new PanelScript(source).runInNewContext({
    window: {
      innerWidth: 1200,
      __ModuleLoader__: {
        load: (value) => {
          loader = value
        },
      },
    },
  })
  const React = {
    Component: class {},
    createContext: () => ({}),
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (initial) => {
      if (initial === null && marketData) {
        const value = marketData
        marketData = undefined
        return [value, () => {}]
      }
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useRef: (initial) => ({ current: initial }),
    useEffect() {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
  return loader.factory(() => React).marketTest
}

const modules = [
  {
    id: 'old',
    name: 'Old',
    downloads: 100,
    publishedAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-02-01T00:00:00Z',
  },
  { id: 'new', name: 'New', downloads: 1, publishedAt: '2026-11-01T00:00:00Z' },
  { id: 'none', name: 'None', downloads: 50 },
  { id: 'released', name: 'Released', downloads: 10, releasedAt: '2026-10-01T00:00:00Z' },
]

test('最新发布：按 publishedAt 倒序，缺时间的保持原顺序排在最后', async () => {
  const { sortMarketModules } = await loadMarketTest()
  assert.deepEqual(
    sortMarketModules(modules, 'latest').map((m) => m.id),
    ['new', 'released', 'old', 'none'],
  )
})

test('最近更新：updatedAt 优先，其次 publishedAt / Release 时间；缺时间排最后', async () => {
  const { sortMarketModules } = await loadMarketTest()
  assert.deepEqual(
    sortMarketModules(modules, 'updated').map((m) => m.id),
    ['new', 'released', 'old', 'none'],
  )
  const withUpdated = [
    { id: 'a', updatedAt: '2026-12-01T00:00:00Z', publishedAt: '2026-01-01T00:00:00Z' },
    { id: 'b', publishedAt: '2026-11-01T00:00:00Z' },
  ]
  assert.deepEqual(
    sortMarketModules(withUpdated, 'updated').map((m) => m.id),
    ['a', 'b'],
  )
})

test('按热度：下载次数倒序，同分按名字；默认排序完全不改原顺序', async () => {
  const { sortMarketModules } = await loadMarketTest()
  assert.deepEqual(
    sortMarketModules(modules, 'hot').map((m) => m.id),
    ['old', 'none', 'released', 'new'],
  )
  assert.deepEqual(
    sortMarketModules(modules, 'default').map((m) => m.id),
    ['old', 'new', 'none', 'released'],
  )
  assert.deepEqual(
    modules.map((m) => m.id),
    ['old', 'new', 'none', 'released'],
    '纯函数不能改原数组',
  )
})

test('时间解析：非法/缺失返回 0，发布日期和 GitHub Release 时间都能用', async () => {
  const { marketTimeOf } = await loadMarketTest()
  assert.equal(marketTimeOf({}, 'latest'), 0)
  assert.equal(marketTimeOf({ publishedAt: 'not-a-date' }, 'latest'), 0)
  assert.ok(marketTimeOf({ publishedAt: '2026-11-01T00:00:00Z' }, 'latest') > 0)
  assert.ok(marketTimeOf({ releasedAt: '2026-10-01T00:00:00Z' }, 'latest') > 0)
})

test('插件市场不足一页时按原顺序展示全部 16 项，上下翻页箭头均禁用', async () => {
  const list = Array.from({ length: 16 }, (_, i) => ({
    id: `demo-${i}`,
    name: `模块 ${i}`,
    version: '1.0.0',
  }))
  const { Market } = await loadMarketTest({ list })
  const tree = Market({ st: { modules: [] } })
  const component = tree.children.find((child) => child?.type?.name === 'PluginGrid')
  const [top, grid, bottom] = component.type(component.props).children
  assert.equal(grid.props.className, 'ab-grid ab-market-grid')
  assert.deepEqual(
    Array.from(grid.children[0], (item) => item.props.key),
    list.map((item) => item.id),
  )
  for (const pager of [top, bottom]) {
    assert.equal(pager.type, 'nav')
    const [previous, pages, next] = pager.children
    assert.equal(previous.props.disabled, true)
    assert.equal(next.props.disabled, true)
    assert.equal(pages.length, 1)
    assert.equal(pages[0].props['aria-current'], 'page')
  }
})

test('本地开发标记与作者互斥，普通插件仍可按作者筛选', async () => {
  const list = [true, false].map(localDevelopment => ({
    id: localDevelopment ? 'local' : 'published',
    version: '1.0.0', author: 'dev', localDevelopment,
  }))
  const { Market } = await loadMarketTest({ list })
  const tree = Market({ st: { modules: [] } })
  const component = tree.children.find(child => child?.type?.name === 'PluginGrid')
  const [, grid] = component.type(component.props).children
  for (const card of grid.children[0]) {
    const local = card.props.key === 'local'
    const byline = card.children[0]
    assert.equal(byline.children.some(child => child?.props?.className?.includes('ab-market-local')), local)
    assert.equal(byline.children.some(child => child?.props?.className === 'ab-market-author'), !local)
  }
})

test('已安装的社区插件从左到右显示卸载、版本和配置', async () => {
  const { Market } = await loadMarketTest({ list: [{ id: 'demo', version: '1.0.0', installed: '1.0.0' }] })
  const tree = Market({ st: { modules: [] } })
  const component = tree.children.find(child => child?.type?.name === 'PluginGrid')
  const [, grid] = component.type(component.props).children
  const footer = grid.children[0][0].children.find(child => child?.props?.className === 'ab-market-footer')
  const actions = footer.children.find(child => child?.props?.className === 'ab-market-actions')
  assert.deepEqual(actions.children.filter(Boolean).map(action => action.children[0]), ['卸载', '版本', '配置'])
})

test('市场面板源码契约：提供最新发布/最近更新两个排序入口和缺时间提示', async () => {
  const source = readClientSource()
  assert.match(source, />\s*最新发布\s*<\/option>/)
  assert.match(source, />\s*最近更新\s*<\/option>/)
  assert.ok(source.includes('const sortMarketModules = '), '排序逻辑没有抽成纯函数')
  assert.ok(
    source.includes('个模块没有发布时间/更新时间，按原顺序排在最后'),
    '缺时间字段退化为原顺序的提示',
  )
  assert.ok(!source.includes('if (hot && canHot) shown.sort(byHot)'), '旧的热度排序内联逻辑没清掉')
})
