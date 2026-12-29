import { marketSection } from '../../client/core/console-view.ts'
import { registerCardsTests } from './persona-market-ui-cards.cases.js'
import test from 'node:test'
import assert from 'node:assert/strict'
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
    go(route) { props.initialMarketSection = marketSection(route) },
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

registerCardsTests({ mountMarket, flush, findAll, text })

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
  }, {
    go: route => routes.push(route),
    canvas: { tree: { instances: [{ moduleId: item.id, instance: '' }] } },
    navTabs: [{ id: 'ext:' + item.id }],
  })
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
