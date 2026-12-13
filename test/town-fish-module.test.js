// 雾都：浮岛小镇（鱼）模块：工具行为与镇服契约的对齐。
//
// 这个模块是「外部鱼接入」的第一条真实用户链路，出错的表现都是「她说不清自己在哪/发不出话」，
// 很难从 QQ 侧反查。这里用假镇服把每条工具发出的请求、以及失败时的措辞钉住：
// - 未配置 baseUrl/credential 时不注册动作工具；
// - 进镇不传 roomId（走镇服自动分配），已经在房时不重复入房；
// - 观察、移动和垂钓都不会自动入房，房间里说话才带 room 频道；
// - 镇服回 ok:false 时把她看到的 message 原样透出（不吞成「未知错误」）。
import assert from 'node:assert/strict'
import test from 'node:test'

import townFish from '../src/modules/town-fish/index.js'

const silent = { debug() {}, info() {}, warn() {}, error() {} }

// 假镇服：按 method+path 路由，记录每次请求，回执形状与真镇服一致（含 code/msg 信封与 data 包裹）。
function fakeTown(routes) {
  const calls = []
  const fetch = async (url, init) => {
    const method = (init?.method || 'GET').toUpperCase()
    const { pathname, search } = new URL(url)
    const path = pathname + search
    const body = init?.body ? JSON.parse(init.body) : undefined
    calls.push({ method, path, body, headers: init?.headers, redirect: init?.redirect, url })
    const handler = routes[`${method} ${pathname}`] || routes[`${method} ${pathname}/*`]
    if (!handler) return new Response(JSON.stringify({ ok: false, error: 'NOT_FOUND', message: `假镇服没配 ${method} ${path}` }), { status: 404 })
    const out = typeof handler === 'function' ? handler({ method, path, body }) : handler
    if (out instanceof Response) return out
    return new Response(JSON.stringify({ code: 'OK', msg: 'success', ...out }), { status: 200 })
  }
  return { calls, fetch }
}

function loadModule({ settings, routes = {}, level = 'full', hub } = {}) {
  const town = fakeTown(routes)
  const originalFetch = globalThis.fetch
  globalThis.fetch = town.fetch
  const builders = []
  const handlers = new Map()
  const saved = { enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', seatKind: 'action', ...settings }
  townFish.setup({
    settings: () => saved,
    saveSettings: (patch) => Object.assign(saved, patch),
    tool: (builder) => { builders.push(builder) },
    route: (path, handle, options) => handlers.set(path, { handle, options }),
    log: silent,
    core: { hub, http: { body: async (req) => req.body } },
    dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level, sessionId: 's1' })
  const tool = (name) => {
    const found = tools.find((t) => t.name === name)
    assert.ok(found, `缺少工具 ${name}`)
    return found
  }
  return {
    tools, tool, handlers, calls: town.calls, saved,
    restore: () => { globalThis.fetch = originalFetch },
  }
}

test('房间、移动、聊天和钓鱼工具使用跨平台命名', (t) => {
  const m = loadModule()
  t.after(m.restore)
  assert.equal(townFish.name, '雾都：浮岛小镇（鱼）')
  assert.equal(townFish.id, 'town-fish')
  assert.deepEqual(m.tools.map((x) => x.name), [
    'town_status', 'town_enter', 'town_leave', 'town_move', 'town_follow', 'town_fish_once', 'town_action_status',
    'town_stop', 'town_look', 'town_say', 'town_fishing', 'town_fish_status', 'town_fish_pull',
  ])
  for (const def of m.tools) {
    assert.equal(def.parameters.type, 'object')
    assert.equal(def.parameters.additionalProperties, false)
  }
})

test('未配置 baseUrl 时不注册镇服工具，且不发请求', async (t) => {
  const m = loadModule({ settings: { baseUrl: '' } })
  t.after(m.restore)
  assert.deepEqual(m.tools, [])
  assert.equal(m.calls.length, 0)
})

test('enabled=false 或 system 会话时不给工具', (t) => {
  const off = (settings) => {
    const builders = []
    townFish.setup({
      settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok', seatKind: 'action', ...settings }),
      tool: (b) => builders.push(b), log: silent, core: {}, dsh: {},
      route() {},
    })
    return builders[0]
  }
  assert.deepEqual(off({ enabled: false })({ chat: { kind: 'private' }, level: 'full' }), [])
  assert.deepEqual(off({})({ chat: { kind: 'system' }, level: 'full' }), [])
})

const probe = (m, body) => m.handlers.get('/town-fish/test-connection').handle({
  method: 'POST', headers: { 'content-type': 'application/json' }, body,
})

const claim = (m, body) => m.handlers.get('/town-fish/claim').handle({
  method: 'POST', headers: { 'content-type': 'application/json' }, body,
})

test('面板兑换接入码后只保存目标镇服和角色令牌，令牌不回传', async (t) => {
  const code = '0123456789ABCDEFGHJKMNPQ'
  const token = 'r'.repeat(43)
  const m = loadModule({
    settings: { seatKind: 'observe' },
    routes: {
      'POST /town/v1/agent/claim': { ok: true, data: { actorId: 7, token } },
      'GET /town/v1/agent/status': { ok: true, actorId: 7, roomId: null },
    },
  })
  t.after(m.restore)
  assert.deepEqual(m.handlers.get('/town-fish/claim').options, { access: 'panel' })
  assert.deepEqual(await claim(m, { baseUrl: ' https://town.test/town/v1/ ', code: code.toLowerCase() }), {
    ok: true, message: '接入成功，角色令牌已保存',
  })
  assert.deepEqual(m.calls[0].body, { code })
  assert.equal(m.calls[0].headers.authorization, undefined)
  assert.equal(m.calls[0].redirect, 'manual')
  assert.equal(m.saved.baseUrl, 'https://town.test/town/v1/')
  assert.equal(m.saved.credential, token)
  assert.equal(m.saved.seatKind, 'observe')
  assert.equal((await probe(m, { baseUrl: m.saved.baseUrl })).ok, true)
  assert.equal(m.calls[1].headers.authorization, 'Bearer ' + token)
})

test('过期接入码不改变旧设置，令牌栏误填接入码时直接指引切换', async (t) => {
  const code = '0123456789ABCDEFGHJKMNPQ'
  const m = loadModule({
    routes: { 'POST /v1/agent/claim': () => new Response(null, { status: 404 }) },
  })
  t.after(m.restore)
  assert.match((await probe(m, { baseUrl: 'http://town.test', credential: code })).message, /切换接入方式/)
  assert.equal(m.calls.length, 0)
  assert.match((await claim(m, { baseUrl: 'http://town.test', code })).message, /已过期/)
  assert.equal(m.saved.credential, 'tok-1')
})

test('面板连接测试使用已有令牌，只查询角色状态且不回显令牌', async (t) => {
  const m = loadModule({
    routes: { 'GET /v1/agent/status': { ok: true, data: { actorId: 7, roomId: null } } },
  })
  t.after(m.restore)
  const route = m.handlers.get('/town-fish/test-connection')
  assert.deepEqual(route.options, { access: 'panel' })
  assert.equal((await route.handle({ method: 'GET' })).ok, false)
  assert.deepEqual(await probe(m, { baseUrl: 'http://town.test/v1/', credential: '' }), {
    ok: true, message: '连接成功，角色令牌有效',
  })
  assert.equal(m.calls.length, 1)
  assert.equal(m.calls[0].url, 'http://town.test/v1/agent/status')
  assert.equal(m.calls[0].method, 'GET')
  assert.equal(m.calls[0].headers.authorization, 'Bearer tok-1')
  assert.equal(m.calls[0].redirect, 'manual')
})

test('试连其他地址时要求新令牌，明确清空也不会回退到旧令牌', async (t) => {
  const m = loadModule({
    routes: { 'GET /v1/agent/status': { ok: true, data: { roomId: null } } },
  })
  t.after(m.restore)
  assert.match((await probe(m, { baseUrl: 'http://other-town.test' })).message, /请填写该镇服的角色令牌/)
  assert.match((await probe(m, { baseUrl: 'http://town.test', credential: null })).message, /还没配置角色令牌/)
  assert.equal(m.calls.length, 0)
  assert.equal((await probe(m, { baseUrl: 'http://other-town.test', credential: 'new-token' })).ok, true)
  assert.equal(m.calls.length, 1)
  assert.equal(m.calls[0].headers.authorization, 'Bearer new-token')
  assert.equal(m.calls[0].url, 'http://other-town.test/v1/agent/status')
})

test('连接测试会区分失效令牌、跳转和返回普通 JSON 的错误地址', async (t) => {
  let response = () => new Response('脱敏测试 tok-1', { status: 401 })
  const m = loadModule({ routes: { 'GET /v1/agent/status': () => response() } })
  t.after(m.restore)
  const body = { baseUrl: 'http://town.test' }
  const rejected = await probe(m, body)
  assert.equal(rejected.ok, false)
  assert.match(rejected.message, /角色令牌无效/)
  assert.doesNotMatch(rejected.message, /tok-1/)
  response = () => new Response(null, { status: 302, headers: { Location: 'http://other-town.test/status' } })
  assert.match((await probe(m, body)).message, /镇服地址发生跳转/)
  response = () => new Response(JSON.stringify({ ok: true, data: { unrelated: true } }))
  assert.deepEqual(await probe(m, body), { ok: false, message: '此地址未返回镇服角色状态，请检查镇服地址' })
})

test('town_status 用当前角色令牌查 /v1/agent/status，在房时报房号与席别', async (t) => {
  const m = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, data: { actorId: 7, roomId: 2330, seatKind: 'observe' } },
    },
  })
  t.after(m.restore)
  const r = await m.tool('town_status').execute({})
  assert.equal(r.ok, true)
  assert.match(r.message, /房间 2330/)
  assert.match(r.message, /旁观席/)
  assert.equal(m.calls[0].path, '/v1/agent/status')
  assert.equal(m.calls[0].headers.authorization, 'Bearer tok-1')
})

test('town_enter 不传 roomId（自动分配）；已经在房时不再 PUT，也不重复入房', async (t) => {
  const inRoom = loadModule({
    routes: { 'GET /v1/agent/status': { ok: true, data: { roomId: 4005, seatKind: 'action' } } },
  })
  t.after(inRoom.restore)
  const r1 = await inRoom.tool('town_enter').execute({})
  assert.equal(r1.ok, true)
  assert.match(r1.message, /房间 4005/)
  assert.equal(inRoom.calls.length, 1, '已在房时只查 status，不该再 PUT /v1/agent/room')

  const fresh = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, data: { roomId: null } },
      'PUT /v1/agent/room': { ok: true, data: { roomId: 4006, seatKind: 'action', autoAssigned: true } },
    },
  })
  t.after(fresh.restore)
  const r2 = await fresh.tool('town_enter').execute({})
  assert.equal(r2.ok, true)
  assert.match(r2.message, /房间 4006/)
  const put = fresh.calls.find((c) => c.method === 'PUT' && c.path === '/v1/agent/room')
  assert.ok(put)
  assert.equal(put.body.roomId, undefined, '进镇必须靠镇服自动分配，不能自己挑房')
  assert.equal(put.body.seatKind, 'action')
})

test('town_look 只读同房快照，展示稳定标识、地图坐标与脚高，不冒用过期位置', async t => {
  const point = { x: 10, y: 1.3, z: 8, surface: 'iron' }
  const members = [
    { memberKind: 'actor', memberId: '12', nickname: '小白', seatKind: 'action', online: true, ts: 1, positionState: 'known', position: point },
    { memberKind: 'player', memberId: '12', nickname: '小白', seatKind: 'action', online: true, ts: 2, positionState: 'stale', position: point },
    { memberKind: 'actor', memberId: '5', online: false, positionState: 'known', position: point },
  ]
  const m = loadModule({ routes: { 'GET /v1/agent/room/snapshot': { ok: true, roomId: 4005, members, actionsEnabled: true } } })
  t.after(m.restore)
  const r = await m.tool('town_look').execute({})
  assert.equal(r.ok, true)
  assert.match(r.message, /3 人在场/)
  assert.match(r.message, /actor#12.*小白.*在线.*地图（10, 8）.*脚高 1.3.*iron/)
  assert.match(r.message, /player#12.*位置过期/)
  assert.deepEqual(r.data.members.map(m => m.position), [point, null, null])
  assert.deepEqual(m.calls.map(c => c.path), ['/v1/agent/room/snapshot'])
})

test('观察、抛竿与房间发言未进房时拒绝，不自动分配房间', async t => {
  const m = loadModule({ routes: {
    'GET /v1/agent/status': { ok: true, roomId: null },
    'GET /v1/agent/room/snapshot': { ok: false, message: '尚未入房' },
  } })
  t.after(m.restore)
  assert.equal((await m.tool('town_look').execute({})).ok, false)
  assert.equal((await m.tool('town_fishing').execute({ x: 1, y: 2 })).ok, false)
  assert.equal((await m.tool('town_say').execute({ text: '你好', channel: 'room' })).ok, false)
  assert.ok(m.calls.every(c => c.method === 'GET'))
})

test('兼容带 /v1 和反代路径的地址，HTTP 错误仍然返回失败', async (t) => {
  const m = loadModule({
    settings: { baseUrl: ' https://town.test/wudu/v1/ ' },
    routes: {
      'GET /wudu/v1/agent/status': () => new Response(JSON.stringify({ message: '镇服暂时不可用' }), { status: 503 }),
    },
  })
  t.after(m.restore)
  assert.deepEqual(await m.tool('town_status').execute({}), { ok: false, message: '镇服暂时不可用' })
  assert.equal(m.calls[0].url, 'https://town.test/wudu/v1/agent/status')
})

test('支持指定房间，显式入房回执没有 roomId 时沿用请求值', async (t) => {
  const m = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, roomId: null },
      'PUT /v1/agent/room': { ok: true, data: { reserved: true, seatKind: 'action' } },
    },
  })
  t.after(m.restore)
  const r = await m.tool('town_enter').execute({ roomId: 4005 })
  assert.equal(r.data.roomId, 4005)
  assert.deepEqual(m.calls[1].body, { roomId: 4005, seatKind: 'action' })
})

test('行动席提交走路任务，按回执区分在途与到达，查询和停止不会重发移动', async t => {
  const action = { actionId: 'act-1', kind: 'move', roomId: 4005 }
  const m = loadModule({
    routes: {
      'GET /v1/agent/room/snapshot': { ok: true, roomId: 4005, actionsEnabled: true, members: [] },
      'POST /v1/agent/actions': { ok: true, data: { ...action, status: 'moving', remaining: 9 } },
      'GET /v1/agent/actions/act-1': { ok: true, data: { ...action, status: 'arrived', remaining: 0 } },
      'POST /v1/agent/actions/current/stop': { ok: true, data: { ...action, status: 'cancelled' } },
      'DELETE /v1/agent/room': { ok: true },
    },
  })
  t.after(m.restore)
  const move = await m.tool('town_move').execute({ x: -15, y: 11, facing: 0.5, requestId: 'req-1' })
  assert.equal(move.data.status, 'moving')
  assert.match(move.message, /正在走.*act-1.*9 米/)
  assert.doesNotMatch(move.message, /已到达/)
  assert.deepEqual(m.calls[1].body, { kind: 'move', x: -15, y: 11, f: 0.5, requestId: 'req-1' })
  const status = await m.tool('town_action_status').execute({ actionId: 'act-1' })
  assert.match(status.message, /已到达/)
  assert.match((await m.tool('town_stop').execute({})).message, /已停止/)
  assert.equal((await m.tool('town_leave').execute({})).ok, true)
  assert.equal(m.calls.at(-1).method, 'DELETE')
  assert.equal(m.calls.filter(c => c.path === '/v1/agent/actions').length, 1)
})

test('旧镇服不支持动作时绝不回退到瞬移，未知路径不能作为 actionId', async t => {
  const m = loadModule({ routes: { 'GET /v1/agent/room/snapshot': { ok: true, roomId: 1, members: [] } } })
  t.after(m.restore)
  assert.match((await m.tool('town_move').execute({ placeId: 'wind-vane-square' })).message, /尚未启用/)
  assert.equal((await m.tool('town_stop').execute({ actionId: '../room' })).ok, false)
  assert.equal(m.calls.length, 1)
})

test('旁观席不会发送移动或抛竿请求，缺失坐标不会落到默认点', async (t) => {
  const m = loadModule({ routes: {
    'GET /v1/agent/status': { ok: true, roomId: 4005, seatKind: 'observe' },
    'GET /v1/agent/room/snapshot': { ok: true, roomId: 4005, seatKind: 'observe', actionsEnabled: true },
  } })
  t.after(m.restore)
  assert.equal((await m.tool('town_fishing').execute({ requestId: 'missing-coordinates' })).ok, false)
  assert.equal((await m.tool('town_fishing').execute({ x: 1 })).ok, false)
  assert.equal(m.calls.length, 0)
  assert.match((await m.tool('town_move').execute({ x: -15, y: 11 })).message, /旁观席/)
  assert.match((await m.tool('town_fishing').execute({ x: -15, y: 11 })).message, /旁观席/)
  assert.deepEqual(m.calls.map(c => c.method), ['GET', 'GET'])
})

test('town_say 默认走大厅；channel=room 时先确保在场再发房间频道', async (t) => {
  const world = loadModule({
    routes: { 'POST /v1/chat/send': { ok: true, data: { messageId: 900 } } },
  })
  t.after(world.restore)
  const w = await world.tool('town_say').execute({ text: 'hi' })
  assert.equal(w.ok, true)
  assert.match(w.message, /大厅/)
  assert.equal(world.calls[0].path, '/v1/chat/send')
  assert.equal(world.calls[0].body.channel, 'world')

  const room = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, data: { roomId: 4005, seatKind: 'action' } },
      'POST /v1/chat/send': { ok: true, data: { messageId: 901 } },
    },
  })
  t.after(room.restore)
  const rr = await room.tool('town_say').execute({ text: 'in room', channel: 'room' })
  assert.equal(rr.ok, true)
  assert.match(rr.message, /房间/)
  const send = room.calls.find((c) => c.path === '/v1/chat/send')
  assert.equal(send.body.channel, 'room')

  const empty = loadModule()
  t.after(empty.restore)
  const bad = await empty.tool('town_say').execute({ text: '   ' })
  assert.equal(bad.ok, false)
  assert.equal(empty.calls.length, 0)
})

test('抛竿透传坐标与幂等键，随后能等漂和提竿', async (t) => {
  const m = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, data: { roomId: 4007, seatKind: 'action' } },
      'POST /v1/agent/activity/fishing': { ok: true, data: { activityId: '3335', x: -15, y: 11, phase: 'waiting_bite' } },
      'GET /v1/agent/activity/fishing/status': { ok: true, data: { activityId: 3335, phase: 'hooking', progress: 0 } },
      'POST /v1/agent/activity/fishing/pull': { ok: true, data: { outcome: 'caught', fish: '青鳞', assetKey: 'green_scale' } },
    },
  })
  t.after(m.restore)
  assert.equal((await m.tool('town_enter').execute({})).ok, true)
  const r = await m.tool('town_fishing').execute({ requestId: 'smoke-1', x: -15, y: 11 })
  assert.equal(r.ok, true)
  assert.match(r.message, /已抛竿.*-15, 11.*3335/)
  const fish = m.calls.find((c) => c.path === '/v1/agent/activity/fishing')
  assert.deepEqual(fish.body, { requestId: 'smoke-1', x: -15, y: 11 })
  assert.deepEqual(m.calls.map((c) => `${c.method} ${c.path}`), [
    'GET /v1/agent/status',
    'GET /v1/agent/status',
    'POST /v1/agent/activity/fishing',
  ], '进镇必须在垂钓之前')
  assert.match((await m.tool('town_fish_status').execute({})).message, /已咬钩/)
  const caught = await m.tool('town_fish_pull').execute({})
  assert.match(caught.message, /青鳞/)
  assert.equal(caught.data.assetKey, 'green_scale')
})

test('镇服 ok:false 时把服务端说法原样透出（她照着念，不吞成未知错误）', async (t) => {
  const m = loadModule({
    routes: {
      'POST /v1/chat/send': { ok: false, error: 'NOT_IN_ROOM', message: '不在房间内，无法发送到房间频道' },
    },
  })
  t.after(m.restore)
  const r = await m.tool('town_say').execute({ text: 'x' })
  assert.equal(r.ok, false)
  assert.equal(r.message, '不在房间内，无法发送到房间频道')
})

test('镇服不可达时给的是「连不上」而不是抛异常', async (t) => {
  const m = loadModule()
  const prev = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:2567') }
  t.after(() => { globalThis.fetch = prev })
  const r = await m.tool('town_status').execute({})
  assert.equal(r.ok, false)
  assert.match(r.message, /连不上镇服/)
  assert.match(r.message, /ECONNREFUSED/)
})

test('同名和相同编号按种类区分，跟着我只读取主人显式绑定，跨房和过期目标不发动作', async t => {
  const actor = { memberKind: 'actor', memberId: '9', nickname: '同名', online: true, positionState: 'known', position: { x: 1, y: 2, z: 3 } }
  const snapshot = { roomId: 7, actorId: 1, seatKind: 'action', actionsEnabled: true, members: [
    actor, { ...actor, memberKind: 'player' }, { ...actor, memberKind: 'player', memberId: 'long-session-hash' },
    { ...actor, memberId: '10', positionState: 'stale' }, { ...actor, memberId: '11', online: false },
  ] }
  const settings = { ownerTarget: 'player#long-session-hash' }
  const routes = {
    'GET /v1/agent/room/snapshot': snapshot,
    'POST /v1/agent/actions': { ok: true, data: { actionId: 'follow', status: 'following' } },
  }
  const m = loadModule({ routes, settings, hub: { turnSendersAllOwner: () => true } })
  t.after(m.restore)
  const follow = m.tool('town_follow')
  for (const target of ['同名', 'actor#10', 'actor#11', 'actor#12', 'actor#1']) {
    assert.equal((await follow.execute({ target })).ok, false)
  }
  for (const args of [{ target: 'player#9' }, { target: 'actor#9' }, {}]) {
    assert.match((await follow.execute(args)).message, /正在跟随/)
  }
  const calls = m.calls.filter(c => c.method === 'POST')
  assert.deepEqual(calls.map(c => c.body.target), [
    { memberKind: 'player', memberId: '9' }, { memberKind: 'actor', memberId: '9' },
    { memberKind: 'player', memberId: 'long-session-hash' },
  ])
  const guest = loadModule({ routes, settings, level: 'social' })
  t.after(guest.restore)
  assert.equal((await guest.tool('town_follow').execute({})).ok, false)
  assert.equal(guest.calls.length, 0)
})

test('三维分层目标与一竿动作参数，网络超时后可用原编号查询并重试', async t => {
  let failed = false
  const m = loadModule({ routes: {
    'GET /v1/agent/room/snapshot': { ok: true, actionsEnabled: true, nearbyFishingVersion: 1, roomId: 1, members: [] },
    'POST /v1/agent/actions': ({ body }) => {
      if (!failed) { failed = true; throw new Error('timeout') }
      return { ok: true, data: { actionId: body.requestId, status: 'moving' } }
    },
    'GET /v1/agent/actions/current': { ok: true, data: { actionId: 'fish', status: 'completed', result: { outcome: 'escaped', reason: 'line_broke' } } },
  } })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  const r = await fish.execute({})
  assert.equal(r.ok, false)
  assert.ok(r.requestId)
  assert.match(r.message, /requestId=/)
  assert.equal((await fish.execute({ requestId: r.requestId })).data.actionId, r.requestId)
  assert.deepEqual(m.calls[1].body, { kind: 'fish_once', shoreMode: 'nearby', requestId: r.requestId })
  assert.deepEqual(m.calls[1].body, m.calls[3].body)
  assert.match((await m.tool('town_action_status').execute({})).message, /鱼线断了/)
  const coords = { x: 25.2, y: 21.515, height: 1.545, surface: 'iron', requestId: 'bridge' }
  await m.tool('town_move').execute(coords)
  assert.deepEqual(m.calls.at(-1).body, { kind: 'move', ...coords })
})

test('动作预检中切换角色或线路会终止本次调用，不把后续请求发给另一站', async t => {
  const m = loadModule({ routes: {
    'GET /v1/agent/room/snapshot': () => {
      m.saved.baseUrl = 'https://another.test'
      m.saved.credential = 'other-token'
      return { ok: true, roomId: 1, actionsEnabled: true, members: [] }
    },
  } })
  t.after(m.restore)
  const r = await m.tool('town_move').execute({ placeId: 'wind-vane-square' })
  assert.equal(r.ok, false)
  assert.match(r.message, /已更改/)
  assert.equal(m.calls.length, 1)
})

test('已撤销凭据中止观察与动作，不泄露令牌和服务端错误页', async t => {
  const m = loadModule({ routes: { 'GET /v1/agent/room/snapshot': () => new Response('tok-1', { status: 401 }) } })
  t.after(m.restore)
  const r = await m.tool('town_fish_once').execute({})
  assert.equal(r.ok, false)
  assert.match(r.message, /角色令牌无效/)
  assert.doesNotMatch(r.message, /tok-1/)
  assert.equal(m.calls.length, 1)
})

test('HTTP 一竿按原地、坐标、地标、玩家或主人五种意图找岸，跟随中不预先停下', async t => {
  const member = { memberKind: 'actor', memberId: '9', online: true, positionState: 'known', position: { x: 0, y: 1.5, z: -4 } }
  const snapshot = { roomId: 7, actorId: 1, actionsEnabled: true, nearbyFishingVersion: 1,
    members: [member, { ...member, memberKind: 'player', memberId: 'long-id' }] }
  let checks = 0
  const m = loadModule({
    settings: { ownerTarget: 'player#long-id' },
    hub: { turnSendersAllOwner: id => { checks++; return id === 's1' } },
    routes: {
      'GET /v1/agent/room/snapshot': snapshot,
      'POST /v1/agent/actions': ({ body }) => ({ ok: true, data: { actionId: body.requestId, status: body.kind === 'follow' ? 'following' : 'moving' } }),
    },
  })
  t.after(m.restore)
  assert.equal((await m.tool('town_look').execute({})).data.nearbyFishingVersion, 1)
  assert.equal((await m.tool('town_follow').execute({ target: 'actor#9' })).ok, true)
  const fish = m.tool('town_fish_once')
  for (const args of [
    { requestId: 'local' },
    { requestId: 'point', x: 0, y: -2, height: 0, surface: 'ground' },
    { requestId: 'place', placeId: 'spring-fishing-deck' },
    { requestId: 'member', target: 'actor#9' },
    { requestId: 'owner', nearOwner: true },
  ]) assert.equal((await fish.execute(args)).ok, true)
  const calls = m.calls.filter(c => c.method === 'POST')
  assert.equal(calls[0].body.kind, 'follow')
  assert.equal(checks, 1)
  const base = { kind: 'fish_once', shoreMode: 'nearby' }
  assert.deepEqual(calls.slice(1).map(c => c.body), [
    { ...base, requestId: 'local' },
    { ...base, requestId: 'point', x: 0, y: -2, height: 0, surface: 'ground' },
    { ...base, requestId: 'place', placeId: 'spring-fishing-deck' },
    { ...base, requestId: 'member', target: { memberKind: 'actor', memberId: '9' } },
    { ...base, requestId: 'owner', target: { memberKind: 'player', memberId: 'long-id' } },
  ])
})

test('HTTP 一竿不猜成员、拒绝组合目标和非主人借用绑定，不会回退为原地抛竿', async t => {
  const member = { memberKind: 'actor', memberId: '9', nickname: '同名', online: true, positionState: 'stale', position: { x: 1, y: 2, z: 3 } }
  const m = loadModule({
    settings: { ownerTarget: 'actor#9' },
    level: 'full', hub: { turnSendersAllOwner: () => false },
    routes: {
      'GET /v1/agent/room/snapshot': { roomId: 7, actorId: 1, actionsEnabled: true, nearbyFishingVersion: 1,
        members: [member, { ...member, memberId: '11', online: false, positionState: 'known' }] },
    },
  })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  for (const args of [
    { x: 0 }, { y: 2 }, { height: 1 }, { surface: 'ground' }, { placeId: '' }, { target: '' }, { target: null },
    { target: '同名' }, { nearOwner: true }, { nearOwner: 'true' },
    { x: 0, y: 2, target: 'actor#9' }, { x: 0, y: 2, placeId: 'a' }, { target: 'actor#9', placeId: 'a' },
    { nearOwner: true, target: 'actor#9' }, { nearOwner: true, placeId: 'a' }, { nearOwner: true, x: 0, y: 2 },
  ]) assert.equal((await fish.execute(args)).ok, false)
  assert.equal(m.calls.length, 0)
  for (const target of ['actor#9', 'actor#11', 'player#9']) {
    assert.equal((await fish.execute({ target })).code, 'TARGET_LOST')
  }
  assert.equal((await fish.execute({ target: 'actor#1' })).ok, false)
  assert.equal(m.calls.filter(c => c.method === 'POST').length, 0)
})

test('HTTP 旧站只放行明确地标，其他钓鱼意图提示升级且不发送动作', async t => {
  const m = loadModule({
    settings: { ownerTarget: 'actor#9' }, hub: { turnSendersAllOwner: () => true },
    routes: {
      'GET /v1/agent/room/snapshot': { roomId: 7, actionsEnabled: true, members: [] },
      'POST /v1/agent/actions': { ok: true, data: { actionId: 'a1', status: 'moving' } },
    },
  })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  for (const args of [{}, { x: 0, y: 2 }, { target: 'actor#9' }, { nearOwner: true }]) {
    assert.match((await fish.execute(args)).message, /升级镇服/)
  }
  assert.equal((await fish.execute({ placeId: 'spring-fishing-deck', requestId: 'old' })).ok, true)
  assert.deepEqual(m.calls.filter(c => c.method === 'POST').map(c => c.body), [
    { kind: 'fish_once', requestId: 'old', placeId: 'spring-fishing-deck' },
  ])
})

test('主人要求到身边钓时，未绑定或预检中解绑不会向镇服提交动作', async t => {
  const m = loadModule({
    hub: { turnSendersAllOwner: () => true },
    routes: {
      'GET /v1/agent/room/snapshot': () => {
        m.saved.ownerTarget = ''
        return { roomId: 7, actorId: 1, actionsEnabled: true, nearbyFishingVersion: 1,
          members: [{ memberKind: 'actor', memberId: '9', online: true, positionState: 'known', position: { x: 1, y: 1, z: 2 } }] }
      },
    },
  })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  assert.match((await fish.execute({ nearOwner: true })).message, /绑定/)
  assert.equal(m.calls.length, 0)
  m.saved.ownerTarget = 'actor#9'
  assert.match((await fish.execute({ nearOwner: true })).message, /已更改/)
  assert.equal(m.calls.length, 1)
})

test('近岸查找失败时解释无岸与无路，保留原跟随，不发停止或隐式重试', async t => {
  const errors = ['INVALID_SHORE', 'NO_PATH']
  const m = loadModule({
    routes: {
      'GET /v1/agent/room/snapshot': { roomId: 7, actionsEnabled: true, nearbyFishingVersion: 1, members: [] },
      'POST /v1/agent/actions': () => ({ ok: false, error: errors.shift() }),
      'GET /v1/agent/actions/old': { ok: true, data: { kind: 'follow', actionId: 'old', status: 'cancelled', reason: 'REPLACED_BY_FISHING' } },
      'GET /v1/agent/actions/new': { ok: true, data: { kind: 'fish_once', actionId: 'new', status: 'failed', reason: 'TARGET_LOST' } },
    },
  })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  const shore = await fish.execute({})
  assert.equal(shore.code, 'INVALID_SHORE')
  assert.match(shore.message, /同岸钓点/)
  const path = await fish.execute({ x: 0, y: 2 })
  assert.equal(path.code, 'NO_PATH')
  assert.match(path.message, /附近有岸.*通行的路线/)
  const status = m.tool('town_action_status')
  assert.match((await status.execute({ actionId: 'old' })).message, /跟随已切换为钓鱼/)
  assert.match((await status.execute({ actionId: 'new' })).message, /离开选定河岸/)
  assert.deepEqual(m.calls.filter(c => c.method === 'POST').map(c => c.path), ['/v1/agent/actions', '/v1/agent/actions'])
})
