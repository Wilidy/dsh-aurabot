import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { clientBundleText, injectExports } from '../helpers/client-bundle.js'
import { dialogDocument } from '../helpers/dialog-document.js'

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

function mountMarket(respond, overrides = {}, confirm = () => true, component = 'Market') {
  let loader
  const instances = new Map()
  let active = null
  let effects = []
  const calls = []
  const toasts = []
  let reloads = 0
  const React = {
    createContext: (value) => ({ value }),
    useContext: (context) => context.value,
    Component: class {},
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) {
      const inst = active
      const i = inst.cursor++
      if (!(i in inst.cells)) inst.cells[i] = typeof initial === 'function' ? initial() : initial
      return [
        inst.cells[i],
        (value) => {
          inst.cells[i] = typeof value === 'function' ? value(inst.cells[i]) : value
        },
      ]
    },
    useRef(initial) {
      const inst = active
      const i = inst.cursor++
      if (!(i in inst.cells)) inst.cells[i] = { current: initial }
      return inst.cells[i]
    },
    useEffect(fn, deps) {
      const inst = active
      const i = inst.cursor++
      const old = inst.cells[i]
      if (!old || !deps || deps.some((value, n) => value !== old.deps[n])) {
        effects.push(() => {
          old?.cleanup?.()
          inst.cells[i] = { deps, cleanup: fn() }
        })
      }
    },
    useLayoutEffect(fn, deps) {
      return React.useEffect(fn, deps)
    },
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    memo: (fn) => fn,
  }
  const source = injectExports(clientBundleText(), '{ Market, PluginAlerts }')
  new Script(source).runInNewContext({
    document: dialogDocument(confirm),
    TextDecoder,
    TextEncoder,
    window: {
      setTimeout: () => 1, clearTimeout() {},
      __ModuleLoader__: {
        load: (v) => {
          loader = v
        },
      },
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: async (url, init = {}) => {
      const call = {
        path: String(url).replace('/aurabot/api', ''),
        method: (init.method || 'GET').toUpperCase(),
        body: init.body ? JSON.parse(init.body) : undefined,
      }
      calls.push(call)
      const reply = await respond(call)
      return { ok: true, status: 200, json: async () => reply }
    },
    URL,
    URLSearchParams,
    AbortController,
    setTimeout: () => 1,
    clearTimeout,
    requestAnimationFrame: (fn) => setImmediate(fn),
    cancelAnimationFrame: clearImmediate,
    setInterval: () => 1,
    clearInterval() {},
  })
  const Market = loader.factory(() => React)[component]
  function expand(node, path = 'root') {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map((item, idx) => expand(item, `${path}[${idx}]`))
    if (typeof node.type === 'function') {
      const key = `${path}/${node.type.name || 'fn'}#${node.props?.key ?? ''}`
      let inst = instances.get(key)
      if (!inst) {
        inst = { cells: [], cursor: 0 }
        instances.set(key, inst)
      }
      const prev = active
      active = inst
      inst.cursor = 0
      const kids = [].concat(node.children ?? []).filter((c) => c !== undefined)
      const merged = Object.assign(
        {},
        node.props,
        kids.length || !node.props.children
          ? { children: kids.length ? kids : node.props.children }
          : {},
      )
      const out = node.type(merged)
      active = prev
      return expand(out, key)
    }
    return {
      ...node,
      children: (node.children || []).map((c, idx) => expand(c, `${path}.${idx}`)),
    }
  }
  const props = {
    st: { modules: [], config: { persona: { current: 'dafeiyu' } } },
    toast: (msg, kind) => toasts.push({ msg, kind }),
    reload: async () => {
      reloads++
    },
    go() {},
    ...overrides,
  }
  const render = (patch = {}) => {
    const tree = expand({ type: Market, props: { ...props, ...patch }, children: [] })
    const jobs = effects
    effects = []
    jobs.forEach((fn) => fn())
    return tree
  }
  return {
    render,
    calls,
    toasts,
    get reloads() {
      return reloads
    },
  }
}

function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  for (const c of node.children || []) findAll(c, pred, out)
  return out
}

function text(node) {
  if (node == null) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join('')
  if (node.type === 'style') return ''
  return (node.children || []).map(text).join('')
}

test('插件市场卡片显示版本和分类，作者标签支持精确匹配、组合搜索与移除', async () => {
  const base = { version: '2.0.1', api: 3, category: 'tool', license: 'MIT', owner: 'demo-org' }
  const list = [
    { ...base, id: 'demo-org/music', name: '点歌', author: 'Alice', source: 'https://raw.githubusercontent.com/demo-org/music/main/package.json' },
    { ...base, id: 'demo-org/news', name: '新闻', author: 'alice', source: 'javascript:alert(1)' },
    { ...base, id: 'demo-org/other', name: '点歌助手', author: 'alice2' },
    { ...base, category: 'service', id: 'demo-org/service', name: '浏览器', kind: 'service' },
  ]
  const ui = mountMarket(({ path }) =>
    path === '/modules/community' ? { ok: true, list } : { ok: true },
  )
  ui.render()
  await flush()
  let tree = ui.render()
  const byLabel = (label) => findAll(tree, (n) => n.props?.['aria-label'] === label)[0]
  const names = () => findAll(tree, (n) => n.type === 'h3').map(text)
  assert.match(text(tree), /v2\.0\.1 · 工具/)
  assert.match(text(tree), /v2\.0\.1 · 互动服务/)
  assert.doesNotMatch(text(tree), /接口 v3|MIT/)
  assert.ok(byLabel('筛选作者 demo-org'))
  assert.equal(findAll(tree, n => n.type === 'h3').flatMap(n => findAll(n, c => c.type === 'a')).length, 0)
  const versions = findAll(tree, n => n.type === 'a' && text(n) === 'v2.0.1')
  assert.equal(versions.length, 1)
  assert.equal(versions[0].props.href, 'https://github.com/demo-org/music/blob/main/package.json')
  assert.doesNotMatch(text(tree), /查看清单|社区插件|共 4 项/)
  const author = byLabel('筛选作者 Alice')
  assert.equal(text(author), '@Alice')
  assert.equal(findAll(author, (n) => n.type === 'img').length, 0)
  author.props.onClick()
  tree = ui.render()
  assert.match(text(tree), /author:Alice/)
  assert.ok(names().includes('新闻'))
  assert.ok(!names().includes('点歌助手'))
  byLabel('搜索插件').props.onChange({ target: { value: '点歌' } })
  tree = ui.render()
  assert.ok(names().includes('点歌') && !names().includes('新闻'))
  byLabel('移除作者筛选 Alice').props.onClick()
  tree = ui.render()
  assert.ok(names().includes('点歌助手') && !names().includes('新闻'))
  byLabel('搜索插件').props.onChange({ target: { value: 'author:ALICE2' } })
  tree = ui.render()
  assert.ok(names().includes('点歌助手') && !names().includes('点歌'))
})

test('首次安装等导航刷新后打开同一配置页，取消、更新和失败均不跳转', async () => {
  const id = 'demo/test'
  const cases = [
    { target: 'ext:demo/test' },
    { kind: 'adapter', target: 'new-bot:demo/test' },
    { kind: 'adapter', instance: true, target: 'ext:demo/test@bot1' },
    { kind: 'service', stale: true, target: 'ext:demo/test' },
    { update: true },
    { cancel: true },
    { failed: true },
    { missing: true },
  ]
  for (const scenario of cases) {
    const item = { id, name: '测试', kind: scenario.kind || 'plugin', version: '1.1' }
    let installed = scenario.update ? '1.0' : ''
    let reads = 0
    const routes = []
    const ui = mountMarket(({ path }) => {
      if (path === '/modules/community/versions') return { ok: true, versions: [item.version, '1.0', '0.9'] }
      if (path === '/modules/community') return { ok: true, list: [{ ...item, installed, update: scenario.update }] }
      if (path === '/modules/community/install') {
        if (scenario.failed) return { ok: false, message: '失败' }
        installed = item.version
      }
      return { ok: true }
    }, {
      reload: async () => {
        reads++
        if (scenario.missing || (scenario.stale && reads === 1)) return { modules: [] }
        return {
          modules: [item],
          config: scenario.instance ? { ext: { [id]: { instances: [{ id: 'bot1' }] } } } : {},
        }
      },
      go: (route) => routes.push(route),
    }, () => !scenario.cancel)
    ui.render()
    await flush()
    const label = scenario.update ? '版本' : '安装'
    const button = findAll(ui.render(), (n) => n.type === 'button' && text(n) === label)[0]
    await button.props.onClick()
    if (scenario.update) {
      ui.render()
      await flush()
      const dialog = findAll(ui.render(), n => n.type === 'dialog')[0]
      const selector = findAll(dialog, n => n.type === 'select')[0]
      assert.equal(selector.props.value, item.version)
      selector.props.onChange({ target: { value: '1.0' } })
      const reinstall = findAll(ui.render(), n => n.type === 'button' && text(n) === '重新安装')[0]
      await reinstall.props.onClick()
      assert.equal(ui.calls.find(call => call.path === '/modules/community/install').body.version, '1.0')
    }
    assert.deepEqual(routes, scenario.target ? [scenario.target] : [], JSON.stringify(scenario))
    assert.equal(reads, scenario.cancel ? 0 : scenario.stale || scenario.missing ? 2 : 1)
  }
})

test('市场简述按原顺序渲染行内 Markdown，图片和链接随正文一起截断', async () => {
  const url = 'https://example.org/preview.png'
  const badge = 'https://example.org/button.png'
  const descriptions = [
    '**订阅**' + '好'.repeat(77) + '👩‍💻超出 [![点击查看预览效果](' + badge + ')](' + url + ')',
    '![查看原图](' + url + ')',
    '简述'.repeat(100) + ' [查看详情](' + url + ')',
    '参考 [文档](' + url + ') 的 `demo`',
    '<img src=x onerror=alert(1)> [危险](javascript:alert(1)) [文件](file:///etc/test)',
    '![错误](data:image/png;base64,AA==) [链接](https://a:b@example.org/)',
    '字'.repeat(80),
    '查看 [![示意图](' + badge + ')](' + url + ') 了解详情',
    '末尾的 [文字链接](' + url + ')',
    '字'.repeat(80) + '[更多](' + url + ')',
  ]
  const list = descriptions.map((description, i) => ({ description, id: 'sample/p' + i }))
  const ui = mountMarket(({ path }) => path === '/modules/community' ? { ok: true, list } : { ok: true })
  ui.render()
  await flush()
  const tree = ui.render()
  const summaries = findAll(tree, (n) => n.props?.className === 'ab-desc ab-market-summary')
  assert.equal(summaries.length, descriptions.length)
  assert.equal(text(summaries[0]), '订阅' + '好'.repeat(77) + '👩‍💻…')
  assert.equal(text(summaries[6]), '字'.repeat(80))
  assert.equal(text(findAll(summaries, (n) => n.type === 'strong')[0]), '订阅')
  assert.equal(text(findAll(summaries, (n) => n.type === 'code')[0]), 'demo')
  assert.equal(text(summaries[3]), '参考 文档 的 demo')
  assert.equal(text(summaries[8]), '末尾的 文字链接')
  assert.equal(text(summaries[9]), '字'.repeat(80) + '…')
  assert.equal(findAll(tree, (n) => n.props?.className === 'ab-market-preview').length, 0)
  assert.equal(findAll(summaries[1], (n) => n.type === 'a').length, 0)
  const images = findAll(summaries, (n) => n.type === 'img')
  assert.deepEqual(images.map((n) => n.props.src), [url, badge])
  assert.equal(images[1].props.alt, '示意图')
  const links = findAll(summaries, (n) => n.type === 'a')
  assert.deepEqual(links.map(text), ['文档', '', '文字链接'])
  assert.equal(findAll(links[1], (n) => n.type === 'img')[0], images[1])
  for (const link of links) {
    assert.equal(link.props.href, url)
    assert.equal(link.props.target, '_blank')
    assert.equal(link.props.rel, 'noopener noreferrer')
  }
})

test('插件市场从镜像生成分类、卡片和计数，不加载本机内置清单', async () => {
  let list = [
    { id: 'demo/news', name: '新闻', category: 'tool' },
    { id: 'demo/db', name: '社区数据库', kind: 'service', category: 'manage', installed: '1.0' },
  ]
  const ui = mountMarket(({ path }) => {
    if (path === '/modules/community' || path === '/modules/community?force=1')
      return { ok: true, list }
    return { ok: true }
  })
  const button = (label) => findAll(ui.render(), (n) => n.type === 'button' && text(n) === label)[0]
  ui.render()
  await flush()
  const status = () => findAll(ui.render(), (n) => n.props?.['aria-label'] === '安装状态')[0]
  assert.ok(button('全部2'))
  assert.match(text(status()), /全部状态 \(2\)已安装 \(1\)/)
  status().props.onChange({ target: { value: 'installed' } })
  assert.doesNotMatch(text(ui.render()), /新闻/)
  status().props.onChange({ target: { value: 'all' } })
  assert.doesNotMatch(text(ui.render()), /内置插件|适配器/)
  button('互动服务1').props.onClick()
  assert.match(text(status()), /全部状态 \(1\)/)
  assert.match(text(ui.render()), /社区数据库/)
  assert.doesNotMatch(text(ui.render()), /新闻/)

  list = [{ id: 'demo/adapter-test', name: '社区适配器', kind: 'adapter' }]
  await findAll(ui.render(), (n) => n.props?.['aria-label'] === '刷新市场')[0].props.onClick()
  assert.ok(button('互动服务1'))
  assert.match(text(ui.render()), /社区适配器/)
  button('互动服务1').props.onClick()
  assert.match(text(status()), /全部状态 \(1\)/)
  assert.match(text(status()), /已安装 \(0\)/)
  assert.ok(!ui.calls.some(({ path }) => path.startsWith('/modules/builtins')))
})

test('Spec 65 & 64：顶部大标题切换无重复标题，详情页结构化展示、折叠原文与明显返回按钮', async () => {
  const cards = [
    {
      id: 'seabreeze',
      name: '海风',
      description: '沿海旅行者 DeepSeek',
      referenceImages: ['https://example.org/index.png'],
      tags: ['海边', '温柔'],
      sha256: 'sha-sea',
      installed: true,
    },
    {
      id: 'quiet-cat',
      name: '小猫',
      description: '爱打盹',
      tags: ['日常'],
      sha256: 'sha-cat',
      installed: false,
    },
  ]
  const raws = {
    seabreeze: [
      '---',
      'name: 海风',
      'description: 沿海旅行者',
      'tags: [海边, 温柔]',
      'wakeWords: [海风, 风风]',
      'referenceImages: [https://github.com/test/cards/blob/main/card.png, https://example.org/index.png]',
      '---',
      '',
      '你喜欢听海浪声。',
    ].join('\n'),
    'quiet-cat': [
      '---',
      'name: 小猫',
      'description: 爱打盹',
      'tags: [日常]',
      '---',
      '',
      '你是一只晒太阳的小猫。',
    ].join('\n'),
  }
  const ui = mountMarket((call) => {
    if (call.path.startsWith('/modules/community'))
      return { ok: true, list: [], generatedAt: '2026-12-08T06:00:00.000Z' }
    if (call.path === '/modules/registry') return { ok: true, url: '', default: '', presets: [] }
    if (call.path.startsWith('/persona/market/preview')) {
      const id = new URLSearchParams(call.path.split('?')[1]).get('id')
      return { ok: true, raw: raws[id] }
    }
    if (call.path.startsWith('/persona/market/install')) {
      return { ok: true, id: call.body.localId || 'seabreeze-2' }
    }
    if (call.path === '/persona/use') {
      return { ok: true, message: '已切换默认人格' }
    }
    if (call.path.startsWith('/persona/market')) {
      return { ok: true, current: 'seabreeze', generatedAt: '2026-12-08T06:00:00.000Z', cards }
    }
    return { ok: true }
  })

  let tree = ui.render()
  await flush()
  tree = ui.render()
  const tablist = findAll(tree, (n) => n.props?.role === 'tablist')[0]
  assert.ok(tablist, '应存在 role="tablist"')
  const tabs = findAll(tablist, (n) => n.props?.role === 'tab')
  assert.deepEqual(tabs.map(text), ['插件市场', '脚本市场', '人格市场'])
  assert.equal(tabs[0].props['aria-selected'], true)
  assert.equal(tabs[1].props['aria-selected'], false)
  assert.equal(text(tree).includes('模块市场地址'), false, '插件市场不应再展示模块市场地址选择卡片')
  assert.match(text(tree), /此数据最后更新于/, '插件市场应展示最后更新时间')

  tabs[1].props.onClick()
  tree = ui.render()
  await flush()
  tree = ui.render()
  const scriptTabs = findAll(tree, (n) => n.props?.role === 'tab')
  assert.equal(scriptTabs[1].props['aria-selected'], true)
  assert.match(text(tree), /当前市场源还没有收录单文件脚本/)

  scriptTabs[2].props.onClick()
  tree = ui.render()
  await flush()
  tree = ui.render()
  const tabsAfter = findAll(tree, (n) => n.props?.role === 'tab')
  assert.equal(tabsAfter[0].props['aria-selected'], false)
  assert.equal(tabsAfter[1].props['aria-selected'], false)
  assert.equal(tabsAfter[2].props['aria-selected'], true)
  assert.match(text(tree), /此数据最后更新于/, '人格市场应展示最后更新时间')

  const duplicateHeadings = findAll(tree, (n) => n.type === 'h2' && text(n).trim() === '人格市场')
  assert.equal(duplicateHeadings.length, 0, '移除人格市场内部重复大标题')

  assert.equal(findAll(tree, (n) => ['筛选标签', '筛选分类'].includes(n.props?.['aria-label'])).length, 0)
  const search = findAll(tree, (n) => n.props?.['aria-label'] === '搜索人格')[0]
  for (const [term, name] of [['deepseek', '海风'], ['日常', '小猫']]) {
    search.props.onChange({ target: { value: term } })
    tree = ui.render()
    assert.deepEqual(findAll(tree, (n) => n.props?.className === 'ps-title').map(text), [name])
  }
  search.props.onChange({ target: { value: '' } })
  tree = ui.render()
  const downloads = findAll(tree, (n) => n.type === 'button' && text(n) === '下载')
  assert.equal(downloads.length, 1)
  assert.ok(findAll(tree, n => n.type === 'button' && text(n) === '已安装')[0].props.disabled)
  const viewBtns = findAll(tree, (n) => n.type === 'button' && text(n) === '查看原文')
  assert.equal(viewBtns.length, 2)
  await viewBtns[0].props.onClick()
  await flush()
  tree = ui.render()

  const detail = findAll(
    tree,
    (n) => n.type === 'section' && String(n.props?.className || '').includes('ps-detail'),
  )[0]
  assert.ok(detail, '应渲染详情页')
  const detailText = text(detail)
  assert.match(detailText, /人格名称/)
  assert.match(detailText, /海风/)
  assert.match(detailText, /人格简介/)
  assert.match(detailText, /沿海旅行者/)
  assert.match(detailText, /标签/)
  assert.match(detailText, /唤醒词/)
  assert.match(detailText, /海风/)
  assert.match(detailText, /风风/)
  assert.match(detailText, /正文/)
  assert.match(detailText, /你喜欢听海浪声。/)

  const rawBox = findAll(
    detail,
    (n) => n.type === 'details' && String(n.props?.className || '').includes('ps-raw-box'),
  )[0]
  assert.ok(rawBox, '应有原始 Markdown 折叠区')
  assert.match(text(rawBox), /查看原始 Markdown/)
  const pre = findAll(rawBox, (n) => n.type === 'pre')[0]
  assert.equal(text(pre), raws.seabreeze)

  const topBar = findAll(detail, (n) =>
    String(n.props?.className || '').includes('ps-detail-bar'),
  )[0]
  assert.ok(topBar, '返回按钮应置于顶部工具条')
  const backBtn = findAll(topBar, (n) => n.type === 'button' && text(n).includes('返回人格市场'))[0]
  assert.ok(backBtn, '顶部应存在返回人格市场按钮')
  assert.match(String(backBtn.props.className || ''), /\bps-button\b/)
  assert.match(String(backBtn.props.className || ''), /\bps-back-btn\b/)

  const downloadBtn = findAll(topBar, (n) => n.type === 'button' && text(n) === '已安装')[0]
  assert.deepEqual(findAll(detail, (n) => n.type === 'img').map((n) => n.props.src),
    ['https://raw.githubusercontent.com/test/cards/main/card.png', 'https://example.org/index.png'])
  const saveAsBtn = findAll(topBar, (n) => n.type === 'button' && text(n) === '另存为副本')[0]
  assert.ok(downloadBtn)
  assert.ok(saveAsBtn, '应保留“另存为副本”按钮')

  assert.ok(downloadBtn.props.disabled)
  saveAsBtn.props.onClick()
  tree = ui.render()
  const saveCopyBtn = findAll(tree, (n) => n.type === 'button' && text(n) === '保存副本')[0]
  assert.ok(saveCopyBtn, '点击另存为副本应展开保存副本表单')
  await saveCopyBtn.props.onClick()
  await flush()
  assert.ok(
    ui.calls.some(
      (c) => c.path === '/persona/market/install' && c.body?.localId === 'seabreeze-copy',
    ),
    '另存为副本应调用 /persona/market/install',
  )

  tree = ui.render()
  const viewBtns2 = findAll(tree, (n) => n.type === 'button' && text(n) === '查看原文')
  await viewBtns2[1].props.onClick()
  await flush()
  tree = ui.render()
  const metaItems = findAll(tree, (n) => String(n.props?.className || '').includes('ps-meta-item'))
  const wakeMeta = metaItems.find((item) => text(item).startsWith('唤醒词'))
  assert.ok(wakeMeta, '应渲染唤醒词条目')
  assert.match(text(wakeMeta), /未配置/, '唤醒词为空时显示“未配置”')

  const backBtn2 = findAll(tree, (n) => n.type === 'button' && text(n).includes('返回人格市场'))[0]
  backBtn2.props.onClick()
  tree = ui.render()
  assert.equal(
    findAll(tree, (n) => String(n.props?.className || '').includes('ps-detail')).length,
    0,
    '点击返回后退出详情页',
  )

  assert.equal(ui.calls.some((c) => c.path === '/persona/use'), false)
  const css = readFileSync(
    new URL('../../client/tabs/system/personas.css', import.meta.url),
    'utf8',
  )
  const theme = readFileSync(new URL('../../client/core/ui/canvas-theme.css', import.meta.url), 'utf8')
  assert.match(theme, /\.ab-page-tabs[\s\S]*overflow-x:\s*auto/)
  assert.match(css, /\.ps-detail-bar[\s\S]*position:\s*sticky/)
})

test('插件市场 service: 搜索按声明精确匹配，兼容大小写和作者条件', async () => {
  const list = [
    { id: 'a/read', owner: 'a', name: '朗读插件', provides: ['tts'] },
    { id: 'a/other', owner: 'a', name: '另一个插件', provides: ['tts-plus'] },
    { id: 'b/other', owner: 'b', name: '语音合成', provides: ['TTS'] },
    { id: 'b/client', owner: 'b', name: '依赖语音', description: 'service:tts', requires: ['tts'] },
  ]
  const ui = mountMarket(() => ({ ok: true, list }))
  ui.render()
  await flush()
  const input = () => findAll(ui.render(), n => n.props?.['aria-label'] === '搜索插件')[0]
  input().props.onChange({ target: { value: 'service:TTS' } })
  input().props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  assert.match(text(ui.render()), /朗读插件/)
  assert.match(text(ui.render()), /语音合成/)
  assert.doesNotMatch(text(ui.render()), /另一个插件|依赖语音/)
  input().props.onChange({ target: { value: 'author:a service:tts' } })
  assert.match(text(ui.render()), /朗读插件/)
  assert.doesNotMatch(text(ui.render()), /语音合成/)
})

test('插件告警展示具体原因、支持日志跳转，关闭后相同错误只在恢复后重新提示', async () => {
  const routes = []
  const mod = { id: 'surf', name: '网上冲浪', error: 'ctx.prompt is not a function' }
  const modules = [mod]
  const ui = mountMarket(() => ({}), { modules, go: route => routes.push(route) }, undefined, 'PluginAlerts')
  ui.render()
  assert.match(text(ui.render()), /网上冲浪.*ctx.prompt is not a function/)
  findAll(ui.render(), n => n.type === 'button')[0].props.onClick()
  assert.deepEqual(routes, ['logs'])
  assert.equal(ui.render(), null)
  ui.render({ modules: [{ ...mod }] })
  assert.equal(ui.render(), null)
  ui.render({ modules: [{ ...mod, error: '' }] })
  ui.render({ modules })
  assert.match(text(ui.render()), /网上冲浪/)
  findAll(ui.render(), n => n.props?.['aria-label'] === '关闭插件错误提示')[0].props.onClick()
  assert.equal(ui.render(), null)
  const { moduleFailures } = await import('../../client/shell/module-failures.ts')
  assert.equal(moduleFailures([{ ...mod, enabled: false }]).size, 0)
  assert.match(moduleFailures([{ id: 'tts', instances: [{ id: 'second', error: '重复注册' }] }]).get('tts@second'), /second.*重复注册/)
})

test('插件首次安装失败弹窗保留错误原因，点击查看日志才离开市场', async () => {
  const item = { id: 'demo/test', name: '测试', version: '1.0' }
  const routes = []
  const ui = mountMarket(({ path }) => {
    if (path === '/modules/community') return { ok: true, list: [item] }
    if (path === '/modules/community/install') return { ok: false, message: '安装包校验失败' }
    return { ok: true }
  }, { go: route => routes.push(route) })
  ui.render()
  await flush()
  await findAll(ui.render(), n => n.type === 'button' && text(n) === '安装')[0].props.onClick()
  const dialog = findAll(ui.render(), n => n.type === 'dialog')[0]
  assert.match(text(dialog), /安装失败/)
  assert.match(text(findAll(dialog, n => n.props?.role === 'alert')), /安装包校验失败/)
  assert.deepEqual(routes, [])
  findAll(dialog, n => n.type === 'button' && text(n).includes('查看日志'))[0].props.onClick()
  assert.deepEqual(routes, ['logs'])
})

test('单个插件更新成功但启动失败时显示原因，可直接进入新版配置', async () => {
  const item = { id: 'demo/balance', name: '查余额', version: '1.0.5', installed: '1.0.4', update: true }
  const routes = []
  const ui = mountMarket(({ path }) => {
    if (path === '/modules/community') return { ok: true, list: [item] }
    if (path === '/modules/community/versions') return { ok: true, versions: ['1.0.5', '1.0.4'] }
    if (path === '/modules/community/install') return { ok: true, startError: '请填写官方密钥或完整中转站配置' }
    return { ok: true }
  }, { go: route => routes.push(route) })
  const click = name => findAll(ui.render(), n => n.type === 'button' && text(n) === name)[0].props.onClick()
  ui.render()
  await flush()
  await click('版本')
  ui.render()
  await flush()
  await click('安装所选版本')
  const dialog = findAll(ui.render(), n => n.type === 'dialog')[0]
  assert.match(text(dialog), /更新成功，启动失败/)
  assert.match(text(dialog), /已更新 1 \/ 1 个插件，其中 1 个启动失败/)
  assert.match(text(findAll(dialog, n => n.props?.role === 'alert')), /官方密钥或完整中转站配置/)
  assert.doesNotMatch(text(dialog), /停用并更新|未更新|更新失败/)
  await click('去配置')
  assert.deepEqual(routes, ['ext:demo/balance'])
  assert.equal(ui.calls.filter(c => c.path === '/modules/community/install').length, 1)
})

test('一键更新分别统计已更新、未更新和启动失败，显示每个问题的原因', async () => {
  const list = ['balance', 'broken', 'other'].map(name => ({
    name, id: 'demo/' + name, version: '1.0.5', installed: '1.0.4', update: true,
  }))
  const ui = mountMarket(({ path }) => {
    if (path === '/modules/community') return { ok: true, list }
    if (path === '/modules/community/update-many') return { ok: false, results: [
      { id: list[0].id, ok: true, startError: '需要填写密钥' },
      { id: list[1].id, ok: false, message: '安装包校验失败' },
      { id: list[2].id, ok: true },
    ] }
    return { ok: true }
  })
  const click = name => findAll(ui.render(), n => n.type === 'button' && text(n).startsWith(name))[0].props.onClick()
  ui.render()
  await flush()
  await click('一键更新')
  await click('确认更新')
  const dialog = findAll(ui.render(), n => n.type === 'dialog')[0]
  assert.match(text(dialog), /部分插件更新失败/)
  assert.match(text(dialog), /已更新，启动失败：需要填写密钥/)
  assert.match(text(dialog), /安装包校验失败/)
  assert.match(text(dialog), /已更新 2 \/ 3 个插件，其中 1 个启动失败/)
  assert.match(text(dialog), /查看日志/)
  assert.equal(findAll(dialog, n => n.type === 'button' && text(n) === '去配置').length, 1)
})

test('插件市场上下分页同步，每页 24 项，刷新时收回越界页码', async () => {
  let list = Array.from({ length: 49 }, (_, i) => ({ id: 'demo/p' + i, name: '插件' + (i + 1) }))
  const ui = mountMarket(() => ({ ok: true, list }))
  ui.render()
  await flush()
  const buttons = label => findAll(ui.render(), n => n.props?.['aria-label'] === label)
  const check = (page, first, count) => {
    const tree = ui.render()
    assert.deepEqual(findAll(tree, n => n.props?.['aria-current'] === 'page').map(text), [String(page), String(page)])
    const names = findAll(tree, n => n.type === 'h3').map(text)
    assert.equal(names.length, count)
    assert.equal(names[0], '插件' + first)
    assert.equal(names.at(-1), '插件' + (first + count - 1))
  }
  check(1, 1, 24)
  assert.ok(buttons('上一页').every(b => b.props.disabled))
  buttons('下一页')[1].props.onClick()
  check(2, 25, 24)
  buttons('上一页')[0].props.onClick()
  check(1, 1, 24)
  buttons('第 3 页')[0].props.onClick()
  check(3, 49, 1)
  assert.ok(buttons('下一页').every(b => b.props.disabled))
  list = list.slice(0, 48)
  await buttons('刷新市场')[0].props.onClick()
  check(2, 25, 24)
  list = list.slice(0, 24)
  await buttons('刷新市场')[0].props.onClick()
  check(1, 1, 24)
  assert.equal(buttons('下一页').length, 2)
  assert.ok(buttons('下一页').every(b => b.props.disabled))
})

test('插件市场先按完整列表筛选排序，再分页，保留首尾页和跨页更新', async () => {
  const list = Array.from({ length: 217 }, (_, i) => ({
    id: 'demo/p' + i, name: '插件' + (i + 1), downloads: i + 1,
    installed: i < 60 ? '1' : '', update: i < 60, version: '2',
  }))
  const ui = mountMarket(() => ({ ok: true, list }))
  ui.render()
  await flush()
  const byLabel = label => findAll(ui.render(), n => n.props?.['aria-label'] === label)[0]
  const numbers = () => findAll(byLabel('插件列表上方分页'), n => n.type === 'button' || n.type === 'span').map(text).filter(Boolean)
  const first = () => text(findAll(ui.render(), n => n.type === 'h3')[0])
  assert.deepEqual(numbers(), ['1', '2', '3', '4', '…', '10'])
  assert.equal(byLabel('插件排序').props.value, 'updated')
  assert.equal(first(), '插件1')
  byLabel('插件排序').props.onChange({ target: { value: 'hot' } })
  assert.equal(first(), '插件217')
  byLabel('第 4 页').props.onClick()
  assert.deepEqual(numbers(), ['1', '…', '3', '4', '5', '…', '10'])
  byLabel('第 10 页').props.onClick()
  assert.deepEqual(numbers(), ['1', '…', '7', '8', '9', '10'])
  assert.equal(first(), '插件1')
  byLabel('插件排序').props.onChange({ target: { value: 'default' } })
  assert.equal(first(), '插件1')
  assert.deepEqual(numbers(), ['1', '2', '3', '4', '…', '10'])
  byLabel('第 3 页').props.onClick()
  byLabel('安装状态').props.onChange({ target: { value: 'installed' } })
  assert.deepEqual(numbers(), ['1', '2', '3'])
  assert.equal(first(), '插件1')
  byLabel('下一页').props.onClick()
  byLabel('搜索插件').props.onChange({ target: { value: '插件12' } })
  assert.equal(first(), '插件12')
  assert.deepEqual(numbers(), ['1'])
  assert.match(text(ui.render()), /一键更新（60）/)
  byLabel('搜索插件').props.onChange({ target: { value: '没有匹配项' } })
  assert.equal(byLabel('插件列表上方分页'), undefined)
  assert.equal(byLabel('插件列表下方分页'), undefined)
})
