import { registerProfilesTests } from './acceptance-feedback-profiles.cases.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { setImmediate as flush } from 'node:timers/promises'
import { clientBundleText, injectExports } from '../helpers/client-bundle.js'
import { find, text } from '../helpers/panel-render.js'
import { DEFAULTS } from '../../src/core/config/shape/defaults.ts'

registerProfilesTests()

test('首页对话隐藏内部适配器、市场页去掉模块市场大标题、保存提示独立悬浮且停用提示在使用说明上方', async () => {
  let slots = []
  let cursor = 0
  let runningEffects = false
  const rootSlots = []
  const slot = (initial) => {
    const i = cursor++
    if (!(i in slots)) slots[i] = initial()
    return i
  }
  const effect = (fn, deps) => {
    const i = slot(() => undefined)
    if (runningEffects && (!deps || !slots[i] || deps.some((v, n) => !Object.is(v, slots[i][n])))) {
      slots[i] = deps
      fn()
    }
  }
  const React = {
    frame(root) {
      slots = root ? rootSlots : []
      cursor = 0
      runningEffects = root
    },
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    createContext(value) {
      const context = { value }
      context.Provider = { context }
      return context
    },
    useContext: (context) => context.value,
    Fragment: 'fragment',
    Component: class {
      constructor(props) {
        this.props = props
      }
    },
    useState(initial) {
      const values = slots
      const i = slot(() => (typeof initial === 'function' ? initial() : initial))
      return [
        values[i],
        (value) => {
          values[i] = typeof value === 'function' ? value(values[i]) : value
        },
      ]
    },
    useEffect: effect,
    useLayoutEffect: effect,
    useId: () => 'field-' + slot(() => null),
    useRef: (value) => slots[slot(() => ({ current: value }))],
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  }
  const boot = {
    ok: true,
    bootId: 'boot-1',
    configRevision: 1,
    version: '2.0.0',
    controls: { enabled: true, debug: false, safeMode: false },
    connections: [
      { instanceId: 'adapter-sandbox', id: 'home', platform: 'sandbox', selfId: 'local', status: 'online' },
      { instanceId: 'adapter-qq-official', id: 'real', platform: 'qq', selfId: '123', status: 'online' },
    ],
    modulesReady: true,
    navigationRevision: 1,
    modules: [
      {
        id: 'adapter-sandbox',
        name: '聊天沙盒',
        kind: 'adapter',
        builtin: true,
        enabled: true,
        locked: true,
        running: 'builtin',
      },
      {
        id: 'persona',
        name: '人格',
        builtin: true,
        enabled: true,
        locked: true,
        running: 'builtin',
        usage: '人格说明',
      },
      { id: 'logger', name: '日志', kind: 'service', builtin: true, enabled: true, running: 'builtin' },
      { id: 'server-satori', name: 'Satori 服务端', kind: 'service', builtin: true, enabled: false },
      {
        id: 'demo-ext',
        name: '示例插件',
        builtin: false,
        enabled: false,
        running: null,
        hasUser: true,
        usage: '示例使用说明',
        settings: [{ key: 'msg', type: 'text', label: '文案' }],
      },
    ],
    pages: [{ path: '/sandbox', name: '聊天沙盒', moduleId: 'adapter-sandbox', url: 'http://127.0.0.1:5271/' }],
  }
  const configPayload = {
    ok: true,
    bootId: 'boot-1',
    configRevision: 1,
    defaults: DEFAULTS,
    config: { ...structuredClone(DEFAULTS), setupDone: true, ext: { 'demo-ext': { msg: 'hi' } } },
  }
  const statePayload = {
    ok: true,
    config: configPayload.config,
    connections: boot.connections,
    personas: [{ id: 'dafeiyu', name: '大肥鱼', tags: [] }],
    persona: { current: 'dafeiyu', dataOwner: 'dafeiyu' },
    modules: boot.modules,
    stats: {},
    mood: { label: '开心' },
  }
  const store = new Map([['aurabot.tab', 'market']])
  const env = {
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    location: { search: '', href: 'http://localhost/' },
    history: { state: null, replaceState() {}, pushState() {} },
    sessionStorage: { getItem: () => null },
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: async (url) => {
      const payload = url.includes('/panel/bootstrap')
        ? boot
        : url.includes('/panel/state')
          ? statePayload
          : url.includes('/panel/config')
            ? configPayload
            : { ok: true, list: [], items: [], entries: [], personas: [], connections: boot.connections }
      return { ok: true, status: 200, json: async () => payload }
    },
    window: {
      location: new URL('http://localhost/'),
      history: { state: null, replaceState() {}, pushState() {} },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      __ModuleLoader__: {
        load(value) {
          env.loader = value
        },
      },
    },
    document: {
      getElementById: () => null,
      head: { appendChild() {} },
      visibilityState: 'visible',
      addEventListener() {},
      removeEventListener() {},
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
      body: { appendChild() {} },
    },
    AbortController: class {
      constructor() {
        this.signal = { aborted: false, addEventListener() {}, removeEventListener() {} }
      }
      abort() {
        this.signal.aborted = true
      }
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
  }
  new Script(injectExports(clientBundleText(), '{ panelTest: { AurabotPage } }'), {
    filename: 'dist/client.js',
  }).runInNewContext(env)
  const { AurabotPage } = env.loader.factory(() => React).panelTest
  const expand = (node, depth = 0) => {
    if (node == null || typeof node !== 'object' || depth > 24) return node
    if (Array.isArray(node)) return node.map((n) => expand(n, depth))
    if (node.type?.context) {
      const ctx = node.type.context
      const prev = ctx.value
      ctx.value = node.props.value
      try {
        return expand(node.children, depth + 1)
      } finally {
        ctx.value = prev
      }
    }
    if (typeof node.type === 'function') {
      const kids = [].concat(node.children ?? []).filter((c) => c !== undefined)
      const merged = Object.assign(
        {},
        node.props,
        kids.length || !node.props.children
          ? { children: kids.length ? kids : node.props.children }
          : {},
      )
      React.frame(false)
      if (node.type.prototype?.render) return expand(new node.type(merged).render(), depth + 1)
      return expand(node.type(merged), depth + 1)
    }
    return { type: node.type, props: node.props, children: expand(node.children, depth) }
  }
  const drawPage = () => {
    React.frame(true)
    return expand(AurabotPage())
  }

  drawPage()
  await flush()
  await flush()
  const marketTree = drawPage()
  assert.equal(find(marketTree, node => node.props?.['data-tab'] === 'page:/sandbox'), null)
  assert.ok(find(marketTree, node => node.props?.['data-tab'] === 'messages'), '实时消息独立显示')

  const viewHeading = find(marketTree, (node) => node.props?.className === 'ab-view-heading')
  assert.equal(viewHeading, null, '市场页不应渲染「模块市场」大标题')
  const content = text(marketTree)
  assert.match(content, /插件市场/)
  assert.match(content, /人格市场/)

  assert.equal(find(marketTree, node => node.props?.['data-tab'] === 'archive'), null)
  assert.equal(find(marketTree, node => node.props?.['data-tab'] === 'ext:adapter-sandbox'), null)
  assert.doesNotMatch(content, /聊天沙盒|打开独立沙盒/)
  find(marketTree, node => node.props?.['data-tab'] === 'messages').props.onClick()
  await flush()
  const messages = drawPage()
  assert.equal(find(messages, node => node.props?.['data-page'])?.props['data-page'], 'messages')
  assert.equal(find(messages, node => node.type === 'iframe'), null)
  assert.match(text(find(messages, node => node.props?.className === 'friend-list')), /消息列表.*1 个机器人/s)
  assert.ok(find(messages, node => node.props?.['data-tour-action'] === 'add-bot'))

  assert.equal(find(marketTree, node => node.props?.['data-tab'] === 'ext:group-roles'), null)
  assert.ok(find(marketTree, node => node.props?.['data-tab'] === 'logs'))
  find(marketTree, node => node.props?.['data-tab'] === 'character').props.onClick()
  await flush()
  const assignment = find(drawPage(), node => node.props?.role === 'tab' && text(node) === '频道设置')
  assert.equal(assignment, null)

  const demoTab = find(marketTree, (node) => node.props?.['data-tab'] === 'ext:demo-ext')
  assert.ok(demoTab, '应能切换到示例插件页')
  demoTab.props.onClick()
  await flush()
  const extTree = drawPage()
  const input = find(extTree, (node) => node.type === 'input' && node.props?.value === 'hi')
  assert.ok(input, '应渲染示例插件输入框')
  input.props.onChange({ currentTarget: { value: 'hello' }, target: { value: 'hello' } })
  const dirtyTree = drawPage()
  const mainNode = find(
    dirtyTree,
    (node) => node.type === 'main' && String(node.props?.className || '').includes('ab-content'),
  )
  const frame = find(dirtyTree, node => node.props?.className === 'ab-reveal-window')
  const anchor = find(frame, node => node.props?.className === 'ab-savebar-anchor')
  assert.ok(mainNode && anchor)
  assert.match(text(anchor), /有改动还没保存.*撤销.*保存设置/s)
  assert.doesNotMatch(text(mainNode), /有改动还没保存/)
  assert.equal(find(frame, node => node.type === 'main'), mainNode)
  const section = find(
    dirtyTree,
    (node) => node.type === 'section' && node.props?.['data-page'] === 'ext:demo-ext',
  )
  const sectionText = text(section)
  const disabledIdx = sectionText.indexOf('插件已停用。配置可以先保存，启用后生效。')
  const usageIdx = sectionText.indexOf('使用说明')
  assert.ok(disabledIdx >= 0, '停用插件页应展示停用提示')
  assert.ok(usageIdx > disabledIdx, '插件已停用提示应位于使用说明上方')
})

test('概览去除重复卡片、关闭机器人总开关弹二级确认、脚本优先定位 Harness Node 运行时', async () => {
  const { readFileSync } = await import('node:fs')
  const overviewPanel = readFileSync(
    new URL('../../client/tabs/overview/Panel.tsx', import.meta.url),
    'utf8',
  )
  const updateNotes = readFileSync(new URL('../../client/tabs/overview/UpdateNotes.tsx', import.meta.url), 'utf8')
  const shellPanel = readFileSync(new URL('../../client/shell/use-panel-edits.ts', import.meta.url), 'utf8')
  const pluginHome = readFileSync(
    new URL('../../src/core/module/kernel/plugin-home.ts', import.meta.url),
    'utf8',
  )
  const pkgJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

  assert.doesNotMatch(overviewPanel + '\n' + updateNotes, /<RecentLogs|<ManageTools|<DebugChat/)
  assert.match(overviewPanel, /<h3>版本更新<\/h3>[\s\S]*机器人账号与心情/)
  assert.doesNotMatch(overviewPanel + '\n' + updateNotes, /compact-accounts|ab-ov-bot-pager/)
  assert.match(shellPanel, /确认关闭机器人总开关吗？/, '关闭机器人总开关前应弹出二级确认框')
  assert.match(shellPanel, /取消定时任务并停止模型调用/)
  assert.match(pluginHome, /'@local'/, '内置插件目录软链迁移应兼容旧 @local 映射')
  assert.match(pkgJson.scripts.build, /with-dsh-node\.mjs/, 'build 脚本应走 Harness Node 包装器')
  assert.match(pkgJson.scripts.check, /with-dsh-node\.mjs/, 'check 脚本应走 Harness Node 包装器')
  assert.match(pkgJson.scripts.test, /with-dsh-node\.mjs/, 'test 脚本应走 Harness Node 包装器')
})
