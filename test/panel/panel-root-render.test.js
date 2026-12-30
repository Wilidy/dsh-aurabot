import { registerOverviewTests } from './panel-root-render-overview.cases.js'
import { registerPluginTabTests } from './plugin-tabs.cases.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { normalize } from '../../src/core/config/index.ts'
import * as logger from '../../packages/modules/logger/index.ts'
import { clientBundleText, injectExports, PanelScript } from '../helpers/client-bundle.js'
import { find } from '../helpers/panel-render.js'

const CLIENT = () =>
  injectExports(clientBundleText(), '{ panelTest: { AurabotPage, PluginMarket, OneBotPreparation, edits: ({data, toast}) => usePanelEdits(data, toast), Overview, AdapterChatCard, AdapterOwnerNotice, TABS, nativePages, UsageSummary, UsageBreakdown, distribution, usageSources } }')

function makeReact() {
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
  return {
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
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
}

function loadPanel(tab = 'overview', archived = [], failures = []) {
  const source = CLIENT()
  const script = new PanelScript(source, { filename: 'dist/client.js' })
  const store = new Map([['aurabot.tab', tab]])
  store.set('aurabot.nav-archived', JSON.stringify(archived))
  const calls = []
  const intervals = []
  const timeouts = []
  const React = makeReact()
  const env = {
    URL,
    URLSearchParams,
    location: { search: '', href: 'http://localhost/' },
    sessionStorage: { getItem: () => null },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: async (url, opts = {}) => {
      calls.push({
        url,
        method: opts.method || 'GET',
        body: opts.body ? JSON.parse(opts.body) : null,
      })
      const path = url.replace('/aurabot/api', '')
      if (failures[0]?.path === path) {
        const { status } = failures.shift()
        return { ok: false, status, json: async () => null }
      }
      const payload = {
        '/modules/tree': {
          ok: true, revision: 4, rootId: 'root',
          groups: [
            { id: 'root', label: '全局设置', parentId: null, enabled: true, order: 0 },
            { id: 'work', label: '工作机器人', parentId: 'root', enabled: false, order: 0 },
            { id: 'sub', label: '海外功能', parentId: 'work', enabled: true, order: 0 },
            { id: 'services', label: '服务', parentId: 'root', enabled: true, order: 1, sharedRoot: true },
          ], instances: [{ id: 'speech', moduleId: 'voice', instance: '', groupId: 'services', order: 0 }],
        },
        '/panel/bootstrap': minimalBoot,
        '/panel/state': minimalSt,
        '/panel/config': { ok: true, config: minimalSt.config },
      }[path]
      return { ok: true, status: 200, json: async () => payload || { ok: true } }
    },
    window: {
      location: new URL('http://localhost/'),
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
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms })
      return intervals.length
    },
    clearInterval: () => {},
    setTimeout: (fn) => {
      timeouts.push(fn)
      return timeouts.length
    },
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
  }
  script.runInNewContext(env)
  assert.ok(env.loader, 'client.js 没有走 ModuleLoader.load')
  const { panelTest } = env.loader.factory(() => React)

  const expand = (node, depth = 0) => {
    if (node == null || typeof node !== 'object' || depth > 24) return node
    if (Array.isArray(node)) return node.map((n) => expand(n, depth))
    if (node.type?.context) {
      const context = node.type.context
      const previous = context.value
      context.value = node.props.value
      try {
        return expand(node.children, depth + 1)
      } finally {
        context.value = previous
      }
    }
    if (typeof node.type === 'function') {
      React.frame(false)
      const kids = [].concat(node.children ?? []).filter((c) => c !== undefined)
      const merged = Object.assign(
        {},
        node.props,
        kids.length || !node.props.children
          ? { children: kids.length ? kids : node.props.children }
          : {},
      )
      return expand(
        node.type.prototype?.render ? new node.type(merged).render() : node.type(merged),
        depth + 1,
      )
    }
    return { type: node.type, props: node.props, children: expand(node.children, depth) }
  }
  const render = (comp, props) => {
    React.frame(true)
    const raw = comp ? panelTest[comp](props || {}) : panelTest.AurabotPage()
    return { raw, tree: expand(raw) }
  }
  return { panelTest, render, calls, timeouts, env }
}

const text = (node) =>
  node == null || node === false || node === true
    ? ''
    : typeof node !== 'object'
      ? String(node)
      : Array.isArray(node)
        ? node.map(text).join('')
        : text(node.children)

const PERSONAS = [{ id: 'dafeiyu', name: '大肥鱼', tags: [] }]
const minimalSt = {
  ok: true,
  workspaceDir: '/home/test/aurabot/aurabot-chat',
  workspaceLayout: {
    root: '/home/test/aurabot',
    chat: '/home/test/aurabot/aurabot-chat',
    tools: '/home/test/aurabot/aurabot-tools',
  },
  config: normalize({
    enabled: true,
    debug: false,
    safeMode: false,
    setupDone: true,
    persona: { current: 'dafeiyu' },
    personas: PERSONAS,
    allow: { private: [], groups: [] },
    voice: { enabled: true, engine: 'windows' },
    stickers: { enabled: true },
    imageGen: { enabled: false },
    memory: {},
    onebot: {},
    security: {},
    modules: {},
    song: {},
    diary: {},
    speakUp: {},
    group: {},
  }),
  connections: [
    {
      platform: 'qq',
      instanceId: 'adapter-onebot',
      id: '',
      selfId: '',
      enabled: true,
      stage: 'disconnected',
      status: 'error',
      reason: '',
    },
  ],
  personas: PERSONAS,
  persona: { current: 'dafeiyu', dataOwner: 'dafeiyu' },
  modules: [
    { id: 'logger', name: logger.name, enabled: true, running: 'builtin', usage: logger.usage },
    { id: 'adapter-sandbox', name: '聊天沙盒', enabled: true, configured: true, running: 'builtin', kind: 'adapter' },
    ...['persona', 'chat', 'llm'].map((id) => ({
      id,
      name: id,
      builtin: true,
      running: 'builtin',
      enabled: true,
    })),
    {
      id: 'memory',
      name: '记忆',
      running: 'builtin',
      enabled: true,
      availability: 'ready',
      platforms: [],
    },
    {
      id: 'voice',
      name: '语音',
      running: 'builtin',
      enabled: true,
      availability: 'ready',
      platforms: [],
    },
    {
      id: 'bili',
      name: 'B站',
      running: 'builtin',
      enabled: true,
      availability: 'ready',
      platforms: ['qq'],
    },
    {
      id: 'douyin',
      name: '抖音',
      description: '仅用于市场列表',
      usage:
        '输入 `hello`\n\n1. **保存**\n2. [帮助](https://example.com)\n\n<script>hello()</script>',
      running: 'user',
      enabled: true,
      availability: 'ready',
      platforms: [],
    },
    {
      id: 'heybox',
      name: '小黑盒',
      description: '仅用于市场列表',
      running: null,
      enabled: false,
      availability: 'disabled',
      platforms: [],
    },
  ],
  stickers: { count: 0 },
  voice: { edgeInstalled: false },
  mood: { label: '开心' },
  bridge: { http: false },
  backup: {},
  browser: {},
  usage: {},
  approvals: { list: [] },
  tasks: [],
  chats: [],
  channels: [],
  stats: {},
}
const minimalBoot = {
  ok: true,
  bootId: '00000000-0000-4000-8000-000000000000',
  version: 'test',
  configRevision: 1,
  navigationRevision: 1,
  setupDone: true,
  modulesReady: true,
  controls: { enabled: true, debug: false, safeMode: false },
  connections: [
    {
      platform: 'qq',
      instanceId: 'adapter-onebot',
      id: '',
      selfId: '',
      enabled: true,
      stage: 'disconnected',
      status: 'error',
      reason: '',
    },
  ],
  modules: minimalSt.modules,
}

test('AurabotPage 首帧（!ready 骨架）：不抛异常、返回元素树、渲染加载占位', () => {
  const p = loadPanel()
  const { tree } = p.render()
  assert.ok(tree && typeof tree === 'object' && tree.type, '首帧要返回元素树')
  assert.match(text(tree), /正在读取面板/, '骨架帧要有加载占位文案')
  assert.match(text(tree), /大肥鱼正在游过来/)
  assert.ok(find(tree, n => n.props?.['aria-label'] === '正在加载面板配置'))
  assert.ok(!find(tree, n => n.props?.className === 'ab-spin'))
})

test('直达全局设置时状态先返回、配置后返回也能完成挂载，不访问保存请求', async () => {
  const p = loadPanel('global')
  const fetch = p.env.fetch
  let release
  const waiting = new Promise(resolve => { release = resolve })
  p.env.fetch = async (url, opts) => {
    if (url.endsWith('/panel/config')) await waiting
    return fetch(url, opts)
  }
  p.render()
  await flush()
  assert.ok(p.calls.some(call => call.url.endsWith('/panel/state')))
  release()
  await flush()
  assert.match(text(p.render().tree), /群聊默认模型/)
  assert.doesNotMatch(text(p.render().tree), /重置全部数据/)
  assert.ok(!p.calls.some(call => call.url.endsWith('/save')))
})

test('DSH 认证短暂失效后无需刷新即可自动进入面板', async () => {
  const panel = loadPanel('overview', [], [{ path: '/panel/bootstrap', status: 401 }])
  panel.render()
  await flush()
  panel.timeouts.at(-1)()
  await flush()
  assert.ok(find(panel.render().tree, n => n.props?.['aria-label'] === '首页聊天输入'))
})

test('DSH 持续拒绝时停止自动重试，显示状态码并可手动恢复', async () => {
  for (const [path, status] of [['/panel/bootstrap', 401], ['/panel/config', 403], ['/panel/state', 403]]) {
    const panel = loadPanel('overview', [], Array(3).fill({ path, status }))
    panel.render()
    await flush()
    for (let i = 0; i < 2; i++) {
      panel.timeouts.at(-1)()
      await flush()
    }
    const { tree } = panel.render()
    assert.ok(text(tree).includes(path + ' 返回 HTTP ' + status))
    assert.doesNotMatch(text(tree), /当前身份没有打开|正在读取面板/)
    find(tree, (n) => n.type === 'button' && text(n) === '重试').props.onClick()
    await flush()
    assert.ok(find(panel.render().tree, n => n.props?.['aria-label'] === '首页聊天输入'))
    assert.equal(panel.calls.filter(c => c.url.endsWith(path)).length, 4)
  }
})

async function readyPanel(tab, archived = []) {
  const panel = loadPanel(tab, archived)
  panel.render()
  await flush()
  for (const endpoint of ['/panel/bootstrap', '/panel/state', '/panel/config']) {
    assert.ok(
      panel.calls.some((row) => row.url === '/aurabot/api' + endpoint),
      '启动时应读取 ' + endpoint,
    )
  }
  return panel.render().tree
}

test('适配器连接成功后仅为未绑定的当前账号提供绑定入口', async () => {
  const { connections, config } = minimalSt
  const owners = config.owners
  const account = { ...connections[0], id: 'bot1', selfId: '1001', status: 'online', stage: 'online' }
  minimalSt.modules.push({ id: 'adapter-onebot', name: 'OneBot', kind: 'adapter', enabled: true, running: 'builtin' })
  try {
    minimalSt.connections = [account]
    config.owners = [
      { platform: 'qq', userId: '21', botId: 'bot2', role: 5 },
      { platform: 'qq', userId: '22', botId: 'bot1', role: 4 },
    ]
    const render = () => readyPanel('ext:adapter-onebot')
    const tree = await render()
    assert.match(text(tree), /连接成功.*当前机器人尚未绑定主人。.*绑定主人.*对话与回复/s)
    assert.doesNotMatch(text(tree), /正在核对机器人账号/)
    const panel = loadPanel()
    const notice = () => panel.render('AdapterOwnerNotice', { account, dirty: false }).tree
    const toggle = find(notice(), n => n.type === 'button' && text(n) === '绑定主人')
    await toggle.props.onClick({ currentTarget: {} })
    assert.match(text(notice()), /收起验证.*正在核对机器人账号/s)
    config.owners[1].role = 5
    assert.doesNotMatch(text(await render()), /尚未绑定主人/)
    config.owners = []
    account.status = 'offline'
    assert.doesNotMatch(text(await render()), /尚未绑定主人/)
    minimalSt.connections = [{ ...account, status: 'online', instanceId: 'adapter-sandbox' }]
    assert.doesNotMatch(text(await readyPanel('ext:adapter-sandbox')), /尚未绑定主人/)
  } finally {
    minimalSt.modules.pop()
    minimalSt.connections = connections
    config.owners = owners
  }
})

test('对话跟随适配器，独立聊天旧链接只显示无效配置和适配器入口', async () => {
  const chat = minimalSt.modules.find(m => m.id === 'chat')
  const previous = { ...chat }
  minimalSt.modules.push({ id: 'adapter-onebot', name: 'OneBot', kind: 'adapter', enabled: true, running: 'builtin' })
  try {
    chat.configured = false
    const tree = await readyPanel('ext:adapter-onebot')
    const content = text(tree)
    const group = find(tree, n => n.props?.id === 'ab-adapter-chat')
    assert.match(text(group), /对话与回复.*对话设置.*回复触发.*群聊接话.*消息处理/s)
    assert.doesNotMatch(text(group), /适配器范围过滤/)
    assert.match(content, /适配器范围过滤/)
    assert.doesNotMatch(content, /查看聊天配置|语音设置|语音合成服务|语音识别服务/)
    Object.assign(chat, { configured: true, enabled: false, running: null })
    assert.doesNotMatch(text(await readyPanel('ext:adapter-onebot')), /聊天插件未运行|查看聊天配置/)
    for (const route of ['group', 'ext:chat@old-copy']) {
      const old = await readyPanel(route)
      const main = find(old, n => n.props?.['data-page'] === route)
      assert.match(text(main), /未能在本地加载此插件.*无效配置.*对话与回复.*onebot/is)
      assert.doesNotMatch(text(main), /群聊通用设置|启用插件|启用当前实例/)
    }
  } finally {
    minimalSt.modules.pop()
    delete chat.configured
    Object.assign(chat, previous)
  }
})

test('对话与回复默认折叠，点击展开或收起，接入引导可以直接展开对话设置', () => {
  const props = { instance: 'adapter-onebot', draft: minimalSt.config, initialOpen: false }
  const panel = loadPanel()
  const render = () => panel.render('AdapterChatCard', props).tree
  const toggle = tree => find(tree, n => n.type === 'button' && text(n).includes('对话与回复'))
  const body = tree => find(tree, n => n.props?.role === 'region')
  const closed = render()
  assert.equal(toggle(closed).props['aria-expanded'], false)
  assert.equal(body(closed).props.inert, true)
  toggle(closed).props.onClick({ currentTarget: {} })
  const expanded = render()
  assert.equal(body(expanded).props.inert, false)
  assert.match(text(body(expanded)), /对话设置.*回复触发.*群聊接话.*消息处理/s)
  toggle(expanded).props.onClick({ currentTarget: {} })
  assert.equal(body(render()).props.inert, true)
  const guided = loadPanel().render('AdapterChatCard', { ...props, initialOpen: true }).tree
  assert.equal(toggle(guided).props['aria-expanded'], true)
  assert.match(text(body(guided)), /提供当前时间/)
})

registerOverviewTests({ loadPanel, text, minimalSt, readyPanel })
registerPluginTabTests({ loadPanel, text })

test('市场配置优先进入已有实例，缺少配置时只向根分组添加一次并等待导航刷新', async () => {
  const market = loadPanel('market')
  const moduleId = 'author/balance'
  const list = [{ id: moduleId, name: '查余额', localDevelopment: true, version: '1' }]
  market.env.fetch = async () => ({ ok: true, json: async () => ({ ok: true, list }) })
  const visits = []
  const writes = []
  const row = { id: 'copy', moduleId, groupId: 'nested', instance: 'copy' }
  const props = {
    st: { modules: [] },
    canvas: {
      tree: { rootId: 'root', instances: [row] },
      async apply(change) {
        writes.push(change)
        await flush()
        return { ok: true, created: 'base', instances: [{ moduleId, instance: '', id: 'base', groupId: 'root' }] }
      },
    },
    navTabs: [{ id: 'ext:author/balance@copy' }],
    go: id => visits.push(id),
    toast: message => assert.fail(message),
  }
  const render = () => market.render('PluginMarket', props)
  render()
  await flush()
  const settings = () => find(render().tree, n => n.type === 'button' && text(n) === '配置')
  await settings().props.onClick()
  assert.deepEqual(visits, ['ext:author/balance@copy'])
  assert.equal(writes.length, 0)
  props.canvas.tree.instances = []
  props.navTabs = []
  const click = settings().props.onClick
  await Promise.all([click(), click()])
  assert.equal(writes.length, 1)
  assert.deepEqual({ ...writes[0] }, { type: 'instance', moduleId, groupId: 'root', reuse: true })
  props.navTabs.push({ id: 'ext:author/balance' })
  render()
  assert.deepEqual(visits, ['ext:author/balance@copy', 'ext:author/balance'])
})

test('切换 OneBot 后保存即弹窗，保存失败或用户提前关闭都不会重新弹出', async () => {
  for (const scenario of ['ok', 'fail', 'close']) {
    const panel = loadPanel()
    const config = mode => ({ ext: { 'adapter-onebot': { selfId: '123', connectionMode: mode } } })
    const before = config('external')
    const draft = config('notrainmeow')
    const data = {
      st: { config: before, modules: [{ id: 'adapter-onebot', enabled: true }] }, draft,
      draftBaseRef: { current: before }, draftSnapRef: { current: before },
      dirtyRef: {}, configRevRef: {}, bootRef: {}, setSt() {}, setDraft() {},
    }
    const response = Promise.withResolvers()
    panel.env.fetch = async () => ({ json: () => response.promise })
    const edits = () => panel.render('edits', { data, toast() {} }).raw
    const pending = edits().save(draft)
    const saving = edits()
    assert.equal(saving.preparation.saved, false)
    assert.equal(saving.preparation.targets[0].instanceId, 'adapter-onebot')
    if (scenario === 'close') saving.closePreparation()
    response.resolve(scenario === 'fail' ? { ok: false, message: '保存失败' } : { ok: true, config: draft })
    assert.equal(await pending, scenario !== 'fail')
    assert.equal(edits().preparation?.saved ?? null, scenario === 'ok' ? true : null)
  }
})

test('内置 OneBot 提示窗只读取状态，连接成功后自动收起', async () => {
  const panel = loadPanel()
  const calls = []
  const alerts = []
  const props = {
    task: { targets: [{ instanceId: 'adapter-onebot@second', selfId: '123' }], saved: true },
    close: () => alerts.push('closed'), toast: message => alerts.push(message), setSt() {},
  }
  panel.env.fetch = async (url, opts) => {
    calls.push([url, opts?.method || 'GET'])
    return { ok: true, json: async () => url.endsWith('/pulse')
      ? { connections: [{ ...props.task.targets[0], status: 'online' }] }
      : { status: { phase: 'ready' } } }
  }
  const { tree } = panel.render('OneBotPreparation', props)
  assert.match(text(tree), /正在准备内置 OneBot/)
  assert.match(text(tree), /在后台继续/)
  await flush()
  assert.deepEqual(alerts, ['closed', '内置 OneBot 已连接'])
  assert.equal(calls.length, 2)
  assert.ok(calls.every(([, method]) => method === 'GET'))
})
