import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { setImmediate as flush } from 'node:timers/promises'
import { find, findAll, loadPanel, text } from '../helpers/panel-render.js'
import { createBotProfiles } from '../../src/core/store/bot-profiles.ts'
import { createIdentityDirectory } from '../../src/core/store/identity.ts'
import { startDatabase } from '../../packages/modules/database/engine.ts'
import { registerConnectionRoutes } from '../../packages/app/panel/platform/connect.ts'
import { DEFAULTS } from '../../src/core/config/shape/defaults.ts'

export function registerProfilesTests() {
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
    const { render, env } = loadPanel(['Overview', 'CompanionStatus'])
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
      stats: {
        received: 12, sent: 8, totalReceived: 625, totalSent: 432,
        activity: { hours: [
          { at: 0, received: 0, sent: 0, dau: 0 },
          { at: 3600000, received: 12, sent: 8, dau: 3 },
        ] },
      },
      modules: [],
    }
    const draw = () =>
      render('Overview', { st, go() {}, runState: { cls: 'ok', text: '在线' }, toggleRuntime() {} })
        .tree
    const firstTree = draw()
    const graph = find(firstTree, node => node.props?.className === 'ab-activity-graph')
    assert.equal(graph.props['aria-valuemax'], 1)
    assert.match(graph.props['aria-valuetext'], /收到 12.*发出 8.*DAU 3/)
    const status = render('CompanionStatus', { st, go() {}, add() {} }).tree
    assert.ok(find(status, node => node.props?.['aria-label'] === '在线机器人 2'))
    assert.doesNotMatch(text(firstTree), /点击接入机器人/)
    assert.doesNotMatch(text(firstTree), /鱼一号|鱼二号|今天|下一个机器人/)
  })

  test('平台机器人页面展示机器人头像；侧边栏切页不自动收起且按钮位于左上角', async () => {
    const { render, setReply, env } = loadPanel(['Bots', 'NavBar'])
    env.AbortController = AbortController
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
      tabs, cur: tabs[1], go() {}, mods: [
        { id: 'ffmpeg', localDevelopment: true },
        { id: 'adapter-qq-official', community: true },
      ], mark: () => null, canvas: { tree, dirty: new Set() },
    }).tree
    const entries = find(nav, n => n.props?.className === 'canvas-entries')
    const links = findAll(entries, n => n.props?.['data-tab'])
    const badges = findAll(entries, n => n.props?.className?.includes('v2-community'))
    assert.deepEqual(badges.map(badge => text(badge)), ['开发', '社区'])
    assert.match(badges[0].props.className, /v2-local-dev/)
    assert.doesNotMatch(badges[1].props.className, /v2-local-dev/)
    const icon = n => find(n, el => el.props?.className === 'v2-symbol')
    assert.deepEqual(links.map(n => n.props['data-tab']), [
      'global', 'browser', 'folder:folder', 'voice', 'ext:ffmpeg', 'mood', 'ext:adapter-qq-official',
    ])
    assert.deepEqual(links.filter(icon).map(n => n.props['data-tab']), ['folder:folder'])
    assert.ok(icon(find(nav, n => n.props?.['data-tab'] === 'database')))
    const menu = findAll(nav, n => ['backup', 'market', 'modules'].includes(n.props?.['data-tab']))
    assert.deepEqual(menu.map(n => n.props['data-tab']), ['market', 'backup'])
    const grip = n => n.props?.className === 'v2-grip'
    assert.equal(findAll(nav, grip).length, 1)
    const selected = find(nav, n => n.props?.className === 'v2-item' && find(n, grip))
    assert.equal(find(selected, n => n.props?.['aria-current'] === 'page').props['data-tab'], 'global')
    assert.equal(find(find(nav, n => n.props?.className === 'v2-item canvas-root-link'), grip), null)
    assert.equal(find(nav, n => n.props?.className === 'v2-brand-btn').props['aria-label'], '打开运行概览')
  })

  test('品牌点击只看侧栏位置，回顶动画期间可直接再点，手动滚动会中断回顶', () => {
    const { render, env } = loadPanel(['NavBar'])
    env.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
    env.window.addEventListener = () => {}
    env.window.removeEventListener = () => {}
    const visits = [], returns = []
    env.document.getElementById = () => ({ scrollTop: 500, scrollTo() {} })
    const cur = { id: 'overview', label: '概览' }
    const props = { tabs: [cur], cur, go: (...args) => visits.push(args), mark: () => null }
    const scroll = { scrollTop: 0, querySelector: () => null, scrollTo: opts => returns.push(opts.top) }
    const draw = () => {
      const tree = render('NavBar', props).tree
      const byClass = name => find(tree, n => n.props?.className === name).props
      byClass('v2-nav').ref.current.querySelector = selector => selector === '.v2-nav-scroll' ? scroll : null
      return { icon: byClass('v2-brand-btn'), title: byClass('v2-brand-title'), list: byClass('v2-nav-scroll') }
    }
    const initial = draw()
    assert.equal(initial.title['data-hint'], '打开运行概览')
    initial.icon.onClick()
    assert.deepEqual(visits, [['overview', 'dashboard']])
    scroll.scrollTop = 240
    initial.list.onScroll({ currentTarget: scroll })
    const down = draw()
    assert.equal(down.icon['aria-label'], '返回顶部，再点一次打开运行概览')
    down.title.onClick()
    assert.deepEqual(returns, [0])
    assert.equal(visits.length, 1)
    down.icon.onClick()
    assert.equal(visits.length, 2)
    down.list.onWheel()
    down.icon.onClick()
    assert.deepEqual(returns, [0, 0])
    scroll.scrollTop = 0
    down.list.onScroll({ currentTarget: scroll })
    assert.equal(draw().icon['aria-label'], '打开运行概览')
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
}
