import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { find, findAll } from '../helpers/panel-render.js'
import { schemaDefaults, schemaToSettings } from '../../src/core/config/shape/schema.ts'
import * as outbound from '../../packages/modules/outbound-filter/index.ts'

export function registerOverviewTests({ loadPanel, text, minimalSt, readyPanel }) {
  test('首次打开只加载目录选择，确认后重新读取面板并进入 V1 检测', async () => {
    const panel = loadPanel()
    let selected = false
    const request = panel.env.fetch
    panel.env.fetch = async (url, opts) => {
      if (!selected && url.endsWith('/panel/bootstrap')) return {
        ok: true, status: 200, json: async () => ({ ok: true,
          storageSetup: { directory: '/srv/bot', folder: 'dive', sep: '/' } }),
      }
      if (url.endsWith('/panel/storage/select')) {
        assert.equal(JSON.parse(opts.body).directory, '/srv/bot')
        selected = true
      }
      return request(url, opts)
    }
    panel.render()
    await flush()
    const first = panel.render().tree
    assert.match(text(first), /设定你的数据文件夹以后，所有的插件数据都会存在这里/)
    assert.ok(text(first).includes('/srv/bot/dive'))
    assert.ok(!panel.calls.some(c => /panel\/(state|config|v1)/.test(c.url)))
    await find(first, n => n.type === 'button' && text(n) === '确认并继续').props.onClick()
    await flush()
    panel.render()
    assert.ok(find(panel.render().raw, n => n.props?.onStarted && n.props?.visible))
  })

  test('进入引导先检测旧数据，任务提交后可立即选择外观，再次打开导览会重新检测', async () => {
    const panel = loadPanel('about')
    panel.render()
    await flush()
    panel.render()
    const first = panel.render()
    const dialog = find(first.raw, n => n.props?.onStarted && n.props?.visible)
    assert.ok(dialog)
    assert.doesNotMatch(text(first.tree), /选择控制台外观/)
    dialog.props.onStarted('test-import')
    dialog.props.next()
    const next = panel.render()
    assert.match(text(next.tree), /选择控制台外观/)
    const progress = find(next.raw, n => n.props?.id === 'test-import')
    assert.ok(progress)
    progress.props.done()
    find(next.raw, n => n.props?.changeAppearance && n.props?.close).props.close()
    await flush()
    find(panel.render().tree, n => n.type === 'button' && text(n) === '重新查看导览').props.onClick()
    assert.ok(find(panel.render().raw, n => n.props?.onStarted && n.props?.visible))
  })

  test('概览只重连选中的离线或出错实例，重复点击不重复请求，刷新状态保留配置草稿', async () => {
    const panel = loadPanel()
    const notifications = []
    let refreshed = 0
    const account = { platform: 'qq', status: 'offline', configured: true }
    const st = {
      ...minimalSt, modules: [],
      connections: [
        { ...account, instanceId: 'adapter-onebot', status: 'online' },
        { ...account, instanceId: 'adapter-onebot@a', id: 'bot-a', status: 'error' },
        { ...account, instanceId: 'adapter-onebot@b', id: 'bot-b' },
        { ...account, instanceId: 'adapter-onebot@c', enabled: false },
        { ...account, instanceId: 'adapter-onebot@d', status: 'connecting' },
        { ...account, instanceId: 'adapter-onebot@e', configured: false },
      ],
    }
    const render = () => panel.render('Overview', {
      st, overviewMode: 'dashboard', dirty: true,
      toast: (...args) => notifications.push(args),
      reload: async () => { refreshed++ },
      reloadAccounts: () => assert.fail('不应覆盖未保存的配置'),
    }).tree
    const buttons = tree => findAll(tree, n => n.type === 'button' && text(n) === '重新连接')
    const initial = render()
    assert.equal(buttons(initial).length, 2)
    assert.match(text(initial), /机器人当前离线重新连接/)
    st.connections[1].reason = '未找到 QQ 进程，请先启动 QQ'
    st.connections[3].reason = '未找到 QQ 进程，请先启动 QQ'
    assert.equal(text(render()).split('未找到 QQ 进程，请先启动 QQ').length, 2)
    const click = buttons(initial)[0].props.onClick
    await Promise.all([click({ currentTarget: {} }), click({ currentTarget: {} })])
    assert.deepEqual(panel.calls.filter(c => c.method === 'POST'), [
      { url: '/aurabot/api/bots/reconnect', method: 'POST', body: { instance: 'adapter-onebot@a' } },
    ])
    assert.equal(refreshed, 1)
    assert.equal(notifications[0][1], 'ok')
    st.connections[1].status = 'online'
    assert.doesNotMatch(text(render()), /未找到 QQ 进程/)
    st.modules.push({ id: 'purpose', running: 'builtin' })
    assert.equal(buttons(render()).length, 1)
  })

  test('运行概览可为指定的在线账号单独绑定主人，不依赖主动私聊插件', async () => {
    const account = { platform: 'qq', instanceId: 'adapter-onebot', id: 'one', selfId: '123', status: 'online' }
    const st = {
      ...minimalSt,
      config: { ...minimalSt.config, owners: [{ platform: 'qq', botId: 'one', userId: '456', role: 5 }] },
      connections: [
        account,
        { ...account, id: 'two', instanceId: 'adapter-onebot:2', selfId: '789' },
        { ...account, id: 'three', status: 'offline' },
        { ...account, id: 'four', selfId: '' },
      ],
      modules: [],
    }
    const panel = loadPanel()
    const render = (dirty = false) => panel.render('Overview', { st, overviewMode: 'dashboard', dirty })
    const buttons = tree => findAll(tree, n => n.type === 'button' && text(n) === '待绑定主人')
    const initial = render().tree
    assert.equal(buttons(initial).length, 1)
    assert.doesNotMatch(text(initial), /正在核对机器人账号|绑定主人后可主动私聊/)
    st.modules.push({ id: 'purpose', running: 'builtin' })
    const rows = findAll(render().tree, n => n.props?.className === 'ab-ov-bot-row')
    assert.match(text(rows[0]), /主动私聊/)
    assert.match(text(rows[1]), /重新开始会话.*待绑定主人/s)
    assert.doesNotMatch(text(rows[1]), /主动私聊/)
    await buttons(rows[1])[0].props.onClick({ currentTarget: {} })
    assert.match(text(render(true).tree), /请先保存或放弃/)
    const { tree, raw } = render()
    assert.match(text(tree), /绑定主人.*正在核对机器人账号/s)
    assert.equal(find(raw, n => n.props?.account)?.props.account, st.connections[1])
    find(tree, n => n.props?.['aria-label'] === '关闭').props.onClick()
    st.config.owners.push({ platform: 'qq', botId: 'two', userId: '456', role: 5 })
    assert.equal(buttons(render().tree).length, 0)
  })

  test('安全防护在 SSRF 下方直接显示审查表单，旧入口仍可访问，停用后保留编辑', async () => {
    const filter = {
      id: 'outbound-filter', name: outbound.name, usage: outbound.usage, builtin: true,
      settings: schemaToSettings(outbound.config), defaults: schemaDefaults(outbound.config),
      enabled: true, running: 'builtin',
    }
    minimalSt.modules.push(filter)
    try {
      for (const tab of ['security', 'ext:outbound-filter']) {
        const tree = await readyPanel(tab)
        const page = find(tree, n => n.type === 'section' && n.props?.['aria-label'] === '安全防护')
        assert.ok(page)
        assert.match(text(page), /SSRF 防护.*输出关键词审查.*正则表达式.*AI 编写规则.*测试出站内容/s)
        assert.equal(findAll(page, n => n.props?.className === 'ab-page-tabs').length, 0)
        assert.equal(findAll(tree, n => n.props?.['data-tab'] === 'ext:outbound-filter').length, 0)
        assert.equal(findAll(page, n => n.props?.['aria-label'] === '描述匹配条件').length, 1)
        assert.ok(find(page, n => n.props?.['aria-label'] === (filter.enabled ? '停用插件' : '启用插件')))
        filter.enabled = false
        filter.running = null
      }
    } finally {
      minimalSt.modules.pop()
    }
  })

  test('首页默认直接聊天，切换运行概览后显示总开关和账号', async () => {
    const panel = loadPanel('overview')
    panel.render()
    await flush()
    const { tree } = panel.render()
    assert.equal(find(tree, n => n.props?.['aria-label'] === '首页聊天输入').props.disabled, false)
    assert.doesNotMatch(text(tree), /正在读取面板|机器人总开关|调试对话|机器人账号/)
    const mode = find(tree, n => n.props?.['aria-label'] === '切换到运行概览仪表盘')
    assert.equal(mode.props['data-hint'], mode.props['aria-label'])
    const status = find(tree, n => n.props?.className === 'ab-home-status')
    for (const button of findAll(status, n => n.type === 'button')) {
      assert.match(button.props['data-hint'], /查看消息|打开.+配置/)
      assert.equal(button.props.title, undefined)
    }
    mode.props.onClick()
    const dashboard = panel.render().tree
    assert.match(text(dashboard), /机器人账号/)
    assert.match(text(dashboard), /机器人总开关/)
    const toggle = find(dashboard, n => n.props?.['aria-label'] === '机器人总开关')
    assert.match(toggle.props['data-hint'], /^(启用|停用)机器人$/)
    assert.ok(find(dashboard, n => n.props?.['data-hint'] === '切换到聚焦陪伴视图'))
    for (const page of [tree, dashboard]) {
      for (const button of findAll(page, n => n.type === 'button')) {
        assert.equal(find(button, n => !!n.props?.title), null)
      }
    }
  })

  test('首页对话在旧配置停用或缺失时提供原地恢复，无需进入插件配置', async () => {
    const sandbox = minimalSt.modules.find(m => m.id === 'adapter-sandbox')
    const original = { ...sandbox }
    try {
      Object.assign(sandbox, { running: null, enabled: false })
      const stopped = await readyPanel('overview')
      assert.equal(find(stopped, n => n.props?.['aria-label'] === '首页聊天输入').props.disabled, true)
      assert.match(text(stopped), /首页对话已停用。启用对话/)
      assert.doesNotMatch(text(stopped), /重新连接聊天沙盒/)
      sandbox.configured = false
      const missing = await readyPanel('overview')
      assert.match(text(missing), /启用对话/)
      assert.doesNotMatch(text(missing), /聊天沙盒|查看配置|自动连接/)
      assert.equal(find(missing, n => n.props?.['data-tab'] === 'ext:adapter-sandbox'), null)
    } finally {
      Object.assign(sandbox, original)
    }
  })

  test('旧收纳偏好不再隐藏服务分组中的插件入口', async () => {
    for (const archived of [[], ['voice'], []]) {
      const panel = loadPanel('folder:services', archived)
      panel.render()
      await flush()
      panel.render()
      await flush()
      const { tree } = panel.render()
      const group = find(tree, n => n.props?.['data-folder'] === 'services')
      assert.ok(find(group, n => n.props?.['data-tab'] === 'folder:services'))
      assert.ok(find(tree, n => n.props?.['aria-label'] === '停用分组'))
      assert.ok(find(group, n => n.props?.['data-tab'] === 'voice'))
    }
  })

  test('指令详情和旧指令链接共用控制台的管理功能入口，保留独立编辑页和两个管理标签', async () => {
    const name = '将此群添加至白名单'
    const panel = loadPanel('cmd:' + name)
    const entries = (tree) => findAll(tree, (n) => n.props?.['data-tab'])
    const ids = (tree) => entries(tree).map((n) => n.props['data-tab'])
    const current = (tree) =>
      entries(tree)
        .filter((n) => n.props['aria-current'] === 'page')
        .map((n) => n.props['data-tab'])
    assert.deepEqual(current(panel.render().tree), ['manage'])
    await flush()
    const detail = panel.render().tree
    const list = await readyPanel('commands')
    assert.ok(!ids(list).includes('commands'))
    assert.equal(ids(list).filter((id) => id === 'manage').length, 1)
    assert.deepEqual(current(list), ['manage'])
    assert.ok(find(list, (n) => n.props?.['data-page'] === 'manage'))
    assert.deepEqual(findAll(list, (n) => n.props?.role === 'tab').map(text), ['聊天命令', 'AI 工具', 'XML 渲染器'])
    assert.deepEqual(ids(detail), ids(list))
    assert.deepEqual(current(detail), ['manage'])
    const page = find(detail, (n) => n.props?.['data-page'] === 'cmd:' + name)
    assert.equal(page?.props['aria-label'], '指令管理 · ' + name)
    assert.match(text(page), /正在加载指令配置/)
    find(detail, (n) => n.props?.['data-tab'] === 'manage').props.onClick()
    await flush()
    assert.ok(find(panel.render().tree, (n) => n.props?.['data-page'] === 'manage'))
  })

  test('旧依赖管理地址进入工作台的插件市场，侧栏在顶部时单击品牌打开运行概览', async () => {
    const panel = loadPanel('modules')
    panel.render()
    await flush()
    const tree = panel.render().tree
    assert.ok(find(tree, n => n.props?.id === 'market-panel-dependencies'))
    assert.equal(find(tree, n => n.props?.['data-tab'] === 'market')?.props['aria-current'], 'page')
    assert.equal(find(tree, n => n.props?.['data-tab'] === 'modules'), null)
    const workbench = find(tree, n => n.props?.['data-region'] === 'workbench')
    const entries = findAll(workbench, n => n.props?.['data-tab']).map(n => n.props['data-tab'])
    assert.deepEqual(entries.slice(0, 4), ['overview', 'messages', 'market', 'logs'])
    find(tree, n => n.props?.className === 'v2-brand-title').props.onClick()
    await flush()
    const detail = panel.render().tree
    assert.ok(find(detail, n => n.props?.className === 'canvas-dashboard'))
    find(detail, n => n.props?.className === 'v2-brand-title').props.onClick()
    await flush()
    const simple = panel.render().tree
    assert.ok(find(simple, n => n.props?.['data-page'] === 'overview'))
    assert.equal(find(simple, n => n.props?.className === 'canvas-dashboard'), null)
  })

  test('概览优先显示适配器实际绑定的人格，点击名称进入独立绑定页', () => {
    const panel = loadPanel()
    const id = 'adapter-onebot@second'
    const bot = { platform: 'qq', id: 'b', instanceId: id, selfId: '10', enabled: true, status: 'online' }
    const st = {
      ...minimalSt, connections: [bot], personas: [{ id: 'new', name: '新卡' }],
      config: { ...minimalSt.config, adapterChat: { [id]: { personaId: 'new' } } },
      moodBots: [{ ...bot, botId: 'b', personaId: 'default', personaName: '旧卡' }],
    }
    const paths = []
    const tree = panel.render('Overview', { st, overviewMode: 'dashboard', go: path => paths.push(path) }).tree
    const link = find(tree, n => n.props?.className === 'ab-ov-persona-link')
    assert.match(text(link), /新卡/)
    link.props.onClick()
    assert.deepEqual(paths, ['character:bindings'])
  })

  test('人格卡和适配器绑定分别成页，列出停用的多开实例，不把沙盒或未配置项列进来', async () => {
    const ext = minimalSt.config.ext
    const previous = ext['adapter-onebot']
    ext['adapter-onebot'] = { selfId: 'one', instances: [{ id: 'other', enabled: false, config: { selfId: 'two' } }] }
    minimalSt.modules.push(
      { id: 'adapter-onebot', name: 'OneBot', kind: 'adapter', enabled: true, configured: true, running: 'builtin' },
      { id: 'adapter-no-config', name: '空适配器', kind: 'adapter', configured: false },
    )
    try {
      const panel = loadPanel('character')
      panel.render()
      await flush()
      const strip = panel.render().tree
      const binding = find(strip, n => n.props?.role === 'tab' && text(n) === '适配器绑定')
      assert.ok(binding)
      assert.ok(find(strip, n => n.props?.className?.includes('ab-persona-files')))
      await binding.props.onClick()
      await flush()
      const tree = panel.render().tree
      assert.equal(find(tree, n => n.props?.['data-tab'] === 'character').props['aria-current'], 'page')
      const view = find(tree, n => n.props?.id === 'ab-personas-view')
      assert.match(text(view), /OneBot|adapter-onebot/)
      assert.match(text(view), /two/)
      assert.doesNotMatch(text(view), /空适配器|沙盒|导入人格文件|新建人格/)
      assert.equal(findAll(view, n => n.props?.['aria-label']?.endsWith?.(' 使用人格')).length, 2)
    } finally {
      if (previous) ext['adapter-onebot'] = previous
      else delete ext['adapter-onebot']
      minimalSt.modules.splice(-2)
    }
  })

  test('人格卡包中间的市场按钮直达人格市场，常规入口仍打开插件市场', async () => {
    const panel = loadPanel('character')
    panel.render()
    await flush()
    const files = find(panel.render().tree, n => n.props?.className?.includes('ab-persona-files'))
    const buttons = findAll(files, n => n.type === 'button')
    assert.deepEqual(buttons.map(text), ['导入人格文件', '打开人格市场', '打开人格文件夹'])
    await buttons[1].props.onClick()
    await flush()
    const market = panel.render().tree
    assert.ok(find(market, n => n.props?.['data-page'] === 'market'))
    assert.ok(find(market, n => n.props?.id === 'market-panel-personas'))
    assert.equal(find(market, n => n.props?.id === 'market-tab-personas')?.props['aria-selected'], true)
    assert.ok(find(await readyPanel('market'), n => n.props?.id === 'market-panel-modules'))
  })

  test('编辑人格单独记录历史，前进恢复原卡，页内返回不插入重复的卡包', async () => {
    const panel = loadPanel('overview')
    const { env } = panel
    const stack = []
    let cursor = 0
    let pop
    env.window.addEventListener = (name, listener) => {
      if (name === 'popstate') pop = listener
    }
    const history = env.history = env.window.history = {
      replaceState(state, _, url) {
        stack[cursor] = { state, href: url.href }
        this.state = state
        env.location.href = url.href
      },
      pushState(state, title, url) {
        stack.splice(++cursor)
        this.replaceState(state, title, url)
      },
      go(delta) {
        cursor += delta
        const entry = stack[cursor]
        this.state = entry.state
        env.location.href = entry.href
        pop({ state: entry.state })
      },
      back() { this.go(-1) },
    }
    const render = () => panel.render().tree
    const click = async node => {
      await node.props.onClick()
      await flush()
    }
    render()
    await flush()
    await click(find(render(), node => node.props?.['data-tab'] === 'character'))
    const button = label => find(render(), node => node.type === 'button' && text(node) === label)
    await click(button('编辑人格'))
    const editor = 'character:edit:dafeiyu'
    assert.deepEqual(stack.map(entry => new URL(entry.href).searchParams.get('aurabotTab')),
      ['overview', 'character', editor])
    assert.ok(find(render(), node => node.props?.['data-page'] === editor))
    assert.equal(find(render(), node => node.props?.['data-tab'] === 'character').props['aria-current'], 'page')
    history.back()
    await flush()
    assert.ok(button('编辑人格'))
    history.go(1)
    await flush()
    assert.ok(find(render(), node => node.props?.['data-page'] === editor))
    await click(button('返回人格卡包'))
    assert.equal(cursor, 1)
    assert.ok(button('编辑人格'))
    history.back()
    await flush()
    assert.ok(find(render(), node => node.props?.['data-page'] === 'overview'))
  })

  test('从管理功能或概览进入工具调试均选中管理功能，不在侧栏新增工具项', async () => {
    for (const origin of ['manage', 'overview']) {
      const route = 'tool-debug:' + origin + ':weather@copy:aura-tool-forecast'
      const tree = await readyPanel(route)
      const active = find(tree, (n) => n.props?.['data-tab'] && n.props['aria-current'] === 'page')
      assert.equal(active?.props['data-tab'], 'manage')
      assert.ok(!find(tree, (n) => n.props?.['data-tab'] === route))
      const page = find(tree, (n) => n.props?.['data-page'] === route)
      assert.equal(page?.props['aria-label'], '工具调试 · aura-tool-forecast')
    }
  })

  test('备份底部展示维护功能，全局设置和关于页移除维护入口，关于页不提供回退入口', async () => {
    const global = await readyPanel('global')
    assert.doesNotMatch(text(global), /管理分组/)
    assert.ok(find(global, n => n.props?.['aria-label'] === '添加配置' && n.type === 'button'))
    assert.doesNotMatch(text(global), /重置全部数据|回退到 V1 版本|导入 V1 数据|V2 框架版本/)
    const backup = await readyPanel('backup')
    assert.match(text(backup), /历史回滚[\s\S]*V2 框架版本[\s\S]*导入 V1 数据/)
    assert.doesNotMatch(text(backup), /V2 测试版数据|从 Canvas 导入|导入 Canvas/)
    const actions = find(backup, (node) => node.props?.className === 'ab-maintenance')
    assert.ok(actions)
    assert.match(text(actions), /重置全部数据[\s\S]*回退到 V1 版本/)
    assert.match(text(actions), /V2 新增的记忆和设置不会同步到 V1/)
    const about = await readyPanel('about')
    assert.doesNotMatch(text(about), /回退到 V1 版本/)
    const version = find(about, node => node.props?.className === 'environment-value')
    assert.ok(find(version, node => node.type === 'button' && text(node) === '检查更新'))
    assert.ok(find(version, node => node.props?.['aria-label']?.startsWith('复制框架版本')))
  })

  test('分组详情有独立路由、启停与添加，折叠仅由箭头控制，暂停后保留子项开关', async () => {
    const panel = loadPanel('folder:sub')
    panel.render()
    await flush()
    panel.render()
    await flush()
    const { tree } = panel.render()
    const page = find(tree, n => n.props?.['data-page'] === 'folder:sub')
    assert.ok(page)
    assert.match(text(page), /海外功能.*上级分组已停用.*本组注册信息/s)
    assert.doesNotMatch(text(page), /过滤器设置|分组名称|移动到/)
    const link = find(tree, n => n.props?.['data-tab'] === 'folder:sub')
    assert.equal(link.props['aria-current'], 'page')
    assert.equal(link.props['aria-expanded'], undefined)
    assert.equal(link.props['data-hint'], undefined)
    for (const dot of findAll(tree, n => n.props?.className === 'ab-dot v2-status')) {
      assert.equal(dot.props['data-hint'], dot.props['aria-label'])
      assert.equal(dot.props.title, undefined)
    }
    assert.equal(typeof link.props.onContextMenu, 'function')
    assert.ok(find(tree, n => n.props?.['aria-label'] === '折叠 海外功能'))
    for (const label of ['停用分组', '重命名分组', '复制分组', '删除分组', '添加配置', '重载分组']) {
      const button = find(page, n => n.props?.['aria-label'] === label)
      assert.ok(button && find(button, n => n.type === 'svg'), label)
      assert.equal(button.props.title, undefined)
      assert.ok(button.props['data-hint'].startsWith(label))
      if (label === '重载分组') {
        assert.equal(button.props.disabled, true)
        assert.equal(button.props['aria-description'], '分组运行时可重载')
      }
    }
    assert.ok(!find(tree, n => n.props?.className === 'v2-canvas-action'))
  })

  test('根目录和失效的分组链接都不会显示可修改根目录的工具栏', async () => {
    for (const id of ['root', 'missing']) {
      const panel = loadPanel('folder:' + id)
      panel.render()
      await flush()
      panel.render()
      await flush()
      const page = panel.render().tree
      assert.ok(text(page).includes('返回全局设置'))
      assert.ok(!find(page, n => n.props?.['aria-label'] === '停用分组'))
    }
  })

  test('关键页面在外壳内渲染各自的正文', async () => {
    for (const [tab, expected] of Object.entries({
      appearance: '主题配色',
      logs: '实时更新',
      global: '群聊默认模型',
      backup: '重置全部数据',
      about: '鸣谢与许可',
      overview: '点击接入机器人',
      bots: '添加机器人',
      access: '平台白名单',
      voice: '说话（文字转语音）',
      memory: '记忆设置',
      manage: '聊天命令',
      connect: '会话工作区',
      group: '未能在本地加载此插件',
      character: '新建人格',
      model: '分组模型',
    })) {
      const tree = await readyPanel(tab)
      assert.ok(text(tree).includes(expected), tab + ' 应渲染 ' + expected)
      if (tab === 'overview') assert.doesNotMatch(text(tree), /近 24 小时的消息/)
      if (tab === 'global') assert.match(text(tree), /群聊默认模型/)
      if (tab === 'connect') {
        assert.match(text(tree), /aurabot-chat/)
        assert.match(text(tree), /aurabot-tools/)
      }
      if (tab === 'model') assert.doesNotMatch(text(tree), /群聊默认模型/)
    }
  })

  test('插件配置页顶部渲染 usage Markdown，未导出时隐藏说明', async () => {
    const tree = await readyPanel('ext:douyin')
    assert.doesNotMatch(text(tree), /仅用于市场列表/)
    assert.equal(text(tree).split('使用说明').length - 1, 1)
    function markup(node) {
      if (Array.isArray(node)) return node.map(markup).join('')
      return (
        node?.props?.dangerouslySetInnerHTML?.__html || (node?.children ? markup(node.children) : '')
      )
    }
    const html = markup(tree)
    assert.match(html, /<code>hello<\/code>/)
    assert.match(html, /<ol>/)
    assert.match(html, /<strong>保存<\/strong>/)
    assert.match(html, /href="https:\/\/example.com"/)
    assert.doesNotMatch(html, /<script>/)
    const logs = text(await readyPanel('logs'))
    assert.match(logs, /实时日志/)
    assert.doesNotMatch(logs, /使用说明/)
    assert.doesNotMatch(text(await readyPanel('ext:heybox')), /使用说明|仅用于市场列表/)
  })

  test('TABS 每个 id 都在 body 映射里有落点（防「映射到不存在组件」回归）', () => {
    const { TABS, nativePages } = loadPanel().panelTest
    for (const tab of TABS) {
      assert.equal(typeof nativePages[tab.id], 'function', tab.id + ' 应注册页面组件')
    }
  })

  test('今日没有数据时不画空饼图，自定义切回近七天首帧不混用数据', async () => {
    const page = loadPanel()
    const plots = node => findAll(node, el => el.props?.['data-ui'] === 'breakdown')
    const button = (node, label) => find(node, el => el.type === 'button' && text(el) === label)
    const slice = (name, tokens) => ({
      totalTokens: tokens, promptTokens: tokens, completionTokens: 0, runs: tokens > 0 ? 1 : 0,
      byModule: [{ key: name, totalTokens: tokens, runs: 1 }], chatParts: { history: tokens, output: 0 },
      byDay: [{ key: 'today', totalTokens: tokens }],
    })
    const weekly = slice('一周的插件', 700)
    const custom = slice('自定义范围的插件', 123)
    const ranges = { today: slice('空记录', 0), yesterday: slice('昨天的插件', 500), last7: weekly, all: weekly }
    const calls = []
    Object.assign(page.env, {
      fetch: async url => {
        calls.push(url)
        const current = url.includes('range=custom') ? custom : weekly
        return { status: 200, ok: true, json: async () => ({ ok: true, ranges, current }) }
      },
    })
    const render = () => page.render('UsageSummary', { st: {}, go: () => {} }).tree
    render()
    await flush()
    const today = render()
    assert.equal(plots(today).length, 0)
    assert.match(text(today), /所选时段还没有用量记录/)
    button(today, '昨日').props.onClick()
    const yesterday = render()
    assert.match(text(yesterday), /昨天的插件/)
    assert.equal(plots(yesterday).length, 3)
    assert.equal(calls.length, 1)
    button(yesterday, '自定义').props.onClick()
    const loading = render()
    assert.doesNotMatch(text(loading), /昨天的插件/)
    await flush()
    const other = render()
    assert.match(text(other), /自定义范围的插件/)
    button(other, '近 7 天').props.onClick()
    const week = render()
    assert.match(text(week), /一周的插件/)
    assert.doesNotMatch(text(week), /自定义范围的插件|123 Token/)
    assert.equal(calls.filter(url => url.includes('range=7')).length, 1)
  })

  test('概览用量图保留所有来源，扇区合并后占比守恒，空数据不产生无效坐标', () => {
    const p = loadPanel()
    const rows = Array.from({ length: 13 }, (_, i) => ({
      key: 'plugin-' + i, totalTokens: i ? 1 : 9988, runs: i + 1,
    }))
    const result = p.panelTest.distribution(rows.map(row => ({ ...row, value: row.totalTokens })))
    assert.equal(result.total, 10000)
    assert.equal(result.arcs.length, 2)
    assert.equal(result.arcs.at(-1).value, 12)
    const even = p.panelTest.distribution(rows.map(row => ({ ...row, value: 20 })))
    assert.equal(even.arcs.length, 8)
    assert.equal(even.arcs.at(-1).value, 120)
    assert.ok(Math.abs(result.arcs.reduce((n, a) => n + a.length, 0) - 100) < 1e-6)
    const { tree } = p.render('UsageBreakdown', {
      totals: { promptTokens: 9000, cachedTokens: 8000, completionTokens: 1000, runs: 91 },
      rows, hitRate: '88.9%',
    })
    assert.match(text(tree), /更多（9）/)
    assert.doesNotMatch(text(tree), /plugin-12/)
    assert.equal(result.items.at(-1).key, 'plugin-12')
    assert.equal(result.items.at(-1).arc, result.arcs.at(-1))
    assert.match(text(tree), /88.9%/)
    assert.match(text(tree), /91 次调用/)
    const empty = p.render('UsageBreakdown', { totals: {}, rows: [], hitRate: '—' })
    assert.match(text(empty.tree), /暂无记录/)
    assert.match(text(empty.tree), /0\s*暂无记录/)
    assert.doesNotMatch(JSON.stringify(empty.tree), /NaN|Infinity/)
  })

  test('用量来源使用插件显示名称并打开内置或社区配置，已卸载项不跳转', () => {
    const p = loadPanel()
    const id = 'shangxueink/bilibili-browse'
    const modules = [
      { id, name: '网上冲浪' },
      { id: 'autotelic', name: '自主计划' },
    ]
    const tabs = []
    const rows = p.panelTest.usageSources(
      ['chat', id, 'autotelic', 'removed'].map((moduleId) => ({ key: moduleId, moduleId })),
      { modules },
      (tab) => tabs.push(tab),
    )
    assert.equal(rows[1].label, '网上冲浪')
    assert.equal(rows[2].label, '自主计划')
    assert.equal(rows[3].open, undefined)
    for (const row of rows.slice(0, 3)) row.open()
    assert.deepEqual(tabs, ['group', 'ext:' + id, 'autotelic'])
  })
}
