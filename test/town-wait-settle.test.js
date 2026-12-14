import assert from 'node:assert/strict'
import test from 'node:test'

import townFish from '../src/modules/town-fish/index.js'
import townMcp from '../src/modules/town-mcp/index.js'
import { _setStatusClockForTest, _setWaitConfigForTest } from '../src/modules/town-fish/actions.js'

const silent = { debug() {}, info() {}, warn() {}, error() {} }

function ownerIdentity(ownerAccount = '1') {
  return {
    owner: () => 'owner-p1',
    isOwner: (p) => p === 'owner-p1',
    lookup: (_plat, acc) => (String(acc) === String(ownerAccount) ? 'owner-p1' : null),
    accountOn: () => String(ownerAccount),
  }
}

function setupHttp({ settings, config, routes = {}, hub } = {}) {
  const calls = []
  const disposeCbs = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase()
    const { pathname, search } = new URL(url)
    const path = pathname + search
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method, path, body, signal: init.signal })
    const key = `${method} ${pathname}`
    const handler = routes[key] || routes[`${method} ${pathname}/*`]
    if (!handler) {
      return new Response(JSON.stringify({ ok: false, error: 'NOT_FOUND', message: `未配置 ${key}` }), { status: 404 })
    }
    const out = typeof handler === 'function' ? await handler({ method, path, body, signal: init.signal }) : handler
    if (out instanceof Response) return out
    return new Response(JSON.stringify({ code: 'OK', msg: 'success', ...out }), { status: 200 })
  }
  const saved = { enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', seatKind: 'action', ...settings }
  const builders = []
  townFish.setup({
    settings: () => saved,
    config: config ? () => config() : () => ({ modules: { 'town-fish': { enabled: true }, 'town-mcp': { enabled: true } }, ext: { 'town-fish': saved, 'town-mcp': {} } }),
    saveSettings: (patch) => Object.assign(saved, patch),
    onDispose: (cb) => disposeCbs.push(cb),
    tool: (b) => builders.push(b),
    route() {},
    log: silent,
    core: { hub: hub || { turnSendersAllOwner: () => true }, identity: ownerIdentity(), http: { body: async r => r.body } },
    dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level: 'full', sessionId: 's1' })
  const tool = (name) => {
    const found = tools.find((x) => x.name === name)
    assert.ok(found, `缺少工具 ${name}`)
    return found
  }
  return {
    tool,
    tools,
    calls,
    saved,
    dispose: () => { for (const cb of disposeCbs) cb() },
    restore: () => { globalThis.fetch = originalFetch },
  }
}

function setupMcp({ settings, handlers = {}, rawToolsCall, hub } = {}) {
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const body = JSON.parse(init.body)
    calls.push({ url, body, signal: init.signal })
    if (body.method === 'initialize') {
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'town', version: '1.0' } },
      }), { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-wait' } })
    }
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (body.method === 'tools/call') {
      if (rawToolsCall) return await rawToolsCall(body, init)
      const name = body.params?.name
      const h = handlers[name]
      if (!h) {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: `未知工具 ${name}` } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      const out = typeof h === 'function' ? await h(body.params.arguments || {}, init) : h
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: { content: [{ type: 'text', text: JSON.stringify(out) }] },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const saved = { enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', mcpPath: '/v1/mcp', ...settings }
  const builders = []
  townMcp.setup({
    settings: () => saved,
    config: () => ({ modules: { 'town-fish': { enabled: true }, 'town-mcp': { enabled: true } }, ext: { 'town-fish': {}, 'town-mcp': saved } }),
    tool: (b) => builders.push(b),
    setConfig() {},
    id: 'town-mcp',
    log: silent,
    core: { hub: hub || { turnSendersAllOwner: () => true }, identity: ownerIdentity() },
    dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level: 'full', sessionId: 's-mcp' })
  const tool = (name) => {
    const found = tools.find((x) => x.name === name)
    assert.ok(found, `缺少 MCP 工具 ${name}`)
    return found
  }
  return {
    tool,
    tools,
    calls,
    saved,
    restore: () => { globalThis.fetch = originalFetch },
  }
}

test('HTTP 短等待正常结算：garden_work / world_edit / ride / 短距 move 在单轮内轮询直至终态且只提交一次', async (t) => {
  _setWaitConfigForTest({ backoffMs: [10, 15, 20], singleBudgetMs: 300, perRequestTimeoutMs: 80, minPollRemainingMs: 10 })
  t.after(() => _setWaitConfigForTest(null))

  let pollGarden = 0
  let pollEdit = 0
  let pollRide = 0
  let pollMove = 0
  const m = setupHttp({
    routes: {
      'GET /v1/agent/room/snapshot': {
        ok: true,
        roomId: 9,
        actorId: 2,
        seatKind: 'action',
        garden: true,
        actionsEnabled: true,
        gardenAgentVersion: 1,
        worldAgentVersion: 1,
        rideAgentVersion: 1,
        members: [],
      },
      'POST /v1/agent/actions': ({ body }) => {
        if (body.kind === 'garden_act') {
          return { ok: true, data: { actionId: 'ga-1', kind: 'garden_act', status: 'moving', remaining: 4, position: { x: 64, y: 1.8, z: 30 } } }
        }
        if (body.kind === 'world_edit') {
          return { ok: true, data: { actionId: 'we-1', kind: 'world_edit', status: 'moving', remaining: 5, position: { x: 62, y: 1.8, z: 28 } } }
        }
        if (body.kind === 'ride') {
          return { ok: true, data: { actionId: 'rd-1', kind: 'ride', status: 'moving', remaining: 8, position: { x: -16, y: 1.1, z: -4 } } }
        }
        return { ok: true, data: { actionId: 'mv-short', kind: 'move', status: 'moving', remaining: 9, position: { x: 1, y: 0, z: 2 } } }
      },
      'GET /v1/agent/actions/ga-1': () => {
        pollGarden++
        if (pollGarden === 1) return { ok: true, data: { actionId: 'ga-1', kind: 'garden_act', status: 'moving', remaining: 1.2, position: { x: 68, y: 1.8, z: 31 } } }
        return { ok: true, data: { actionId: 'ga-1', kind: 'garden_act', status: 'completed', remaining: 0, position: { x: 70, y: 1.8, z: 32 }, result: { op: 'harvest', crop: 'radish' } } }
      },
      'GET /v1/agent/actions/we-1': () => {
        pollEdit++
        return { ok: true, data: { actionId: 'we-1', kind: 'world_edit', status: 'completed', remaining: 0, position: { x: 60, y: 1.8, z: 26 }, result: { op: 'build', world: { revision: 7 } } } }
      },
      'GET /v1/agent/actions/rd-1': () => {
        pollRide++
        return { ok: true, data: { actionId: 'rd-1', kind: 'ride', status: 'completed', remaining: 0, position: { x: -19, y: 1.1, z: -4 }, result: { action: 'sit', vehicle: 'bike' } } }
      },
      'GET /v1/agent/actions/mv-short': () => {
        pollMove++
        return { ok: true, data: { actionId: 'mv-short', kind: 'move', status: 'arrived', remaining: 0, position: { x: 5, y: 0, z: 6 } } }
      },
    },
  })
  t.after(m.restore)

  const gw = await m.tool('town_garden_work').execute({ op: 'harvest', slot: 0, requestId: 'req-gw' })
  assert.equal(gw.ok, true)
  assert.equal(gw.data.status, 'completed')
  assert.equal(gw.waitEnded, undefined)
  assert.match(gw.message, /已完成「收获」（红白萝卜）/)
  assert.equal(pollGarden, 2)

  const we = await m.tool('town_world_edit').execute({ op: 'build', kind: 'bench', requestId: 'req-we' })
  assert.equal(we.ok, true)
  assert.equal(we.data.status, 'completed')
  assert.match(we.message, /布置版本 v7/)
  assert.equal(pollEdit, 1)

  const rd = await m.tool('town_ride').execute({ action: 'sit', vehicle: 'bike', requestId: 'req-rd' })
  assert.equal(rd.ok, true)
  assert.match(rd.message, /已坐上单车/)
  assert.equal(pollRide, 1)

  const mv = await m.tool('town_move').execute({ x: 5, y: 6, requestId: 'req-mv' })
  assert.equal(mv.ok, true)
  assert.equal(mv.data.status, 'arrived')
  assert.match(mv.message, /已到达/)
  assert.equal(pollMove, 1)

  assert.equal(m.calls.filter(c => c.method === 'POST' && c.path === '/v1/agent/actions').length, 4)
})

test('MCP 短等待正常结算：town_garden_work 与短距 town_move 经 town_action(status) 收敛', async (t) => {
  _setWaitConfigForTest({ backoffMs: [10, 15], singleBudgetMs: 250, perRequestTimeoutMs: 80, minPollRemainingMs: 10 })
  t.after(() => _setWaitConfigForTest(null))

  let statusCalls = 0
  const m = setupMcp({
    handlers: {
      town_observe: { ok: true, data: { roomId: 12, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, members: [] } },
      town_garden_work: () => ({ ok: true, data: { actionId: 'mcp-g1', kind: 'garden_act', status: 'moving', remaining: 3, position: { x: 70, y: 1.8, z: 30 } } }),
      town_action: (args) => {
        if (args.kind === 'move') return { ok: true, data: { actionId: 'mcp-m1', kind: 'move', status: 'moving', remaining: 7, position: { x: 1, y: 0, z: 1 } } }
        statusCalls++
        if (args.actionId === 'mcp-g1') {
          return { ok: true, data: { actionId: 'mcp-g1', kind: 'garden_act', status: 'completed', remaining: 0, position: { x: 72, y: 1.8, z: 31 }, result: { op: 'water' } } }
        }
        return { ok: true, data: { actionId: 'mcp-m1', kind: 'move', status: 'arrived', remaining: 0, position: { x: 6, y: 0, z: 6 } } }
      },
    },
  })
  t.after(m.restore)

  const gw = await m.tool('town_garden_work').execute({ op: 'water', slot: 1, requestId: 'mcp-gw-1' })
  assert.equal(gw.ok, true)
  assert.equal(gw.data.status, 'completed')
  assert.match(gw.message, /已完成「浇水」/)

  const mv = await m.tool('town_move').execute({ x: 6, y: 6, requestId: 'mcp-mv-1' })
  assert.equal(mv.ok, true)
  assert.equal(mv.data.status, 'arrived')
  assert.equal(statusCalls, 2)
})

test('长距 town_move、town_follow 与 town_fish_once 不触发短等待，立即返回', async (t) => {
  _setWaitConfigForTest({ backoffMs: [10], singleBudgetMs: 200, shortMoveMaxMeters: 50 })
  t.after(() => _setWaitConfigForTest(null))

  let statusHits = 0
  const m = setupHttp({
    routes: {
      'GET /v1/agent/room/snapshot': {
        ok: true,
        roomId: 1,
        actorId: 2,
        seatKind: 'action',
        actionsEnabled: true,
        nearbyFishingVersion: 1,
        members: [{ memberKind: 'actor', memberId: '9', online: true, positionState: 'known', position: { x: 10, y: 0, z: 10 } }],
      },
      'POST /v1/agent/actions': ({ body }) => ({
        ok: true,
        data: {
          actionId: `${body.kind}-long`,
          kind: body.kind,
          status: body.kind === 'follow' ? 'following' : 'moving',
          remaining: 75,
          position: { x: 0, y: 0, z: 0 },
        },
      }),
      'GET /v1/agent/actions/*': () => { statusHits++; return { ok: true, data: { actionId: 'x', status: 'arrived' } } },
    },
  })
  t.after(m.restore)

  const mv = await m.tool('town_move').execute({ x: 60, y: 40, requestId: 'long-mv' })
  assert.equal(mv.data.status, 'moving')
  const fl = await m.tool('town_follow').execute({ target: 'actor#9', requestId: 'fl-1' })
  assert.equal(fl.data.status, 'following')
  const fs = await m.tool('town_fish_once').execute({ requestId: 'fs-1' })
  assert.equal(fs.data.status, 'moving')
  assert.equal(statusHits, 0)
})

test('退避定时器等待中取消：立即退出、零后续轮询、不自动 stop，保留 actionId 与 requestId', async (t) => {
  _setWaitConfigForTest({ backoffMs: [400], singleBudgetMs: 1000, perRequestTimeoutMs: 300, minPollRemainingMs: 10 })
  t.after(() => _setWaitConfigForTest(null))

  let statusPolls = 0
  let stopCalls = 0
  const ac = new AbortController()
  const m = setupHttp({
    routes: {
      'GET /v1/agent/room/snapshot': {
        ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, members: [],
      },
      'POST /v1/agent/actions': {
        ok: true,
        data: { actionId: 'act-sleep-abort', kind: 'garden_act', status: 'moving', remaining: 5, position: { x: 64, y: 1.8, z: 30 } },
      },
      'GET /v1/agent/actions/act-sleep-abort': () => {
        statusPolls++
        return { ok: true, data: { actionId: 'act-sleep-abort', kind: 'garden_act', status: 'completed' } }
      },
      'POST /v1/agent/actions/act-sleep-abort/stop': () => {
        stopCalls++
        return { ok: true, data: { actionId: 'act-sleep-abort', status: 'cancelled' } }
      },
    },
  })
  t.after(m.restore)

  const t0 = Date.now()
  const abortTimer = setTimeout(() => ac.abort(), 30)
  t.after(() => clearTimeout(abortTimer))

  const res = await m.tool('town_garden_work').execute({ op: 'till', slot: 0, requestId: 'req-sleep-abort' }, { signal: ac.signal })
  const elapsed = Date.now() - t0
  assert.ok(elapsed < 220, `取消等待应立即结算，实际耗时 ${elapsed}ms`)
  assert.equal(res.waitEnded, 'aborted')
  assert.equal(res.requestId, 'req-sleep-abort')
  assert.equal(res.actionId, 'act-sleep-abort')
  assert.match(res.message, /等待已取消.*town_stop.*act-sleep-abort.*req-sleep-abort/)
  assert.equal(statusPolls, 0)
  assert.equal(stopCalls, 0)
})

test('HTTP 与 MCP 状态请求进行中取消：在途 fetch 随 signal 立刻中止，MCP 不重连重试', async (t) => {
  _setWaitConfigForTest({ backoffMs: [10, 50], singleBudgetMs: 1000, perRequestTimeoutMs: 500, minPollRemainingMs: 10 })
  t.after(() => _setWaitConfigForTest(null))

  // 1) HTTP 在途取消
  const acHttp = new AbortController()
  let httpPollSignals = []
  const mHttp = setupHttp({
    routes: {
      'GET /v1/agent/room/snapshot': {
        ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, members: [],
      },
      'POST /v1/agent/actions': {
        ok: true,
        data: { actionId: 'act-http-inflight', kind: 'garden_act', status: 'moving', remaining: 5, position: { x: 64, y: 1.8, z: 30 } },
      },
      'GET /v1/agent/actions/act-http-inflight': ({ signal }) => new Promise((_resolve, reject) => {
        httpPollSignals.push(signal)
        assert.ok(signal)
        if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'))
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
        queueMicrotask(() => acHttp.abort())
      }),
    },
  })
  const httpRes = await mHttp.tool('town_garden_work').execute({ op: 'till', slot: 0, requestId: 'req-http-inflight' }, { signal: acHttp.signal })
  mHttp.restore()
  assert.equal(httpRes.waitEnded, 'aborted')
  assert.equal(httpRes.requestId, 'req-http-inflight')
  assert.equal(httpRes.actionId, 'act-http-inflight')
  assert.equal(httpPollSignals.length, 1)
  assert.equal(httpPollSignals[0].aborted, true)

  // 2) MCP 在途取消（确保不触发 resetSession 重连重试）
  const acMcp = new AbortController()
  let mcpStatusCalls = 0
  let mcpInitCalls = 0
  const mMcp = setupMcp({
    rawToolsCall: (body, init) => {
      const name = body.params?.name
      if (name === 'town_observe') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { roomId: 12, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, members: [] } }) }] },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (name === 'town_garden_work') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { actionId: 'act-mcp-inflight', kind: 'garden_act', status: 'moving', remaining: 5 } }) }] },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      mcpStatusCalls++
      return new Promise((_resolve, reject) => {
        const sig = init.signal
        sig.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
        queueMicrotask(() => acMcp.abort())
      })
    },
  })
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const parsed = JSON.parse(init.body)
    if (parsed.method === 'initialize') mcpInitCalls++
    return origFetch(url, init)
  }
  const mcpRes = await mMcp.tool('town_garden_work').execute({ op: 'till', slot: 0, requestId: 'req-mcp-inflight' }, { signal: acMcp.signal })
  mMcp.restore()
  assert.equal(mcpRes.waitEnded, 'aborted')
  assert.equal(mcpRes.requestId, 'req-mcp-inflight')
  assert.equal(mcpRes.actionId, 'act-mcp-inflight')
  assert.equal(mcpStatusCalls, 1, '取消后绝不能再次重试状态查询')
  assert.equal(mcpInitCalls, 1, '取消后绝不能重置并重新握手')
})

test('等待期间切传输/改设置/模块停用：复用 connection.active() 立刻终止轮询', async (t) => {
  _setWaitConfigForTest({ backoffMs: [15, 25, 35], singleBudgetMs: 600, perRequestTimeoutMs: 100, minPollRemainingMs: 10 })
  t.after(() => _setWaitConfigForTest(null))

  // 1) 运行中从 HTTP 切换 route='mcp'
  let polls1 = 0
  const mSwitch = setupHttp({
    routes: {
      'GET /v1/agent/room/snapshot': { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, members: [] },
      'POST /v1/agent/actions': { ok: true, data: { actionId: 'act-sw-1', kind: 'garden_act', status: 'moving', remaining: 5 } },
      'GET /v1/agent/actions/act-sw-1': () => {
        polls1++
        mSwitch.saved.route = 'mcp'
        return { ok: true, data: { actionId: 'act-sw-1', kind: 'garden_act', status: 'moving', remaining: 4 } }
      },
    },
  })
  const rSwitch = await mSwitch.tool('town_garden_work').execute({ op: 'water', slot: 0, requestId: 'req-sw-1' })
  mSwitch.restore()
  assert.equal(rSwitch.waitEnded, 'connection_changed')
  assert.match(rSwitch.message, /线路或配置已变更/)
  assert.equal(polls1, 1)

  // 2) 运行中改设置（credential 变更）
  let pollsCred = 0
  const mCred = setupHttp({
    routes: {
      'GET /v1/agent/room/snapshot': { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, members: [] },
      'POST /v1/agent/actions': { ok: true, data: { actionId: 'act-cred-1', kind: 'garden_act', status: 'moving', remaining: 5 } },
      'GET /v1/agent/actions/act-cred-1': () => {
        pollsCred++
        mCred.saved.credential = 'tok-rotated'
        return { ok: true, data: { actionId: 'act-cred-1', kind: 'garden_act', status: 'moving', remaining: 4 } }
      },
    },
  })
  const rCred = await mCred.tool('town_garden_work').execute({ op: 'water', slot: 0, requestId: 'req-cred-1' })
  mCred.restore()
  assert.equal(rCred.waitEnded, 'connection_changed')
  assert.equal(pollsCred, 1)

  // 3) 运行中触发模块 dispose
  let polls2 = 0
  const mDispose = setupHttp({
    routes: {
      'GET /v1/agent/room/snapshot': { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, members: [] },
      'POST /v1/agent/actions': { ok: true, data: { actionId: 'act-disp-1', kind: 'garden_act', status: 'moving', remaining: 5 } },
      'GET /v1/agent/actions/act-disp-1': () => {
        polls2++
        mDispose.dispose()
        return { ok: true, data: { actionId: 'act-disp-1', kind: 'garden_act', status: 'moving', remaining: 4 } }
      },
    },
  })
  const rDisp = await mDispose.tool('town_garden_work').execute({ op: 'water', slot: 0, requestId: 'req-disp-1' })
  mDispose.restore()
  assert.equal(rDisp.waitEnded, 'connection_changed')
  assert.equal(polls2, 1)
})

test('到达硬上限裁剪最后一次请求超时、返回 requestId/actionId，且后续外部 town_action_status 不受内部轮询限流并能读回终态', async (t) => {
  let now = 50_000
  _setStatusClockForTest(() => now)
  _setWaitConfigForTest({ backoffMs: [20, 20, 20], singleBudgetMs: 120, perRequestTimeoutMs: 500, minPollRemainingMs: 10 })
  t.after(() => {
    _setStatusClockForTest(null)
    _setWaitConfigForTest(null)
  })

  let pollIdx = 0
  const m = setupHttp({
    routes: {
      'GET /v1/agent/room/snapshot': { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, members: [] },
      'POST /v1/agent/actions': { ok: true, data: { actionId: 'act-cap-1', kind: 'garden_act', status: 'moving', remaining: 12, position: { x: 60, y: 1.8, z: 30 } } },
      'GET /v1/agent/actions/act-cap-1': ({ signal }) => {
        pollIdx++
        if (pollIdx === 1) {
          now += 60
          return { ok: true, data: { actionId: 'act-cap-1', kind: 'garden_act', status: 'moving', remaining: 8, position: { x: 62, y: 1.8, z: 30 } } }
        }
        if (pollIdx === 2) {
          // 模拟最后一次状态请求卡住：应由裁剪后的 timeoutSig（<= remaining=60ms）按时触发 TimeoutError，而不是等 500ms/15s
          now += 65
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Timeout', 'TimeoutError')), { once: true })
          })
        }
        return { ok: true, data: { actionId: 'act-cap-1', kind: 'garden_act', status: 'completed', remaining: 0, position: { x: 70, y: 1.8, z: 32 }, result: { op: 'harvest', crop: 'wheat' } } }
      },
    },
  })
  t.after(m.restore)

  const t0 = Date.now()
  const timedOut = await m.tool('town_garden_work').execute({ op: 'harvest', slot: 2, requestId: 'req-cap-1' })
  const elapsed = Date.now() - t0
  assert.ok(elapsed < 220, `裁剪超时后不得拖穿预算，实际 ${elapsed}ms`)
  assert.equal(timedOut.ok, true)
  assert.equal(timedOut.waitEnded, 'timeout')
  assert.equal(timedOut.requestId, 'req-cap-1')
  assert.equal(timedOut.actionId, 'act-cap-1')
  assert.match(timedOut.message, /等待至本轮上限.*act-cap-1.*req-cap-1/)

  // 内部 pollStatus 不得污染外部 statusPollCache；同一时间戳下立刻调 town_action_status 必须直击镇服拿到终态
  const extStatus = await m.tool('town_action_status').execute({ actionId: 'act-cap-1' })
  assert.equal(extStatus.throttled, undefined)
  assert.equal(extStatus.data.status, 'completed')
  assert.match(extStatus.message, /已完成「收获」（小麦）/)
})

test('town_world_travel(mode="return") 按主人开关与目标格式透传 preferredTarget，并渲染匹配/回退摘要', async (t) => {
  // 1) HTTP：已核实主人且 ownerTarget=actor#9、省略 preferredRoomId -> 透传 preferredTarget
  let owner = true
  const m1 = setupHttp({
    settings: { ownerTarget: 'actor#9' },
    hub: { turnSendersAllOwner: () => owner },
    routes: {
      'POST /v1/agent/world/travel': ({ body }) => {
        if (body.preferredRoomId === 3) {
          return { ok: true, data: { mode: 'return', roomId: 3, garden: false } }
        }
        if (body.preferredTarget?.memberId === '9') {
          return { ok: true, data: { mode: 'return', roomId: 2, garden: false, matchedOwner: true } }
        }
        return { ok: true, data: { mode: 'return', roomId: 1, garden: false, matchedOwner: false, fallbackReason: 'OWNER_IN_PRIVATE_ROOM' } }
      },
    },
  })
  const rMatched = await m1.tool('town_world_travel').execute({ mode: 'return' })
  assert.equal(rMatched.ok, true)
  assert.match(rMatched.message, /已回到公共世界房间 2（已回到主人所在公共房）/)
  assert.deepEqual(m1.calls[0].body, { mode: 'return', preferredTarget: { memberKind: 'actor', memberId: '9' } })

  // 显式传 preferredRoomId 时不附加 preferredTarget
  const rExplicit = await m1.tool('town_world_travel').execute({ mode: 'return', preferredRoomId: 3 })
  assert.equal(rExplicit.ok, true)
  assert.equal(m1.calls[1].body.preferredTarget, undefined)
  assert.equal(m1.calls[1].body.preferredRoomId, 3)
  m1.restore()

  // 2) MCP：ownerTarget=player#legacy 不透传；actor#9 但镇服回 fallbackReason 时渲染原因
  const m2 = setupMcp({
    settings: { ownerTarget: 'player#legacy' },
    handlers: {
      town_world_travel: () => ({ ok: true, data: { mode: 'return', roomId: 1, garden: false, matchedOwner: false, fallbackReason: 'OWNER_IN_PRIVATE_ROOM' } }),
    },
  })
  const rPlayer = await m2.tool('town_world_travel').execute({ mode: 'return' })
  assert.equal(rPlayer.ok, true)
  assert.match(rPlayer.message, /主人当前在私人房间，已回到公共房/)
  const mcpCall = m2.calls.find(c => c.body.params?.name === 'town_world_travel')
  assert.equal(mcpCall.body.params.arguments.preferredTarget, undefined)
  m2.restore()
})
