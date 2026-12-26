import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { Script } from 'node:vm'
import { setImmediate as flush } from 'node:timers/promises'
import { clientBundleText, injectExports } from '../helpers/client-bundle.js'
import { find, findAll, loadPanel, text } from '../helpers/panel-render.js'
import { createBotProfiles } from '../../src/core/store/bot-profiles.ts'
import { createIdentityDirectory } from '../../src/core/store/identity.ts'
import { startDatabase } from '../../packages/modules/database/engine.ts'
import { registerConnectionRoutes } from '../../packages/app/panel/platform/connect.ts'
import { DEFAULTS } from '../../src/core/config/shape/defaults.ts'

test('bot_profile 持久化表：仅在线且资料变化时写库，离线仍返回缓存名称与头像，仅删除机器人时移除', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-bot-profiles-'))
  t.after(() => cleanupDir(dir))
  const dbPath = join(dir, 'database.sqlite')
  const identityPath = join(dir, 'identity.sqlite')
  const directory = createIdentityDirectory(
    () => identityPath,
    () => ({}),
  )
  const engine1 = await startDatabase({ path: dbPath }, identityPath, directory)
  const profiles1 = createBotProfiles()
  const detach1 = await profiles1.attach(engine1.service)

  let upserts = 0
  const originalUpsert = engine1.service.upsert.bind(engine1.service)
  engine1.service.upsert = async (table, rows, ...rest) => {
    if (table === 'bot_profile') upserts++
    return originalUpsert(table, rows, ...rest)
  }

  await profiles1.sync([
    {
      instance: 'adapter-onebot',
      platform: 'qq',
      id: 'adapter-onebot',
      selfId: '10001',
      status: 'online',
      nickname: '小肥鱼',
      avatar: 'https://q.example/1.png',
    },
  ])
  assert.equal(upserts, 1)
  await profiles1.sync([
    {
      instance: 'adapter-onebot',
      platform: 'qq',
      id: 'adapter-onebot',
      selfId: '10001',
      status: 'online',
      nickname: '小肥鱼',
      avatar: 'https://q.example/1.png',
    },
  ])
  assert.equal(upserts, 1, '相同名称与头像不应重复写库')
  await profiles1.sync([
    {
      instance: 'adapter-onebot',
      platform: 'qq',
      id: 'adapter-onebot',
      selfId: '10001',
      status: 'offline',
    },
  ])
  assert.equal(upserts, 1, '离线不应覆盖或清除缓存')
  assert.equal(profiles1.get('adapter-onebot')?.name, '小肥鱼')

  detach1()
  await engine1.close()

  const directory2 = createIdentityDirectory(
    () => identityPath,
    () => ({}),
  )
  const engine2 = await startDatabase({ path: dbPath }, identityPath, directory2)
  const profiles2 = createBotProfiles()
  const detach2 = await profiles2.attach(engine2.service)
  t.after(async () => {
    detach2()
    await engine2.close()
  })

  let liveRows = []
  let cfg = structuredClone(DEFAULTS)
  cfg.modules['adapter-onebot'] = { enabled: false }
  cfg.ext['adapter-onebot'] = { endpoint: 'ws://127.0.0.1:3001' }
  const routes = new Map()
  const configuredConnections = registerConnectionRoutes({
    http: { route: (p, fn) => routes.set(p, fn), readBody: async (req) => req.body },
    mods: {
      failedAdapters: () => [],
      navigationRevision: () => 1,
      adapterCatalog: {
        list: () => [
          { id: 'adapter-onebot', platforms: ['qq'], fields: [{ key: 'endpoint', type: 'text' }] },
        ],
      },
      sync: async () => {},
    },
    adapterRegistry: { connections: () => liveRows.map((row) => ({ ...row })) },
    botProfiles: profiles2,
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = next
    },
    onReloadError() {},
  })

  const offline = configuredConnections()
  assert.equal(offline[0].status, 'offline')
  assert.equal(offline[0].nickname, '小肥鱼')
  assert.equal(offline[0].avatar, 'https://q.example/1.png')
  assert.equal(offline[0].selfId, '10001')

  liveRows = [
    {
      instance: 'adapter-onebot',
      platform: 'qq',
      id: 'adapter-onebot',
      selfId: '10001',
      status: 'online',
      nickname: '大肥鱼',
      avatar: 'https://q.example/2.png',
    },
  ]
  configuredConnections()
  await profiles2.flush()
  assert.equal(profiles2.get('adapter-onebot')?.name, '大肥鱼')
  const dbRows = await engine2.service.get('bot_profile', { instance: 'adapter-onebot' })
  assert.equal(dbRows[0].name, '大肥鱼')
  assert.equal(dbRows[0].avatar, 'https://q.example/2.png')

  await routes.get('/panel/connect/remove')({
    method: 'POST',
    body: { instance: 'adapter-onebot' },
  })
  await profiles2.flush()
  assert.equal(profiles2.get('adapter-onebot'), undefined)
  assert.deepEqual(await engine2.service.get('bot_profile', { instance: 'adapter-onebot' }), [])
})

test('首页汇总全部机器人，切换页面不展示单个账号和当前时间', () => {
  const { render, env } = loadPanel(['Overview'])
  env.AbortController = class {
    constructor() {
      this.signal = { aborted: false, addEventListener() {}, removeEventListener() {} }
    }
    abort() {
      this.signal.aborted = true
    }
  }
  env.window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })
  env.document.visibilityState = 'visible'
  const st = {
    version: '2.0.0',
    config: { enabled: true, debug: false, persona: { current: 'dafeiyu', bindings: [] } },
    personas: [{ id: 'dafeiyu', name: '大肥鱼' }],
    connections: [
      {
        instanceId: 'adapter-onebot',
        platform: 'qq',
        id: 'adapter-onebot',
        selfId: '10001',
        nickname: '鱼一号',
        status: 'online',
        stage: 'connected',
        enabled: true,
      },
      {
        instanceId: 'adapter-onebot@b',
        platform: 'qq',
        id: 'adapter-onebot@b',
        selfId: '10002',
        nickname: '鱼二号',
        status: 'online',
        stage: 'connected',
        enabled: true,
      },
    ],
    stats: { received: 12, sent: 8, totalReceived: 625, totalSent: 432 },
    modules: [],
  }
  const draw = () =>
    render('Overview', { st, go() {}, runState: { cls: 'ok', text: '在线' }, toggleRuntime() {} })
      .tree
  const firstTree = draw()
  const quote = find(firstTree, node => node.type === 'blockquote')
  assert.match(text(quote), /共收到.*625.*发出.*432/)
  assert.doesNotMatch(text(firstTree), /鱼一号|鱼二号|今天|下一个机器人/)
})

test('平台机器人页面展示机器人头像；侧边栏切页不自动收起且按钮位于左上角', async () => {
  const { render, setReply, env } = loadPanel(['Bots', 'NavBar'])
  env.window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })
  env.window.addEventListener = () => {}
  env.window.removeEventListener = () => {}
  env.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  setReply({
    ok: true,
    owners: [],
    adapters: [],
    connections: [
      {
        instance: 'adapter-onebot',
        platform: 'qq',
        id: 'adapter-onebot',
        selfId: '10001',
        nickname: '小肥鱼',
        avatar: 'https://q.example/a.png',
        status: 'offline',
        enabled: true,
      },
    ],
  })
  const drawBots = () =>
    render('Bots', {
      st: { connections: [], config: {} },
      toast() {},
      go() {},
      reloadAccounts: async () => {},
    }).tree
  drawBots()
  await flush()
  const botsTree = drawBots()
  const avatar = find(
    botsTree,
    (node) =>
      typeof node.props?.className === 'string' &&
      node.props.className.includes('ab-bot-list-avatar'),
  )
  assert.ok(avatar, '平台机器人列表应渲染机器人头像')
  const img = find(avatar, (node) => node.type === 'img')
  assert.equal(img?.props?.src, 'https://q.example/a.png')

  const { render: renderNav, env: navEnv } = loadPanel(['NavBar'])
  navEnv.window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })
  navEnv.window.addEventListener = () => {}
  navEnv.window.removeEventListener = () => {}
  navEnv.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  const tabs = [
    { id: 'overview', label: '概览' },
    { id: 'global', label: '全局设置' },
    { id: 'page:/sandbox', label: '沙盒', page: { path: '/sandbox', moduleId: 'adapter-sandbox' } },
    { id: 'database', label: '数据库' },
    { id: 'logs', label: '日志' },
    { id: 'appearance', label: '外观' },
    { id: 'about', label: '关于' },
  ]
  const drawNav = (cur) =>
    renderNav('NavBar', { tabs, cur, go() {}, mark: () => null, mods: [] }).tree
  const firstNav = drawNav(tabs[2])
  const navEl = find(firstNav, (node) => node.type === 'nav')
  assert.equal(navEl.props['data-collapsed'], undefined)
  assert.equal(
    find(firstNav, (node) => node.props?.className === 'v2-tuck'),
    null,
  )
  assert.equal(
    find(firstNav, (node) => node.props?.className === 'v2-pull'),
    null,
  )
  const toggleBtn = find(firstNav, (node) => node.props?.className === 'v2-sidebar-toggle')
  assert.equal(toggleBtn, null, '桌面导航不再显示收起按钮')
})

test('配置侧栏按保存的混排顺序渲染，新适配器在末尾且只有独立页面和分组有图标', () => {
  const { render, env } = loadPanel(['NavBar'])
  env.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  env.window.addEventListener = () => {}
  env.window.removeEventListener = () => {}
  env.ResizeObserver = class { observe() {} disconnect() {} }
  const tabs = [
    { id: 'database', label: '数据库' },
    { id: 'global', label: '全局设置' },
    { id: 'ext:adapter-qq-official', ext: 'adapter-qq-official', label: 'QQ 官方开放平台' },
    { id: 'mood', label: '心情' },
    { id: 'browser', label: '浏览器' },
    { id: 'ext:ffmpeg', ext: 'ffmpeg', label: 'FFmpeg' },
    { id: 'voice', label: '语音' },
    { id: 'market', label: '插件市场' },
    { id: 'modules', label: '依赖管理' },
    { id: 'backup', label: '备份' },
  ]
  const tree = {
    rootId: 'root', revision: 1,
    groups: [
      { id: 'root', parentId: null, label: '全局设置', enabled: true, order: 0 },
      { id: 'folder', parentId: 'root', label: '自定义分组', enabled: true, order: 1 },
    ],
    instances: [
      { id: 'last', groupId: 'root', moduleId: 'adapter-qq-official', order: 4 },
      { id: 'third', groupId: 'root', moduleId: 'mood', order: 3 },
      { id: 'second', groupId: 'root', moduleId: 'ffmpeg', order: 2 },
      { id: 'first', groupId: 'root', moduleId: 'browser', order: 0 },
      { id: 'nested', groupId: 'folder', moduleId: 'voice', order: 0 },
    ],
  }
  const nav = render('NavBar', {
    tabs, cur: tabs[1], go() {}, mods: [], mark: () => null, canvas: { tree, dirty: new Set() },
  }).tree
  const entries = find(nav, n => n.props?.className === 'canvas-entries')
  const links = findAll(entries, n => n.props?.['data-tab'])
  const icon = n => find(n, el => el.props?.className === 'v2-symbol')
  assert.deepEqual(links.map(n => n.props['data-tab']), [
    'global', 'browser', 'folder:folder', 'voice', 'ext:ffmpeg', 'mood', 'ext:adapter-qq-official',
  ])
  assert.deepEqual(links.filter(icon).map(n => n.props['data-tab']), ['folder:folder'])
  assert.ok(icon(find(nav, n => n.props?.['data-tab'] === 'database')))
  const menu = findAll(nav, n => ['backup', 'market', 'modules'].includes(n.props?.['data-tab']))
  assert.deepEqual(menu.map(n => n.props['data-tab']), ['backup', 'market', 'modules'])
})

test('侧栏等待分组展开，只在当前入口超出视口时滚动导航列表', () => {
  const { panelTest: { revealNavEntry } } = loadPanel(['revealNavEntry'])
  const scroll = {
    clientHeight: 300,
    scrollTop: 100,
    getBoundingClientRect: () => ({ top: 80, bottom: 380 }),
  }
  let top = 620
  let groupBottom = 200
  const body = { getBoundingClientRect: () => ({ bottom: groupBottom }) }
  const entry = {
    offsetHeight: 36,
    closest: (selector) => selector === '.v2-group-body' ? body : null,
    getBoundingClientRect: () => ({ top, bottom: top + 36 }),
  }
  assert.equal(revealNavEntry(scroll, entry, false), false)
  assert.equal(scroll.scrollTop, 100)
  groupBottom = 660
  assert.equal(revealNavEntry(scroll, entry, false), true)
  assert.ok(scroll.scrollTop >= 100 + 656 - 380)
  const after = scroll.scrollTop
  top = 170
  revealNavEntry(scroll, entry, false)
  assert.equal(scroll.scrollTop, after)
  top = 20
  revealNavEntry(scroll, entry, false)
  assert.ok(scroll.scrollTop <= after - 60)
})

test('首页对话隐藏内部适配器、市场页去掉模块市场大标题、保存提示置顶且停用提示在使用说明上方', async () => {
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
  const mainText = text(mainNode || dirtyTree)
  const section = find(
    dirtyTree,
    (node) => node.type === 'section' && node.props?.['data-page'] === 'ext:demo-ext',
  )
  const sectionText = text(section)
  const saveIdx = mainText.indexOf('有改动还没保存')
  const headingIdx = mainText.indexOf('示例插件')
  const disabledIdx = sectionText.indexOf('插件已停用。配置可以先保存，启用后生效。')
  const usageIdx = sectionText.indexOf('使用说明')
  assert.ok(
    saveIdx >= 0 && headingIdx > saveIdx,
    '未保存提示条应位于页面顶部页头位置，不遮挡下方提示',
  )
  assert.ok(disabledIdx >= 0, '停用插件页应展示停用提示')
  assert.ok(usageIdx > disabledIdx, '插件已停用提示应位于使用说明上方')
})

test('概览去除重复卡片、关闭机器人总开关弹二级确认、脚本优先定位 Harness Node 运行时', async () => {
  const { readFileSync } = await import('node:fs')
  const overviewPanel = readFileSync(
    new URL('../../client/tabs/overview/Panel.tsx', import.meta.url),
    'utf8',
  )
  const shellPanel = readFileSync(new URL('../../client/shell/Panel.tsx', import.meta.url), 'utf8')
  const apiTs = readFileSync(
    new URL('../../src/core/module/kernel/api.ts', import.meta.url),
    'utf8',
  )
  const pkgJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

  assert.doesNotMatch(overviewPanel, /<RecentLogs|<ManageTools|<DebugChat/)
  assert.match(overviewPanel, /<h3>版本更新<\/h3>[\s\S]*机器人账号与心情/)
  assert.doesNotMatch(overviewPanel, /compact-accounts|ab-ov-bot-pager/)
  assert.match(shellPanel, /确认关闭机器人总开关吗？/, '关闭机器人总开关前应弹出二级确认框')
  assert.match(shellPanel, /取消定时任务并停止模型调用/)
  assert.match(apiTs, /'@local'/, '内置插件目录软链迁移应兼容旧 @local 映射')
  assert.match(pkgJson.scripts.build, /with-dsh-node\.mjs/, 'build 脚本应走 Harness Node 包装器')
  assert.match(pkgJson.scripts.check, /with-dsh-node\.mjs/, 'check 脚本应走 Harness Node 包装器')
  assert.match(pkgJson.scripts.test, /with-dsh-node\.mjs/, 'test 脚本应走 Harness Node 包装器')
})
