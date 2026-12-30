import { filterGroup } from '../helpers/canvas-filter.js'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadPanel, find, findAll, text } from '../helpers/panel-render.js'
import { toolInputError } from '../../src/tools/input-check.ts'

const input = {
  type: 'object',
  required: ['city'],
  additionalProperties: false,
  properties: {
    city: { type: 'string', description: '城市' },
    limit: { type: 'integer', minimum: 1, maximum: 5, default: 2 },
    dry: { type: 'boolean', default: false },
    tags: { type: 'array', items: { type: 'string' } },
    options: { type: 'object', properties: { sort: { type: 'string', enum: ['hot', 'new'] } } },
  },
}
const tool = {
  name: 'aura-tool-forecast',
  instance: 'weather@copy',
  moduleId: 'weather',
  plugin: '天气',
  description: '查询天气',
  input,
}
const tick = () => new Promise((resolve) => setImmediate(resolve))
const button = (tree, label) => find(tree, (n) => n.type === 'button' && text(n) === label)
const field = (tree, name) => find(tree, (n) => n.props?.['aria-label'] === name)

test('概览工具目录可搜索并进入指定实例，读取目录不执行工具', async () => {
  const p = loadPanel(['ManageTools'])
  let dest
  p.setReply({
    ok: true,
    tools: [{ ...tool, aliases: ['aura-tool-forecast_today'] }, { ...tool, name: 'another', plugin: 'other', description: 'test' }],
  })
  const render = () =>
    p.render('ManageTools', { st: {}, mods: [], origin: 'overview', go: (value) => (dest = value) })
      .tree
  render()
  await tick()
  field(render(), '搜索 AI 工具').props.onChange({ target: { value: '天气' } })
  assert.doesNotMatch(text(render()), /another/)
  field(render(), '搜索 AI 工具').props.onChange({ target: { value: 'forecast_today' } })
  const tree = render()
  assert.match(text(tree), /aura-tool-forecast/)
  assert.doesNotMatch(text(tree), /another/)
  await button(tree, '调试').props.onClick()
  assert.equal(dest, 'tool-debug:overview:weather@copy:aura-tool-forecast')
  assert.ok(p.calls.every((c) => c.method === 'GET'))
})

test('概览只预览五项，查看全部跳转到管理功能的 AI 工具标签', async () => {
  const p = loadPanel(['ManageTools'])
  const tools = Array.from({ length: 7 }, (_, i) => ({ ...tool, name: 'forecast-' + i }))
  p.setReply({ ok: true, tools })
  const routes = []
  const render = (origin = 'overview') =>
    p.render('ManageTools', { st: {}, mods: [], origin, go: (...args) => routes.push(args) }).tree
  const rows = (tree) => findAll(tree, (n) => n.props?.className === 'ab-tool-line')
  render()
  await tick()
  const preview = render()
  assert.equal(rows(preview).length, 5)
  button(preview, '查看全部 7 个工具').props.onClick()
  assert.deepEqual(routes, [['manage', 'ab-manage-tools']])
  assert.equal(rows(render()).length, 5)
  render('manage')
  await tick()
  const full = render('manage')
  assert.equal(rows(full).length, 7)
  assert.equal(button(full, '查看全部 7 个工具'), null)
})

test('管理功能默认只读取模型预览，可搜索子操作、切换完整目录、刷新当前模式', async () => {
  const p = loadPanel(['ManageTools'])
  const model = { resident: [{ name: 'send', instance: 'chat', plugin: '聊天', description: '发送消息' }],
    groups: [{ instance: 'weather', plugin: '天气', description: '查询天气', names: ['forecast_today'] }] }
  p.setReply({ ok: true, model })
  const requests = []
  const render = () => {
    const tree = p.render('ManageTools', { st: {}, mods: [] }).tree
    requests.push(...p.calls)
    return tree
  }
  render()
  await tick()
  assert.match(text(render()), /常驻工具.*发送消息.*按需工具.*查询天气/s)
  assert.match(requests[0].url, /tool-catalog\?view=model/)
  assert.equal(requests.length, 1)
  field(render(), '搜索 AI 工具').props.onChange({ target: { value: 'forecast_today' } })
  assert.doesNotMatch(text(render()), /发送消息/)
  assert.match(text(render()), /查询天气/)
  field(render(), '搜索 AI 工具').props.onChange({ target: { value: '' } })
  p.setReply({ ok: true, tools: [tool] })
  button(render(), '切换完整列表').props.onClick()
  render()
  await tick()
  assert.match(text(render()), /aura-tool-forecast.*调试/s)
  assert.doesNotMatch(requests[1].url, /view=model/)
  button(render(), '切换概览').props.onClick()
  assert.match(text(render()), /查询天气/)
  assert.equal(requests.length, 2)
  p.setReply({ ok: true, model: { ...model, groups: [] } })
  button(render(), '刷新').props.onClick()
  render()
  await tick()
  assert.doesNotMatch(text(render()), /查询天气/)
  assert.match(requests.at(-1).url, /view=model/)
})

test('工具概览随账号上下线更新，完整列表保留框架说明并隐藏无效的调试与设置入口', async () => {
  const p = loadPanel(['ManageTools'])
  const st = { connections: [{ id: 'one', platform: 'demo', status: 'offline' }] }
  const render = () => p.render('ManageTools', { st, mods: [] }).tree
  p.setReply({ ok: true, model: { offline: true, resident: [], groups: [] } })
  render()
  await tick()
  assert.match(text(render()), /暂无在线账号/)
  p.setReply({ ok: true, model: {
    resident: [{ name: 'aura-tool-load_tools', plugin: '框架', instance: '', description: '展开工具' }], groups: [],
  } })
  st.connections[0].status = 'online'
  render()
  await tick()
  const model = render()
  assert.match(text(model), /常驻工具.*展开工具/s)
  assert.ok(find(model, n => n.type === 'details' && n.props?.className === 'ab-tool-brief'))
  p.setReply({ ok: true, tools: [{ name: 'aura-tool-load_tools', instance: '', plugin: '框架', readOnly: true, input }] })
  button(model, '切换完整列表').props.onClick()
  render()
  await tick()
  const full = render()
  assert.match(text(full), /aura-tool-load_tools.*输入参数.*city/s)
  assert.equal(button(full, '调试'), null)
  assert.equal(button(full, '打开插件设置'), null)
})

test('调试页按会话判断可用性并能返回来源', async () => {
  const p = loadPanel(['ToolDebug'])
  let dest
  const reply = {
    ok: true,
    tools: [tool],
    accounts: [],
    target: { platform: 'sandbox', botId: 'sim', id: '10001' },
    authority: 1,
    list: [],
  }
  p.setReply(reply)
  const render = () =>
    p.render('ToolDebug', {
      debugRoute: ['', 'manage', tool.instance, tool.name],
      go: (value) => (dest = value),
    }).tree
  render()
  await tick()
  render()
  await tick()
  const tree = render()
  assert.match(text(tree), /此工具在当前会话不可用/)
  assert.ok(button(tree, '执行工具').props.disabled)
  assert.ok(p.calls.some((c) => c.url.includes('instance=weather%40copy&as=other&kind=private')))
  await button(tree, '← 返回管理功能').props.onClick()
  assert.equal(dest, 'manage')
})

test('编辑参数保留数值和布尔值，缺失必填、非法 JSON、取消确认均不执行，确认后显示回执', async () => {
  const p = loadPanel(['ToolArguments'])
  const context = { instance: tool.instance, kind: 'private', as: 'other' }
  const render = () =>
    p.render('ToolArguments', { tool, context, available: true, busy: false, setBusy() {} }).tree
  await button(render(), '执行工具').props.onClick()
  assert.match(text(render()), /缺少必填字段 city/)
  field(render(), 'city').props.onChange({ target: { value: '上海' } })
  field(render(), 'tags').props.onChange({ target: { value: '["雨"]' } })
  await button(render(), '编辑 JSON').props.onClick()
  const args = { city: '上海', limit: 2, dry: false, tags: ['雨'] }
  assert.deepEqual(JSON.parse(field(render(), '参数 JSON').props.value), args)
  field(render(), '参数 JSON').props.onChange({ target: { value: '{' } })
  await button(render(), '执行工具').props.onClick()
  assert.match(text(render()), /JSON 格式有误/)
  field(render(), '参数 JSON').props.onChange({ target: { value: JSON.stringify(args) } })
  await button(render(), '按字段编辑').props.onClick()
  assert.equal(field(render(), 'city').props.value, '上海')
  let action = 'cancel'
  const element = () => ({
    append() {},
    setAttribute() {},
    focus() {},
    remove() {},
    showModal() {
      this.returnValue = action
      this.onclose()
    },
  })
  Object.assign(p.env.document, {
    body: element(),
    querySelector() {
      return null
    },
    createElement: element,
  })
  await button(render(), '执行工具').props.onClick()
  assert.equal(p.calls.length, 0)
  action = 'accept'
  p.setReply({
    ok: true,
    result: { ok: true, message: '小雨' },
    sent: [{ chatId: 'room', text: '请带伞' }],
  })
  await button(render(), '执行工具').props.onClick()
  assert.deepEqual(p.calls, [
    {
      method: 'POST',
      url: '/aurabot/api/modules/tool',
      body: { ...context, name: tool.name, args },
    },
  ])
  assert.match(text(render()), /执行完成.*小雨.*请带伞/s)
})

test('工具参数校验覆盖数组、枚举、整数范围及未声明的字段', () => {
  const issue = (values) => toolInputError({ city: '杭州', ...values }, input)
  assert.equal(issue({ limit: 1, dry: false, tags: [], options: { sort: 'new' } }), '')
  assert.match(issue({ limit: 1.2 }), /integer/)
  assert.match(issue({ limit: 0 }), /范围/)
  assert.match(issue({ tags: [1] }), /tags\[0\]/)
  assert.match(issue({ options: { sort: 'invalid' } }), /选项/)
  assert.match(issue({ unknown: true }), /未声明/)
})

test('调试会话重新核实过滤器、插件实例和绑定身份，拦截后不执行工具', async () => {
  const { registerModuleRoutes } = await import('../../packages/app/panel/system/modules.ts')
  const routes = new Map()
  const cfg = {
    owners: [{ platform: 'qq', botId: 'one', userId: '555' }],
    allow: { groups: [] },
  }
  let calls = 0,
    rank = 5
  const bot = { platform: 'qq', id: 'one', selfId: '111', status: 'online' }
  const { adapterId, set, allows } = filterGroup(tool.instance, bot)
  set({ all: [
    { field: 'channel', op: 'eq', value: { adapterId, platform: 'qq', type: 'group', selfId: '111', channelId: '777' } },
    { field: 'authority', op: 'gte', value: 4 },
  ] })
  const rec = { key: tool.instance, moduleId: tool.moduleId, source: 'user', def: {},
    tools: [where => [{ ...tool, parameters: input, execute: async args => {
      calls++
      return { ok: true, args, actor: where.session.userId }
    } }]],
  }
  const registry = createContributions(new Map([[rec.key, rec]]), () => cfg, assert.fail, assert.fail, allows)
  registerModuleRoutes({
    bots: { get: () => bot },
    http: { route: (path, fn) => routes.set(path, fn), readBody: (r) => r.body, query: (r) => r },
    getConfig: () => cfg,
    mods: {
      services: { get: () => ({ read: () => rank }) },
      buildTools: registry.buildTools,
    },
    hub: { capture: async (run) => ({ result: await run(), sent: [] }) },
  })
  const details = routes.get('/modules/tools')
  const request = {
    platform: 'qq',
    botId: 'one',
    selfId: '111',
    as: 'owner',
    kind: 'group',
    groupId: '777',
    instance: tool.instance,
  }
  assert.equal((await details({ ...request, as: 'other' })).list.length, 0)
  assert.equal((await details({ ...request, groupId: '888' })).list.length, 0)
  const { scopeKey, list } = await details(request)
  assert.equal(list.length, 1)
  const run = (args) =>
    routes.get('/modules/tool')({
      method: 'POST',
      body: { ...request, scopeKey, name: tool.name, args },
    })
  assert.equal((await run({})).ok, false)
  assert.equal(calls, 0)
  assert.equal((await run({ city: '北京' })).result.actor, '555')
  rank = 1
  assert.equal((await run({ city: '北京' })).ok, false)
  assert.equal(calls, 1)
})
