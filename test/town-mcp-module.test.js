// 浮岛小镇（MCP）模块：最小 MCP 客户端与镇服 MCP 契约的对齐。
//
// 镇服的 MCP 是一个 POST /v1/mcp 单端点（Streamable HTTP），工具结果包在
// result.content[0].text 里还要再 parse 一次；这些环节出错时她看到的就是
// 「说不清自己在哪 / 发不出话」。这里用假 MCP server 把协议序列和措辞钉住：
// - 首次调用自动 initialize（协议版本、Authorization、Accept 头）；
// - 会话复用：第二次 tools/call 不再握手；断线后重置会话重连重试一次；
// - content[0].text 二次 parse，ok:false 的人话原样透出；
// - roomId/turnId 强转 number（镇服契约坑 C4/C5）。
import assert from 'node:assert/strict'
import test from 'node:test'

import townMcp from '../src/modules/town-mcp/index.js'

const silent = { debug() {}, info() {}, warn() {}, error() {} }

const jsonResponse = (obj, headers = {}) => new Response(JSON.stringify(obj), {
  status: 200,
  headers: { 'content-type': 'application/json', ...headers },
})

// 假镇服 MCP server：按 JSON-RPC method 路由；tools/call 的结果按镇服真实形状
// 包成 result.content[0].text（text 是一段 JSON 字符串）。记录每次请求。
// claim 是 REST 端点（POST /v1/agent/claim，非 JSON-RPC），用 opts.claim(body, calls) 单独路由。
function fakeMcp({ handlers = {}, sessionId = 'sess-1', rawToolsCall, claim } = {}) {
  const calls = []
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, headers: init.headers, body })
    if (String(url).includes('/v1/agent/claim')) {
      return claim ? claim(body, calls) : new Response(JSON.stringify({ ok: false, message: '假镇服没有 claim 端点' }), { status: 404 })
    }
    if (body.method === 'initialize') {
      return jsonResponse({
        jsonrpc: '2.0', id: body.id,
        result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'floating-isle-town', version: '0.18.0' } },
      }, { 'mcp-session-id': sessionId })
    }
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (body.method === 'tools/call') {
      if (rawToolsCall) return rawToolsCall(body, calls)
      const name = body.params?.name
      const h = handlers[name]
      if (!h) return jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: `假镇服没有工具 ${name}` } })
      const out = typeof h === 'function' ? h(body.params.arguments || {}) : h
      return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } })
    }
    return jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } })
  }
  return { calls, fetch }
}

function mcpOwnerIdentity(ownerAccount = '1') {
  return {
    owner: () => 'owner-p1',
    isOwner: (p) => p === 'owner-p1',
    lookup: (plat, acc) => (String(acc) === String(ownerAccount) ? 'owner-p1' : null),
    accountOn: (_p, _plat) => String(ownerAccount),
  }
}

function loadModule({ settings, mcp, core, mount } = {}) {
  const server = fakeMcp(mcp)
  const originalFetch = globalThis.fetch
  globalThis.fetch = server.fetch
  const builders = []
  const setConfigPatches = []
  townMcp.setup({
    settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', mcpPath: '/v1/mcp', ...settings }),
    tool: (builder) => { builders.push(builder) },
    setConfig: (patch) => { setConfigPatches.push(patch) },
    id: 'town-mcp',
    log: silent,
    core: core === undefined ? { identity: mcpOwnerIdentity() } : core,
    dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level: 'full', sessionId: 's1', ...mount })
  const tool = (name) => {
    const found = tools.find((t) => t.name === name)
    assert.ok(found, `缺少工具 ${name}`)
    return found
  }
  // town_claim 会经 api.setConfig 写 credential：把 patch 应用到一份样例配置上验效果
  const applySetConfig = (cfg) => setConfigPatches.reduce((acc, p) => (typeof p === 'function' ? p(acc) : { ...acc, ...p }), cfg)
  return {
    tools, tool, calls: server.calls, setConfigPatches, applySetConfig,
    restore: () => { globalThis.fetch = originalFetch },
  }
}

test('镇服 MCP 工具与共用动作齐备且符合命名规范', (t) => {
  const m = loadModule()
  t.after(m.restore)
  assert.deepEqual(m.tools.map((x) => x.name), [
    'town_list_rooms', 'town_auto_assign', 'town_join_room', 'town_leave_room', 'town_observe',
    'town_events', 'town_fishing', 'town_fishing_status', 'town_pull', 'town_journal', 'town_chat', 'town_next_turn',
    'town_request_turn', 'town_reply', 'town_call', 'town_move', 'town_follow', 'town_fish_once',
    'town_action_status', 'town_stop', 'town_world_travel', 'town_garden_inspect', 'town_garden_work', 'town_world_edit', 'town_ride', 'town_claim',
  ])
  for (const def of m.tools) {
    assert.match(def.name, /^[a-z][a-z0-9_]*$/)
    assert.equal(def.parameters.type, 'object')
    assert.equal(def.parameters.additionalProperties, false)
  }
})

test('MCP 缺地址时不提供工具，仅填地址时仅开放接入码兑换', t => {
  const m = loadModule({ settings: { baseUrl: '' } })
  t.after(m.restore)
  assert.deepEqual(m.tools, [])
  assert.equal(m.calls.length, 0)
  const m2 = loadModule({ settings: { credential: '' } })
  t.after(m2.restore)
  assert.deepEqual(m2.tools.map(t => t.name), ['town_claim'])
  assert.equal(m2.calls.length, 0)
})

test('enabled=false 或 system 会话时不给工具', (t) => {
  const build = (settings) => {
    const builders = []
    townMcp.setup({
      settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok', ...settings }),
      tool: (b) => builders.push(b), log: silent, core: {}, dsh: {},
    })
    return builders[0]
  }
  assert.deepEqual(build({ enabled: false })({ chat: { kind: 'private' }, level: 'full' }), [])
  assert.deepEqual(build({})({ chat: { kind: 'system' }, level: 'full' }), [])
})

test('首次调用先 initialize 再 tools/call；头里带令牌与 Accept，握手后带 mcp-session-id', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_observe: { roomId: 4005, members: [{ memberKind: 'actor', memberId: '5151', seatKind: 'action' }] } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_observe').execute({})
  assert.equal(r.ok, true)
  assert.match(r.message, /房间 4005/)
  assert.match(r.message, /actor#5151/)
  assert.deepEqual(m.calls.map((c) => c.body.method), ['initialize', 'notifications/initialized', 'tools/call'])
  const init = m.calls[0]
  assert.equal(init.body.params.protocolVersion, '2025-06-18')
  assert.equal(init.body.params.clientInfo.name, 'aurabot-town-mcp')
  assert.equal(init.headers.authorization, 'Bearer tok-1')
  assert.match(init.headers.accept, /application\/json/)
  assert.equal(init.headers['mcp-protocol-version'], undefined, 'initialize 请求本身不带协议版本头')
  const callReq = m.calls[2]
  assert.equal(callReq.body.params.name, 'town_observe')
  assert.equal(callReq.headers['mcp-session-id'], 'sess-1', '握手拿到的 session id 要带在后续请求上')
  assert.equal(callReq.headers['mcp-protocol-version'], '2025-06-18', '握手后的请求带协议版本头（向前兼容其它 MCP 服务端）')
})

test('第二次调用复用会话，不再 initialize', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_leave_room: { ok: true, data: {} } } },
  })
  t.after(m.restore)
  await m.tool('town_leave_room').execute({})
  await m.tool('town_leave_room').execute({})
  const methods = m.calls.map((c) => c.body.method)
  assert.equal(methods.filter((x) => x === 'initialize').length, 1, '只握手一次')
  assert.equal(methods.filter((x) => x === 'tools/call').length, 2)
})

test('工具结果二次 parse：auto_assign 的人话带房号与席别', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_auto_assign: { ok: true, data: { roomId: 3964, label: '频道1-房间145', seatKind: 'action', occupied: 1, capacity: 2 } } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_auto_assign').execute({ seatKind: 'action' })
  assert.equal(r.ok, true)
  assert.match(r.message, /频道1-房间145/)
  assert.match(r.message, /行动席/)
})

test('镇服 ok:false 时把服务端说法原样透出（不吞成未知错误）', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_chat: { ok: false, error: 'NOT_IN_ROOM', message: '不在房间内，无法发送到房间频道' } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_chat').execute({ content: 'x', channel: 'room' })
  assert.equal(r.ok, false)
  assert.equal(r.message, '不在房间内，无法发送到房间频道')
})

test('JSON-RPC error 响应摊平成带 code 的一句话', async (t) => {
  const m = loadModule({
    mcp: { rawToolsCall: (body) => jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: '回合不存在' } }) },
  })
  t.after(m.restore)
  const r = await m.tool('town_reply').execute({ turnId: 1459, text: 'hi' })
  assert.equal(r.ok, false)
  assert.match(r.message, /-32000/)
  assert.match(r.message, /回合不存在/)
})

test('SSE 响应也能吃：从 data: 行里找 JSON-RPC 响应', async (t) => {
  const m = loadModule({
    mcp: {
      rawToolsCall: (body) => new Response(
        `: ping\n\nevent: message\ndata: {"jsonrpc":"2.0","id":999,"result":{"content":[{"type":"text","text":"wrong id"}]}}\n\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { activityId: 1, phase: 'waiting_bite' } }) }] } })}\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    },
  })
  t.after(m.restore)
  const r = await m.tool('town_fishing').execute({ requestId: 's-1', x: 1, y: 2 })
  assert.equal(r.ok, true)
  assert.match(r.message, /活动 #1.*等鱼咬钩/)
})

test('断线重连：网络错误后重置会话、重新握手并成功', async (t) => {
  const server = fakeMcp({ handlers: { town_list_rooms: { ok: true, data: { rooms: [{ id: '4005', label: '频道1-房间145', occupied: 1, capacity: 2 }] } } } })
  const originalFetch = globalThis.fetch
  let broken = true
  globalThis.fetch = async (url, init) => {
    if (broken) { broken = false; throw new Error('connect ECONNREFUSED 127.0.0.1:2567') }
    return server.fetch(url, init)
  }
  t.after(() => { globalThis.fetch = originalFetch })
  const builders = []
  townMcp.setup({
    settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', mcpPath: '/v1/mcp' }),
    tool: (b) => builders.push(b), log: silent, core: {}, dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private' }, level: 'full' })
  const r = await tools.find((x) => x.name === 'town_list_rooms').execute({})
  assert.equal(r.ok, true)
  assert.match(r.message, /频道1-房间145/)
  assert.equal(server.calls[0].body.method, 'initialize', '重连后要重新握手')
})

test('连不上且重试仍失败：给「连不上」人话，不抛异常', async (t) => {
  const m = loadModule()
  const prev = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:2567') }
  t.after(() => { globalThis.fetch = prev })
  const r = await m.tool('town_list_rooms').execute({})
  assert.equal(r.ok, false)
  assert.match(r.message, /连不上镇服/)
  assert.match(r.message, /ECONNREFUSED/)
})

test('HTTP 401 给令牌相关的人话，且不重试', async (t) => {
  const m = loadModule()
  const prev = globalThis.fetch
  let hits = 0
  globalThis.fetch = async () => { hits++; return new Response('unauthorized', { status: 401 }) }
  t.after(() => { globalThis.fetch = prev })
  const r = await m.tool('town_list_rooms').execute({})
  assert.equal(r.ok, false)
  assert.match(r.message, /401/)
  assert.match(r.message, /令牌/)
  assert.equal(hits, 1, '令牌问题重试也不会好，不该重试')
})

test('roomId / turnId 强转 number（契约坑 C4/C5），非法输入给提示', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_join_room: { ok: true, data: { reserved: true, roomId: 2330, seatKind: 'action' } } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_join_room').execute({ roomId: '2330', seatKind: 'action' })
  assert.equal(r.ok, true)
  assert.match(r.message, /房间 2330/)
  const join = m.calls.find((c) => c.body.method === 'tools/call' && c.body.params.name === 'town_join_room')
  assert.equal(join.body.params.arguments.roomId, 2330)
  assert.equal(typeof join.body.params.arguments.roomId, 'number')

  const bad = await m.tool('town_join_room').execute({})
  assert.equal(bad.ok, false)
  assert.match(bad.message, /roomId/)
  assert.match(bad.message, /town_auto_assign/)
})

test('town_reply 的 turnId 同样强转 number，空 text 给提示', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_reply: { ok: true, data: { turnId: 1459, reply: {}, applied: true } } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_reply').execute({ turnId: '1459', text: '你好呀' })
  assert.equal(r.ok, true)
  assert.match(r.message, /1459/)
  const call = m.calls.find((c) => c.body.method === 'tools/call' && c.body.params.name === 'town_reply')
  assert.equal(call.body.params.arguments.turnId, 1459)
  assert.equal(typeof call.body.params.arguments.turnId, 'number')

  const empty = await m.tool('town_reply').execute({ turnId: 1, text: '   ' })
  assert.equal(empty.ok, false)
  assert.match(empty.message, /回复/)
})

test('town_next_turn 的 wait clamp 到 0~10 秒；没回合时给人话', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_next_turn: { ok: true, data: null } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_next_turn').execute({ wait: 25 })
  assert.equal(r.ok, true)
  assert.match(r.message, /没有轮到/)
  const call = m.calls.find((c) => c.body.method === 'tools/call' && c.body.params.name === 'town_next_turn')
  assert.equal(call.body.params.arguments.wait, 10, '镇服真长轮询能挂 25s，本端要 clamp')
})

test('town_call 透传镇服工具名与参数；非 town_ 开头拒绝', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_friend_list: { ok: true, data: { friends: [], incomingRequests: [] } } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_call').execute({ tool: 'town_friend_list', args: {} })
  assert.equal(r.ok, true)
  const call = m.calls.find((c) => c.body.method === 'tools/call' && c.body.params.name === 'town_friend_list')
  assert.ok(call, '应当按传入的名字透传给镇服')

  const bad = await m.tool('town_call').execute({ tool: 'bash', args: {} })
  assert.equal(bad.ok, false)
  assert.match(bad.message, /town_/)
  assert.equal(m.calls.filter((c) => c.body.params?.name === 'bash').length, 0)
})

test('town_chat 默认走大厅频道；空内容给提示且不发请求', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_chat: { ok: true, data: { messageId: 543, channel: 'world' } } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_chat').execute({ content: 'hello from MCP' })
  assert.equal(r.ok, true)
  assert.match(r.message, /大厅/)
  const call = m.calls.find((c) => c.body.params?.name === 'town_chat')
  assert.equal(call.body.params.arguments.channel, 'world')

  const empty = await m.tool('town_chat').execute({ content: '  ' })
  assert.equal(empty.ok, false)
  assert.equal(m.calls.filter((c) => c.body.params?.name === 'town_chat').length, 1, '空内容不该发出 tools/call')
})

test('并发调用只握手一次', async (t) => {
  const m = loadModule({ mcp: { handlers: { town_leave_room: { ok: true } } } })
  t.after(m.restore)
  const tool = m.tool('town_leave_room')
  const results = await Promise.all([tool.execute({}), tool.execute({}), tool.execute({})])
  for (const r of results) assert.equal(r.ok, true)
  const inits = m.calls.filter((c) => c.body.method === 'initialize')
  assert.equal(inits.length, 1, '并发下三个调用应共用同一次握手')
})

test('镇服返回 {ok:true} 无 data 字段时按无数据处理（不把信封当数据）', async (t) => {
  const m = loadModule({ mcp: { handlers: { town_leave_room: { ok: true }, town_group_list: { ok: true } } } })
  t.after(m.restore)
  const leave = await m.tool('town_leave_room').execute({})
  assert.equal(leave.ok, true)
  assert.equal(leave.message, '已离房')
  // 区分度断言：town_call 把 r.data 原样拼进 message——
  // 返回 null 是本用例期望；若 unfold 把整个信封当数据，这里会是 town_group_list：{"ok":true}
  const call = await m.tool('town_call').execute({ tool: 'town_group_list' })
  assert.equal(call.ok, true)
  assert.equal(call.message, 'town_group_list：null')
})

test('并发下迟到旧响应不把过期 sessionId 写回（代际校验）', async (t) => {
  const jsonResponse = (obj, headers = {}) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json', ...headers } })
  const originalFetch = globalThis.fetch
  const calls = []
  let releaseLate
  const lateGate = new Promise((resolve) => { releaseLate = resolve })
  let toolsCallSeq = 0
  const result = (body, data, headers = {}) => jsonResponse({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } }, headers)
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ method: body.method, name: body.params?.name, sid: init.headers['mcp-session-id'] })
    if (body.method === 'initialize') {
      const n = calls.filter((c) => c.method === 'initialize').length
      return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: {} } }, { 'mcp-session-id': `sess-gen${n}` })
    }
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
    toolsCallSeq++
    if (toolsCallSeq === 1) {
      // 请求①：立即 502（带毒 sessionId），触发 resetSession（代际 +1）与重连重试
      return new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain', 'mcp-session-id': 'sess-poison' } })
    }
    if (toolsCallSeq === 2) {
      // 请求②：旧代际（gen=0）在途，挂起；放行后返回带毒 sessionId 的成功响应
      await lateGate
      return result(body, { ok: true, data: {} }, { 'mcp-session-id': 'sess-poison' })
    }
    // 其余（两条重试）：新代际成功，带正确 sessionId
    return result(body, { ok: true, data: {} }, { 'mcp-session-id': 'sess-gen2' })
  }
  t.after(() => { globalThis.fetch = originalFetch })
  const builders = []
  townMcp.setup({
    settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', mcpPath: '/v1/mcp' }),
    tool: (b) => builders.push(b), log: silent, core: {}, dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private' }, level: 'full' })
  const leave = tools.find((x) => x.name === 'town_leave_room')
  const first = leave.execute({}) // 请求①：502 → reset → 重连
  const late = leave.execute({}) // 请求②：旧代际在途
  await first
  releaseLate()
  const lateResult = await late
  assert.equal(lateResult.ok, true)
  // 请求②迟到成功，但代际已变，毒 sessionId 不得写回；后续请求应带重连后的正确 sessionId
  const after = await leave.execute({})
  assert.equal(after.ok, true)
  const lastCall = calls[calls.length - 1]
  assert.notEqual(lastCall.sid, 'sess-poison', '过期 sessionId 不能被迟到响应写回')
  assert.equal(lastCall.sid, 'sess-gen2', '后续请求应带重连后的新 sessionId')
})

test('town_next_turn 返回认不出的形状时明确报错，不给「#undefined」', async (t) => {
  const m = loadModule({ mcp: { handlers: { town_next_turn: { ok: true, data: { foo: 'bar' } } } } })
  t.after(m.restore)
  const r = await m.tool('town_next_turn').execute({ wait: 0 })
  assert.equal(r.ok, false)
  assert.match(r.message, /认不出的回合数据/)
  assert.match(r.message, /foo/)
})

test('town_auto_assign 首次分配 data 为空时回退 observe 拿房号（真实联调坑）', async (t) => {
  const m = loadModule({
    mcp: {
      handlers: {
        town_auto_assign: { ok: true, data: null },
        town_observe: { roomId: 4094, members: [{ memberKind: 'actor', memberId: '4799', seatKind: 'action' }] },
      },
    },
  })
  t.after(m.restore)
  const r = await m.tool('town_auto_assign').execute({ seatKind: 'action' })
  assert.equal(r.ok, true)
  assert.match(r.message, /房间 4094/, '首次分配没回房间号时要用 town_observe 兜底')
  const seq = m.calls.filter((c) => c.body.method === 'tools/call').map((c) => c.body.params.name)
  assert.deepEqual(seq, ['town_auto_assign', 'town_observe'])
})

test('town_list_rooms 认 MCP 面字段名（actionSeats/InUse），也兼容 HTTP 面形状', async (t) => {
  const mcpShape = loadModule({
    mcp: { handlers: { town_list_rooms: { ok: true, data: { rooms: [{ id: '4094', sceneKind: 'explore', actionSeats: '2', observeSeats: '2', actionInUse: '1', observeInUse: '0' }] } } } },
  })
  t.after(mcpShape.restore)
  const r1 = await mcpShape.tool('town_list_rooms').execute({})
  assert.equal(r1.ok, true)
  assert.match(r1.message, /房间 4094：1\/4 人/, 'MCP 面字段要折算成总占用/总容量')

  const httpShape = loadModule({
    mcp: { handlers: { town_list_rooms: { ok: true, data: { rooms: [{ id: '4005', label: '频道1-房间145', occupied: 1, capacity: 2 }] } } } },
  })
  t.after(httpShape.restore)
  const r2 = await httpShape.tool('town_list_rooms').execute({})
  assert.equal(r2.ok, true)
  assert.match(r2.message, /频道1-房间145：1\/2 人/)
})

// ---- town_claim：自助接入（凭一次性接入码换长期令牌并写进自己的设置）----

const CLAIM_CODE = 'AQVTVD6P97DXRY3SS2FM0BS6'
const CLAIM_OK = { ok: true, data: { actorId: '4799', actorName: 'GodotSmokeFish', credentialId: 'cr-9', token: 'tok-claim-new' } }

test('town_claim 成功：令牌写进 credential 设置、重置会话、确认话术不含令牌明文', async (t) => {
  let claimHits = 0
  const m = loadModule({
    mcp: {
      handlers: { town_list_rooms: { ok: true, data: { rooms: [] } } },
      claim: (body) => {
        claimHits++
        assert.equal(body.code, CLAIM_CODE)
        return jsonResponse(CLAIM_OK)
      },
    },
  })
  t.after(m.restore)
  // 先建立 MCP 会话，claim 后它应当作废（重新握手）
  await m.tool('town_list_rooms').execute({})
  assert.equal(m.calls.filter((c) => c.body.method === 'initialize').length, 1)

  const r = await m.tool('town_claim').execute({ code: ` ${CLAIM_CODE} ` })
  assert.equal(r.ok, true)
  assert.match(r.message, /接入成功/)
  assert.match(r.message, /GodotSmokeFish/)
  assert.ok(!r.message.includes('tok-claim-new'), '确认消息里绝不能出现令牌明文')
  assert.equal(claimHits, 1)
  const claimReq = m.calls.find((c) => String(c.url).includes('/v1/agent/claim'))
  assert.ok(claimReq, '应当 POST 到 /v1/agent/claim')
  assert.equal(claimReq.headers.authorization, undefined, 'claim 免鉴权，不该带旧令牌头')
  assert.deepEqual(claimReq.body, { code: CLAIM_CODE })
  const next = m.applySetConfig({ ext: { 'town-mcp': { baseUrl: 'http://x' } } })
  assert.equal(next.ext['town-mcp'].credential, 'tok-claim-new', 'setConfig 应把新令牌写进本模块 credential')

  await m.tool('town_list_rooms').execute({})
  assert.equal(m.calls.filter((c) => c.body.method === 'initialize').length, 2, 'claim 后旧 MCP 会话要作废，下一次调用重新握手')
})

test('town_claim 码已用/失效：服务端说法透出，不写设置', async (t) => {
  const m = loadModule({
    mcp: { claim: () => jsonResponse({ ok: false, message: '接入码无效或已使用' }) },
  })
  t.after(m.restore)
  const r = await m.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(r.ok, false)
  assert.equal(r.message, '接入码无效或已使用')
  assert.equal(m.setConfigPatches.length, 0, '接入没成功不该动 credential')
})

test('town_claim 网络错给人话', async (t) => {
  const m = loadModule()
  const prev = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:2567') }
  t.after(() => { globalThis.fetch = prev })
  const r = await m.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(r.ok, false)
  assert.match(r.message, /连不上镇服/)
  assert.match(r.message, /ECONNREFUSED/)
  assert.equal(m.setConfigPatches.length, 0)
})

test('town_claim HTTP 5xx 给人话', async (t) => {
  const m = loadModule({ mcp: { claim: () => new Response('oops', { status: 500 }) } })
  t.after(m.restore)
  const r = await m.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(r.ok, false)
  assert.match(r.message, /HTTP 500/)
  assert.equal(m.setConfigPatches.length, 0)
})

test('town_claim 输入校验：非 24 位 / 含 Crockford 排除字母（大小写两侧）的码直接拒绝且不发请求', async (t) => {
  const m = loadModule()
  t.after(m.restore)
  for (const code of [
    '123', 'AQVTVD6P97DXRY3SS2FM0BS', 'AQVTVD6P97DXRY3SS2FM0BS6X', '含中文的接入码请重试哦',
    'aqvtvd6p97dxry3ss2fm0bso', 'iaqvtvd6p97dxry3ss2fm0b', 'AQVTVD6P97DXRY3SS2FM0BU6',
  ]) {
    const r = await m.tool('town_claim').execute({ code })
    assert.equal(r.ok, false, code)
    assert.match(r.message, /24 位/)
  }
  assert.equal(m.calls.length, 0, '输入校验不过不该发出任何请求')
})

test('town_claim 预检：非法地址时给人话，不发请求也不写设置', async (t) => {
  const m = loadModule({
    settings: { baseUrl: 'invalid' },
    mcp: { claim: () => jsonResponse(CLAIM_OK) },
  })
  t.after(m.restore)
  const r = await m.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(r.ok, false)
  assert.match(r.message, /镇服地址/)
  assert.match(r.message, /baseUrl/)
  assert.equal(m.calls.length, 0)
  assert.equal(m.setConfigPatches.length, 0)
})

test('town_claim 主人校验：非主人轮次拒绝且不发请求；主人轮次放行', async (t) => {
  const guest = loadModule({
    core: { hub: { turnSendersAllOwner: () => false } },
    mount: { level: 'social' },
    mcp: { claim: () => jsonResponse(CLAIM_OK) },
  })
  t.after(guest.restore)
  const r = await guest.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(r.ok, false)
  assert.match(r.message, /主人/)
  assert.equal(guest.calls.length, 0, '非主人轮次连 claim 请求都不该发')

  const owner = loadModule({
    core: { hub: { turnSendersAllOwner: () => true } },
    mount: { level: 'social' },
    mcp: { claim: () => jsonResponse(CLAIM_OK) },
  })
  t.after(owner.restore)
  const ok = await owner.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(ok.ok, true, '群聊里这一轮全是主人在说话，也放行')
})

test('MCP 钓鱼使用当前线路和水边坐标，旧空参数及透传调用不会默认下竿', async t => {
  const m = loadModule({ settings: { baseUrl: 'http://town.test/mount/v1/' }, mcp: { handlers: {
    town_fishing: { ok: true, data: { activityId: 12, phase: 'waiting_bite' } },
    town_fishing_status: { ok: true, data: { phase: 'hooking' } },
    town_pull: { ok: true, data: { outcome: 'caught', fish: '小银鱼' } },
  } } })
  t.after(m.restore)
  assert.match((await m.tool('town_fishing').execute({})).message, /合法钓点/)
  assert.equal((await m.tool('town_call').execute({ tool: 'town_fishing' })).ok, false)
  assert.equal(m.calls.length, 0)
  const cast = await m.tool('town_fishing').execute({ x: 0, y: 2, requestId: 'one' })
  assert.match(cast.message, /活动 #12.*等鱼咬钩/)
  assert.deepEqual(m.calls.at(-1).body.params.arguments, { x: 0, y: 2, requestId: 'one' })
  assert.match((await m.tool('town_fishing_status').execute({})).message, /已咬钩/)
  assert.match((await m.tool('town_pull').execute({})).message, /小银鱼/)
  assert.ok(m.calls.every(c => c.url === 'http://town.test/mount/v1/mcp'))
})

test('MCP 自动一竿断线重连复用原请求标识，手动提竿失败不盲重试', async t => {
  let sendCount = 0
  const m = loadModule({ mcp: { rawToolsCall: body => {
    const { name } = body.params
    if (name === 'town_pull' || (name === 'town_action' && ++sendCount === 1)) throw new Error('timeout')
    const data = name === 'town_observe'
      ? { roomId: 3, actionsEnabled: true, nearbyFishingVersion: 1, members: [] }
      : { actionId: 'one', status: 'fishing', phase: 'hooking', progress: 0.68 }
    return jsonResponse({ id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] } })
  } } })
  t.after(m.restore)
  const r = await m.tool('town_fish_once').execute({})
  assert.match(r.message, /提竿 68%/)
  const requests = m.calls.filter(c => c.body.params?.name === 'town_action')
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0].body.params.arguments, requests[1].body.params.arguments)
  assert.equal(requests[0].body.params.arguments.requestId, r.requestId)
  assert.equal((await m.tool('town_pull').execute({})).ok, false)
  assert.equal(m.calls.filter(c => c.body.params?.name === 'town_pull').length, 1)
})

test('MCP 一竿与 HTTP 同样区分附近、主人和地标，旧站仅保留显式地标', async t => {
  const member = { memberKind: 'actor', memberId: '9', positionState: 'known', online: true, position: { x: 0, y: 0, z: 2 } }
  const snapshot = { roomId: 1, actorId: 2, members: [member], actionsEnabled: true, nearbyFishingVersion: 1 }
  let owner = false
  const m = loadModule({
    settings: { ownerTarget: 'actor#9' },
    core: { hub: { turnSendersAllOwner: () => owner } },
    mcp: { handlers: {
      town_observe: { ok: true, data: snapshot },
      town_action: { ok: true, data: { actionId: 'a1', status: 'fishing', phase: 'waiting_bite' } },
    } },
  })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  assert.equal((await fish.execute({ nearOwner: true })).ok, false)
  assert.equal(m.calls.length, 0)
  owner = true
  assert.equal((await m.tool('town_observe').execute({})).data.nearbyFishingVersion, 1)
  assert.equal((await fish.execute({ requestId: 'local' })).ok, true)
  assert.equal((await fish.execute({ requestId: 'owner', nearOwner: true })).ok, true)
  assert.equal((await fish.execute({ requestId: 'place', placeId: 'spring-fishing-deck' })).ok, true)
  assert.equal((await fish.execute({ requestId: 'point', x: 0, y: 2, height: 0, surface: 'ground' })).ok, true)
  delete snapshot.nearbyFishingVersion
  assert.match((await fish.execute({})).message, /升级镇服/)
  assert.match((await fish.execute({ target: 'actor#9' })).message, /升级镇服/)
  assert.equal((await fish.execute({ requestId: 'old', placeId: 'spring-fishing-deck' })).ok, true)
  assert.deepEqual(m.calls.filter(c => c.body.params?.name === 'town_action').map(c => c.body.params.arguments), [
    { kind: 'fish_once', requestId: 'local', shoreMode: 'nearby' },
    { kind: 'fish_once', requestId: 'owner', shoreMode: 'nearby', target: { memberKind: 'actor', memberId: '9' } },
    { kind: 'fish_once', requestId: 'place', shoreMode: 'nearby', placeId: 'spring-fishing-deck' },
    { kind: 'fish_once', requestId: 'point', shoreMode: 'nearby', x: 0, y: 2, height: 0, surface: 'ground' },
    { kind: 'fish_once', requestId: 'old', placeId: 'spring-fishing-deck' },
  ])
})

test('MCP P1 世界切换与庭院工具通路、拦阻 town_call 及跨平台主人校验', async (t) => {
  let owner = false
  let verifyCalls = 0
  const m = loadModule({
    core: {
      hub: { turnSendersAllOwner: () => owner },
      verifyWuduToolScope: async () => { verifyCalls++; return true },
    },
    mount: { chat: { kind: 'group', chatId: 'qq:group:99' }, level: 'limited', sessionId: 's-mcp' },
    mcp: {
      handlers: {
        town_observe: { ok: true, data: { roomId: 12, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, worldAgentVersion: 1, members: [] } },
        town_world_travel: (args) => args.mode === 'invite'
          ? { ok: true, data: { sent: true, roomId: 12, guestActorId: args.guestActorId } }
          : { ok: true, data: { mode: args.mode, roomId: 12, garden: args.mode !== 'return' } },
        town_garden_inspect: { ok: true, data: { actorId: '2', roomId: 12, inGarden: true, invites: [] } },
        town_garden_work: (args) => ({ ok: true, data: { actionId: 'mcp-g1', kind: 'garden_act', status: 'moving', position: { x: 72, y: 1.87, z: 32 }, remaining: 1.5, op: args.op } }),
        town_world_edit: (args) => ({ ok: true, data: { actionId: 'mcp-w1', kind: 'world_edit', status: 'completed', position: { x: -10, y: 0, z: -5 }, result: { op: args.op, world: { revision: 2 } } } }),
      },
    },
  })
  t.after(m.restore)

  assert.equal((await m.tool('town_call').execute({ tool: 'town_world_travel' })).ok, false)
  assert.equal((await m.tool('town_call').execute({ tool: 'town_garden_work' })).ok, false)
  assert.equal((await m.tool('town_call').execute({ tool: 'town_world_edit' })).ok, false)
  assert.equal((await m.tool('town_world_travel').execute({ mode: 'open' })).ok, false)
  assert.equal((await m.tool('town_world_edit').execute({ op: 'roof', roof: 'slate' })).ok, false)
  assert.equal(m.calls.length, 0)

  owner = true
  const travel = await m.tool('town_world_travel').execute({ mode: 'open' })
  assert.equal(travel.ok, true)
  assert.match(travel.message, /私人世界.*12/)
  const inspect = await m.tool('town_garden_inspect').execute({ scope: 'invites' })
  assert.equal(inspect.ok, true)
  const work = await m.tool('town_garden_work').execute({ op: 'deposit', catchId: '77', requestId: 'mcp-dep-1' })
  assert.equal(work.ok, true)
  const wEdit = await m.tool('town_world_edit').execute({ op: 'assign', itemId: 5, residentActorId: '', requestId: 'mcp-clr-1' })
  assert.equal(wEdit.ok, true)
  assert.match(wEdit.message, /安排住民.*布置版本 v2/)
  assert.equal(m.calls.find(c => c.body.params?.name === 'town_world_edit').body.params.arguments.residentActorId, null)
  assert.equal(verifyCalls, 0, 'QQ 群经 MCP 调庭院工具不应走雾都作用域校验')
})

test('MCP [缺陷#4 回归] 仅 level=full 但缺失主人证明时拒绝 town_claim 与高权工具', async (t) => {
  const m = loadModule({
    core: {},
    mount: { chat: { kind: 'private', chatId: 'qq:private:stranger' }, level: 'full', sessionId: 's-no-owner' },
    mcp: { claim: () => jsonResponse(CLAIM_OK), handlers: { town_world_travel: { ok: true, data: {} } } },
  })
  t.after(m.restore)
  const claimRes = await m.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(claimRes.ok, false)
  assert.match(claimRes.message, /主人/)
  const travelRes = await m.tool('town_world_travel').execute({ mode: 'open' })
  assert.equal(travelRes.ok, false)
  assert.equal(m.calls.length, 0)
})

test('MCP P3 town_ride 透传、town_call 拦阻与错误映射', async (t) => {
  let owner = false
  let observeOk = { ok: true, data: { roomId: 12, actorId: 2, seatKind: 'action', actionsEnabled: true, rideSyncVersion: 1, rideAgentVersion: 1, rideSeq: 2, rides: [], members: [] } }
  const m = loadModule({
    core: { hub: { turnSendersAllOwner: () => owner } },
    mount: { chat: { kind: 'group', chatId: 'qq:group:99' }, level: 'limited', sessionId: 's-mcp-ride' },
    mcp: {
      handlers: {
        town_observe: () => observeOk,
        town_ride: (args) => {
          if (args.action === 'sit' && args.vehicle === 'coach') {
            return { ok: false, code: 'RIDE_POSE_UNSUPPORTED', message: 'RIDE_POSE_UNSUPPORTED' }
          }
          return {
            ok: true,
            data: {
              actionId: 'mcp-r1',
              kind: args.action === 'leave' ? 'dismount' : 'ride',
              status: 'completed',
              position: { x: -19.6, y: 1.16, z: -3.8 },
              result: { action: args.action, vehicle: args.vehicle },
            },
          }
        },
      },
    },
  })
  t.after(m.restore)

  assert.equal((await m.tool('town_call').execute({ tool: 'town_ride' })).ok, false)
  assert.equal((await m.tool('town_ride').execute({ action: 'sit', vehicle: 'bike' })).ok, false)
  assert.equal(m.calls.length, 0)

  owner = true
  const sat = await m.tool('town_ride').execute({ action: 'sit', vehicle: 'bike', requestId: 'mcp-bike-1' })
  assert.equal(sat.ok, true)
  assert.match(sat.message, /已坐上单车/)

  const unsup = await m.tool('town_ride').execute({ action: 'sit', vehicle: 'coach', requestId: 'mcp-bad-skin' })
  assert.equal(unsup.ok, false)
  assert.match(unsup.message, /暂时没有坐姿/)

  const left = await m.tool('town_ride').execute({ action: 'leave', requestId: 'mcp-leave-1' })
  assert.equal(left.ok, true)
  assert.match(left.message, /已下车/)

  observeOk = { ok: true, data: { ...observeOk.data, rideAgentVersion: undefined } }
  assert.match((await m.tool('town_ride').execute({ action: 'sit', vehicle: 'bike' })).message, /升级镇服/)
})
