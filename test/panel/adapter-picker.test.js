import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { webcrypto } from 'node:crypto'
import { watchScan } from '../../client/tabs/bots/scan-session.ts'
import { loadPanel, find, findAll, text } from '../helpers/panel-render.js'

function mount(name, replies) {
  const page = loadPanel([name])
  const requests = []
  Object.assign(page.env, {
    URL,
    crypto: webcrypto,
    AbortController,
    ResizeObserver: class { observe() {} disconnect() {} },
    fetch: async (url, options) => {
      const body = options?.body && JSON.parse(options.body)
      const path = url.replace('/aurabot/api', '').split('?')[0]
      requests.push({ path, body })
      assert.ok(path in replies, 'unexpected request ' + path)
      return { status: 200, ok: true, json: async () => replies[path] }
    },
  })
  const shallow = props => {
    page.React.reset()
    return page.panelTest[name](props)
  }
  return { render: props => page.render(name, props), shallow, requests }
}

const button = (tree, label) => find(tree, el => el.type === 'button' && text(el) === label)

test('适配器轮询不重叠，手动刷新后丢弃晚到的状态和错误', async () => {
  const page = loadPanel(['useAdapters'])
  const requests = []
  page.env.AbortController = AbortController
  page.env.fetch = async (_url, { signal }) => {
    const reply = Promise.withResolvers()
    requests.push({ signal, reply })
    return { json: () => reply.promise }
  }
  const { load } = page.panelTest.useAdapters()
  await page.intervals[0].fn()
  assert.equal(requests.length, 1)
  const obsolete = load()
  const latest = load()
  assert.ok(requests[0].signal.aborted && requests[1].signal.aborted)
  requests[2].reply.resolve({ ok: true, connections: [{ status: 'online' }] })
  await latest
  requests[1].reply.resolve({ ok: false, message: '旧请求失败' })
  requests[0].reply.resolve({ ok: true, connections: [{ status: 'offline' }] })
  await obsolete
  await flush()
  page.React.reset()
  page.React.beginRender()
  const { data, error } = page.panelTest.useAdapters()
  assert.equal(data.connections[0].status, 'online')
  assert.equal(error, '')
})
const folder = {
  ok: true, rootId: 'top', revision: 39, groups: [
    { id: 'top', parentId: null, label: '全局设置', enabled: true },
    { id: 'sub', parentId: 'top', label: '工作', enabled: true },
  ], instances: [],
}
const qq = {
  id: 'adapter-qq-official', name: 'QQ 官方开放平台', kind: 'adapter', platforms: ['qq'],
  fields: [{ key: 'appId', label: 'App ID', required: true, type: 'string' }],
}
const created = { id: 'reservation', groupId: 'top', moduleId: qq.id, instance: '', enabled: false }

test('添加列表只为本地开发插件显示开发标记，搜索和不可重复添加时保留', () => {
  const picker = mount('GroupPicker', {})
  const mods = [
    { id: 'author/balance', name: '查余额', localDevelopment: true, community: true },
    { ...qq, localDevelopment: true },
    { id: 'author/echo', name: '复读', community: true },
    { id: 'voice', name: '语音', builtin: true },
  ]
  const canvas = { tree: { ...folder, instances: [created] }, picker: 'top', pick() {} }
  const render = () => picker.render({ canvas, mods }).tree
  const tree = render()
  const badges = node => findAll(node, el => el.props['aria-label'] === '本地开发')
  assert.equal(badges(tree).length, 2)
  const disabled = find(tree, el => el.props['data-module'] === qq.id)
  assert.ok(disabled.props.disabled)
  assert.equal(text(badges(disabled)[0]), '开发')
  assert.match(text(disabled), /仅允许一份配置/)
  find(tree, el => el.type === 'input').props.onChange({ target: { value: '查余额' } })
  const filtered = render()
  assert.equal(badges(filtered).length, 1)
  assert.match(badges(filtered)[0].props.className, /v2-local-dev/)
})

test('适配器标题统一显示英文包名，支持原名称搜索并保留完整插件 ID', async () => {
  const picker = mount('GroupPicker', {})
  const ids = ['adapter-onebot', 'adapter-bilibili', 'shangxueink/adapter-telegram', qq.id,
    'adapter-iirose', 'adapter-yunhu', 'adapter-satori']
  const mods = ids.map(id => ({ id, name: id.split('/').pop(), kind: 'adapter' }))
  let added
  const canvas = {
    tree: folder, picker: 'top', pickerSearch: '适配器', pick() {},
    apply: async change => { added = change.moduleId },
  }
  const render = () => picker.render({ canvas, mods }).tree
  const tree = render()
  const choices = findAll(tree, node => node.props['data-module'])
  assert.equal(choices.length, ids.length)
  for (const id of ids) {
    const row = choices.find(node => node.props['data-module'] === id)
    assert.equal(text(row), id.split('/').pop())
  }
  const telegram = choices.find(node => node.props['data-module'] === ids[2])
  assert.equal(telegram.props['data-hint'], ids[2])
  await telegram.props.onClick()
  assert.equal(added, ids[2])
  find(tree, node => node.props.type === 'search').props.onChange({ target: { value: '蔷薇花园' } })
  assert.equal(text(find(render(), node => node.props['data-module'])), 'adapter-iirose')
})

test('旧二维码延迟返回时只撤销自己的扫码请求，不丢失新二维码的取消操作', async () => {
  const late = Promise.withResolvers()
  const updates = []
  const cancelled = []
  let starts = 0
  const request = async ({ action, ticket }) => {
    if (action === 'start') return ++starts === 1 ? late.promise : { ok: true, ticket: 'new' }
    if (action === 'cancel') cancelled.push(ticket)
    return { ok: true, phase: 'waiting' }
  }
  const first = watchScan(request, row => updates.push(row.ticket))
  first()
  const second = watchScan(request, row => updates.push(row.ticket))
  late.resolve({ ok: true, ticket: 'old' })
  await flush()
  assert.deepEqual(updates, ['new'])
  assert.deepEqual(cancelled, ['old'])
  second()
  second()
  assert.deepEqual(cancelled, ['old', 'new'])
})

test('关闭期间收到授权状态也不进入绑定步骤，获取失败后释放二维码', async () => {
  const response = Promise.withResolvers()
  const updates = []
  const cancelled = []
  const request = async ({ action, ticket }) => {
    if (action === 'start') return { ok: true, ticket: 'qr' }
    if (action === 'status') return response.promise
    if (action === 'cancel') cancelled.push(ticket)
    return { ok: true }
  }
  const stop = watchScan(request, row => updates.push(row.phase))
  await flush()
  stop()
  response.resolve({ ok: true, phase: 'authorized', instance: qq.id })
  await flush()
  assert.deepEqual(updates, [])
  assert.deepEqual(cancelled, ['qr'])
  const failure = watchScan(body => body.action === 'status'
    ? Promise.reject(Error('offline')) : request(body), row => updates.push(row.phase))
  await flush()
  failure()
  assert.deepEqual(updates, ['failed'])
  assert.deepEqual(cancelled, ['qr', 'qr'])
})

test('实时消息无账号也能直达全局设置，账号刷新失败仍能取得本次取消所需的配置 ID', async () => {
  const groups = mount('useGroups', {
    '/modules/tree': folder,
    '/modules/tree/edit': { ...folder, revision: 40, created: created.id, instances: [created] },
  })
  const toast = []
  const canvas = ready => groups.render(ready).raw.connect({
    tab: 'folder:sub', dirtyIds: () => [], toast: message => toast.push(message),
    reloadAccounts: async () => { throw Error('refresh failed') },
  })
  const initial = canvas(false)
  const feed = mount('MessageFeed', { '/panel/messages': { ok: true, rows: [], seq: 0, epoch: 'a' } })
  const props = { st: { connections: [] }, onAddBot: initial.pickRoot }
  feed.render(props)
  await flush()
  await button(feed.render(props).tree, '添加机器人').props.onClick()
  canvas(true)
  await flush()
  const ctx = canvas(false)
  assert.equal(ctx.picker, 'top')
  assert.equal(ctx.pickerSearch, '适配器')
  const picker = mount('GroupPicker', {})
  const mods = [qq, { id: 'adapter-sandbox', kind: 'adapter' }, { id: 'browser', kind: 'service' }]
  let added
  const { tree } = picker.render({ canvas: ctx, mods, onAdded: (group, row) => { added = { group, row } } })
  assert.equal(find(tree, el => el.props.type === 'search').props.value, '适配器')
  const choices = findAll(tree, el => el.props['data-module'])
  assert.deepEqual(choices.map(el => el.props['data-module']), [qq.id])
  await choices[0].props.onClick()
  assert.deepEqual(added, { group: 'top', row: created })
  assert.deepEqual(groups.requests.at(-1).body.change, { type: 'instance', moduleId: qq.id, groupId: 'top' })
  assert.match(toast.at(-1), /暂未刷新/)
})

test('实时消息区分仅沙盒、平台离线与在线，两个添加入口都预填适配器', async () => {
  const feed = mount('MessageFeed', { '/panel/messages': { ok: true, rows: [], seq: 0, epoch: 'a' } })
  const terms = []
  const sandbox = { id: 'sandbox', instanceId: 'adapter-sandbox', platform: 'sandbox', status: 'online' }
  const account = { id: qq.id, instanceId: qq.id, platform: 'qq', selfId: '123', status: 'offline' }
  const render = (...connections) => feed.render({ st: { connections }, onAddBot: term => terms.push(term) }).tree
  render(sandbox)
  await flush()
  assert.match(text(render(sandbox)), /还没有接入平台机器人/)
  const offline = render(sandbox, account)
  assert.match(text(offline), /暂无在线的平台机器人/)
  assert.doesNotMatch(text(offline), /还没有接入/)
  await button(offline, '添加机器人').props.onClick()
  let destination = ''
  const online = feed.render({ st: { connections: [sandbox, { ...account, status: 'online' }] },
    onAddBot: term => terms.push(term), go: id => { destination = id } }).tree
  await button(online, '需要将群聊接入白名单才可以收到消息哦').props.onClick()
  assert.equal(destination, 'access')
  assert.match(text(online), /消息列表/)
  await button(online, '添加机器人').props.onClick()
  assert.deepEqual(terms, ['适配器', '适配器'])
})

test('OneBot 开始接入和下载期间不创建停用配置，退出草稿无需删除其他实例', async () => {
  const picker = mount('GroupPicker', {})
  const onebot = { ...qq, id: 'adapter-onebot', name: 'OneBot V11' }
  let draft
  const { tree } = picker.render({
    canvas: { tree: folder, picker: 'sub', pick() {}, connect() {}, apply() { assert.fail('不应提前提交') } },
    mods: [onebot], onAdded: (_, row) => { draft = row },
  })
  await find(tree, el => el.props['data-module'] === onebot.id).props.onClick()
  assert.equal(draft.draft, true)
  assert.equal(draft.groupId, 'sub')
  const guide = mount('AdapterGuide', { '/panel/adapters': { ok: true, adapters: [onebot] } })
  let result
  const props = { reserved: draft, st: {}, toast() {}, close: done => { result = done }, reloadAccounts: async () => {} }
  guide.render(props)
  await flush()
  await button(guide.render(props).tree, '取消').props.onClick()
  assert.equal(result, false)
  assert.ok(guide.requests.every(r => r.path === '/panel/adapters'))
})

test('OneBot 核对账号时不能跳过绑定页面，匹配上线后才开放完成入口', async () => {
  const instance = 'adapter-onebot'
  const account = { instance, id: instance, platform: 'qq', status: 'connecting', selfId: '123' }
  const replies = {
    '/panel/connect': { ok: true, instance },
    '/panel/adapters': { ok: true, connections: [account], owners: [] },
    '/panel/connect/owner': { ok: true, code: 'AB-example', expires: Date.now() + 300000 },
    '/panel/connect/import-favorites': { ok: true, running: true },
  }
  const completed = []
  const guide = mount('ConnectGuide', replies)
  const props = {
    reserved: { ...created, moduleId: instance },
    adapters: [{ ...qq, id: instance, fields: [] }],
    initialId: instance, initialPlatform: 'qq',
    initialSettings: { wsUrl: 'ws://localhost:3001', selfId: '123' },
    st: { config: { enabled: true } }, onDone: (...args) => completed.push(args),
  }
  const action = label => find(guide.shallow(props), el => text(el) === label)
  const connect = action('连接并继续')
  assert.equal(connect.props.disabled, false)
  await connect.props.onClick()
  const waiting = guide.render(props).tree
  assert.equal(button(waiting, '上一步').props.disabled, false)
  for (const label of ['设置对话', '等待核对']) {
    const control = button(waiting, label)
    assert.equal(control.props.disabled, true)
    await control.props.onClick()
  }
  assert.deepEqual(completed, [])
  props.st.config.enabled = false
  assert.equal(action('稍后检查').props.disabled, false)
  props.st.config.enabled = true
  const pairing = mount('PairNewBot', replies)
  const pair = async row => {
    replies['/panel/adapters'].connections = [row]
    const pairingProps = { ...find(guide.shallow(props), el => el.props.onOnlineChange).props, offerImport: false }
    pairing.render(pairingProps)
    await flush()
    return pairing.render(pairingProps).tree
  }
  const mismatch = await pair({ ...account, status: 'online', selfId: '456' })
  assert.match(text(mismatch), /不符/)
  assert.equal(action('设置对话').props.disabled, true)
  const issues = () => pairing.requests.filter(r => r.path === '/panel/connect/owner')
  assert.equal(issues().length, 0)
  const online = { ...account, status: 'online' }
  assert.match(text(await pair(online)), /正在生成绑定验证码/)
  await flush()
  const ready = await pair(online)
  assert.match(text(ready), /AB-example.*复制验证码.*重新生成验证码/s)
  assert.deepEqual(issues().map(r => r.body.action), ['issue'])
  assert.equal(issues()[0].body.selfId, '123')
  const pairProps = find(guide.shallow(props), el => el.props.onOnlineChange).props
  assert.equal(pairProps.offerImport, true)
  const favorites = mount('FavoriteImport', replies)
  const showImport = () => favorites.render({ row: online, onBusy: pairProps.onImportBusy }).tree
  const importing = button(showImport(), '导入平台表情包').props.onClick()
  assert.equal(action('设置对话').props.disabled, true)
  await importing
  const start = favorites.requests.find(r => r.path === '/panel/connect/import-favorites')
  assert.deepEqual(start.body, { instance, platform: 'qq', botId: instance, selfId: '123' })
  assert.match(text(showImport()), /已开始导入/)
  await button(ready, '重新生成验证码').props.onClick()
  assert.deepEqual(issues().map(r => r.body.action), ['issue', 'issue'])
  assert.equal(action('设置对话').props.disabled, false)
  assert.equal(action('暂不绑定').props.disabled, false)
  await action('暂不绑定').props.onClick()
  assert.deepEqual(completed, [[instance]])
})

test('已绑定主人和列表内的绑定入口不会自动生成验证码', () => {
  const row = { platform: 'qq', instance: 'adapter-onebot', id: 'bot', selfId: '123', status: 'online' }
  const owner = { platform: 'qq', botId: row.id, userId: '456' }
  for (const props of [{ owners: [owner] }, { owners: [], inline: true }]) {
    const pairing = mount('BindOwner', {})
    const { tree } = pairing.render({ row, ...props })
    assert.equal(pairing.requests.length, 0)
    if (props.inline) assert.equal(button(tree, '生成绑定验证码').props.disabled, false)
  }
})

test('接入参数页取消与 Esc 只提交一次撤销，且不进入配置页', async () => {
  const guide = mount('AdapterGuide', {
    '/panel/adapters': { ok: true, adapters: [qq] }, '/panel/connect/remove': { ok: true },
    '/panel/qq-official/scan': { ok: true, phase: 'waiting', ticket: 'test' },
  })
  const closed = []
  const props = { reserved: created, st: {}, toast: () => {}, close: (...args) => closed.push(args), reloadAccounts: async () => {} }
  guide.render(props)
  await flush()
  const { tree } = guide.render(props)
  assert.match(text(tree), /接入 adapter-qq-official/)
  const progress = find(tree, el => el.props.role === 'progressbar')
  assert.equal(progress.props['aria-valuenow'], 1)
  assert.equal(progress.props['aria-valuemax'], 2)
  const click = button(tree, '取消').props.onClick()
  tree.props.onCancel({ preventDefault() {} })
  await click
  const cancellations = guide.requests.filter(call => call.path === '/panel/connect/remove')
  assert.equal(cancellations.length, 1)
  const { body } = cancellations[0]
  assert.equal(body.instance, qq.id)
  assert.deepEqual(body.reserved, { id: created.id, groupId: 'top' })
  assert.match(body.requestId, /^[0-9a-f]{32}$/)
  assert.deepEqual(closed, [[false, false]])
})

test('接入向导点内部留白不撤销，点遮罩只撤销当前副本', async () => {
  const guide = mount('AdapterGuide', {
    '/panel/adapters': { ok: true, adapters: [qq] }, '/panel/connect/remove': { ok: true },
    '/panel/qq-official/scan': { ok: true, phase: 'waiting', ticket: 'test' },
  })
  const closed = []
  const props = { reserved: { ...created, instance: 'second' }, st: {}, toast() {},
    close: done => closed.push(done), reloadAccounts: async () => {} }
  guide.render(props)
  await flush()
  const { tree } = guide.render(props)
  const target = tree.props.ref.current
  target.getBoundingClientRect = () => ({ left: 24, right: 320, top: 16, bottom: 430 })
  const click = clientX => tree.props.onClick({ target, clientX, clientY: 50 })
  click(79)
  await flush()
  assert.equal(guide.requests.some(r => r.path.endsWith('/remove')), false)
  click(2)
  await flush()
  assert.deepEqual(closed, [false])
  assert.deepEqual(guide.requests.filter(r => r.path.endsWith('/remove')).map(r => r.body.instance), [qq.id + '@second'])
})

test('取消失败时仅显示撤销选项，重试不会启动新的扫码或重复添加', async () => {
  const replies = {
    '/panel/adapters': { ok: true, adapters: [qq] },
    '/panel/connect/remove': { ok: false, message: '请求中断' },
    '/panel/qq-official/scan': { ok: true, phase: 'waiting', ticket: 'test' },
  }
  const guide = mount('AdapterGuide', replies)
  const closed = []
  const render = () => guide.render({
    reserved: created, st: {}, toast() {}, close: keep => closed.push(keep), reloadAccounts: async () => {},
  }).tree
  render()
  await flush()
  await button(render(), '取消').props.onClick()
  const count = () => guide.requests.filter(r => r.path.endsWith('/scan') && r.body.action === 'start').length
  const attempts = count()
  const failed = render()
  assert.deepEqual(closed, [])
  assert.match(text(failed), /请求中断/)
  assert.ok(button(failed, '保留配置并退出'))
  assert.equal(count(), attempts)
  replies['/panel/connect/remove'] = { ok: true }
  await button(failed, '重试撤销').props.onClick()
  const removals = guide.requests.filter(r => r.path.endsWith('/remove'))
  assert.equal(removals.length, 2)
  assert.deepEqual(removals[0].body, removals[1].body)
  assert.deepEqual(closed, [false])
})

test('连续拖动立即调整显示，按返回版本串行合并，失败回退到上次保存', async () => {
  const initial = { ...folder, instances: [{ ...created, order: 2 }] }
  const waiting = Promise.withResolvers()
  const second = Promise.withResolvers()
  const replies = { '/modules/tree': initial, '/modules/tree/edit': waiting.promise }
  const groups = mount('useGroups', replies)
  const notices = []
  let reloads = 0
  const context = (ready = false) => groups.render(ready).raw.connect({
    tab: 'global', dirtyIds: () => [], toast: message => notices.push(message),
    reloadAccounts: async () => { reloads++ },
  })
  context(true)
  await flush()
  const writer = context()
  const moveTo = groupId => writer.move({ type: 'move', id: created.id, groupId }, () => {})
  const parent = () => context().tree.instances[0].groupId
  moveTo('sub')
  assert.equal(parent(), 'sub')
  moveTo('top')
  assert.equal(parent(), 'top')
  moveTo('sub')
  moveTo('top')
  await flush()
  const edits = () => groups.requests.filter(r => r.path.endsWith('/edit'))
  assert.equal(edits().length, 1)
  const saved = { ...initial, revision: 40, instances: [{ ...created, groupId: 'sub', order: 0 }] }
  replies['/modules/tree'] = saved
  replies['/modules/tree/edit'] = second.promise
  waiting.resolve(saved)
  await flush()
  assert.equal(parent(), 'top')
  assert.equal(edits().length, 2)
  assert.equal(edits()[1].body.revision, 40)
  assert.equal(edits()[1].body.change.items.length, 3)
  second.resolve({ ok: false, message: '目录冲突' })
  await flush()
  assert.equal(parent(), 'sub')
  assert.equal(context().busy, false)
  assert.deepEqual(notices, ['目录冲突'])
  assert.equal(reloads, 1)
})
