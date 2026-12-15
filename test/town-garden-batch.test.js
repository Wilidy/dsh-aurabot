import assert from 'node:assert/strict'
import test from 'node:test'

import townFish from '../src/modules/town-fish/index.js'
import townMcp from '../src/modules/town-mcp/index.js'
import { _setWaitConfigForTest } from '../src/modules/town-fish/actions.js'

const silent = { debug() {}, info() {}, warn() {}, error() {} }

function ownerIdentity(ownerAccount = '1') {
  return {
    owner: () => 'owner-p1',
    isOwner: (p) => p === 'owner-p1',
    lookup: (_plat, acc) => (String(acc) === String(ownerAccount) ? 'owner-p1' : null),
    accountOn: () => String(ownerAccount),
  }
}

function setupHttp({ routes = {} } = {}) {
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase()
    const { pathname, search } = new URL(url)
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method, path: pathname + search, body })
    const key = `${method} ${pathname}`
    const handler = routes[key]
    if (!handler) {
      return new Response(JSON.stringify({ ok: false, error: 'NOT_FOUND', message: `未配置 ${key}` }), { status: 404 })
    }
    const out = typeof handler === 'function' ? await handler({ method, path: pathname + search, body }) : handler
    return new Response(JSON.stringify({ code: 'OK', msg: 'success', ...out }), { status: 200 })
  }
  const saved = { enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', seatKind: 'action' }
  const builders = []
  townFish.setup({
    settings: () => saved,
    config: () => ({ modules: { 'town-fish': { enabled: true }, 'town-mcp': { enabled: true } }, ext: { 'town-fish': saved, 'town-mcp': {} } }),
    tool: (b) => builders.push(b),
    route() {},
    log: silent,
    core: { hub: { turnSendersAllOwner: () => true }, identity: ownerIdentity(), http: { body: async r => r.body } },
    dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level: 'full', sessionId: 's-batch-http' })
  return {
    tool: (name) => tools.find((x) => x.name === name),
    calls,
    restore: () => { globalThis.fetch = originalFetch },
  }
}

function setupMcp({ handlers = {} } = {}) {
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_url, init = {}) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    if (body.method === 'initialize') {
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'town', version: '1.0' } },
      }), { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-batch' } })
    }
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
    const h = handlers[body.params?.name]
    const out = typeof h === 'function' ? await h(body.params.arguments || {}) : h
    return new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: body.id,
      result: { content: [{ type: 'text', text: JSON.stringify(out) }] },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const saved = { enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', mcpPath: '/v1/mcp' }
  const builders = []
  townMcp.setup({
    settings: () => saved,
    config: () => ({ modules: { 'town-fish': { enabled: true }, 'town-mcp': { enabled: true } }, ext: { 'town-fish': {}, 'town-mcp': saved } }),
    tool: (b) => builders.push(b),
    setConfig() {},
    id: 'town-mcp',
    log: silent,
    core: { hub: { turnSendersAllOwner: () => true }, identity: ownerIdentity() },
    dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level: 'full', sessionId: 's-batch-mcp' })
  return {
    tool: (name) => tools.find((x) => x.name === name),
    calls,
    restore: () => { globalThis.fetch = originalFetch },
  }
}

test('town_look / town_observe 保留 gardenBatchVersion 能力位', async (t) => {
  const snap = { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, gardenBatchVersion: 1, members: [] }
  const http = setupHttp({ routes: { 'GET /v1/agent/room/snapshot': snap } })
  const lookHttp = await http.tool('town_look').execute({})
  http.restore()
  assert.equal(lookHttp.ok, true)
  assert.equal(lookHttp.data.gardenBatchVersion, 1)

  const mcp = setupMcp({ handlers: { town_observe: { ok: true, data: snap } } })
  const obsMcp = await mcp.tool('town_observe').execute({})
  mcp.restore()
  assert.equal(obsMcp.ok, true)
  assert.equal(obsMcp.data.gardenBatchVersion, 1)
})

for (const transport of ['HTTP', 'MCP']) {
  test(`${transport} 庭院支持四种作物播种、水稻上桌与挂单，背包显示水稻库存`, async (t) => {
    const crops = { radish: '红白萝卜', carrot: '胡萝卜', wheat: '小麦', rice: '水稻' }
    const cropIds = Object.keys(crops)
    const snapshot = { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, worldAgentVersion: 1, members: [] }
    const writes = []
    const complete = (input) => {
      writes.push(input)
      return { ok: true, data: { actionId: input.requestId, status: 'completed', result: input } }
    }
    let bag = { ok: true, data: { crops: { radish: 2, carrot: 1, wheat: 3, rice: 4 } } }
    const m = transport === 'HTTP'
      ? setupHttp({
          routes: {
            'GET /v1/agent/room/snapshot': snapshot,
            'POST /v1/agent/actions': ({ body: { kind, ...input } }) => complete(input),
            'GET /v1/agent/garden/inspect': () => bag,
          },
        })
      : setupMcp({
          handlers: {
            town_observe: snapshot,
            town_garden_work: complete,
            town_world_edit: complete,
            town_garden_inspect: () => bag,
          },
        })
    t.after(m.restore)

    const work = m.tool('town_garden_work')
    const edit = m.tool('town_world_edit')
    const inspect = m.tool('town_garden_inspect')
    assert.deepEqual(work.parameters.properties.crop.enum, cropIds)
    assert.deepEqual(edit.parameters.properties.offer.enum, cropIds)
    assert.deepEqual(edit.parameters.properties.wanted.enum, cropIds)
    for (const [slot, [crop, name]] of Object.entries(crops).entries()) {
      const input = { op: 'sow', slot, crop, requestId: `sow-${crop}` }
      const res = await work.execute(input)
      assert.equal(res.ok, true, res.message)
      assert.ok(res.message.includes(`已完成「播种」（${name}）`), res.message)
      assert.deepEqual(writes.at(-1), input)
    }
    const place = { op: 'place', crop: 'rice', requestId: 'place-rice' }
    const placed = await work.execute(place)
    assert.equal(placed.ok, true, placed.message)
    assert.deepEqual(writes.at(-1), place)
    for (const [offer, wanted] of [['rice', 'wheat'], ['carrot', 'rice']]) {
      const list = { op: 'list', itemId: 1, offer, wanted, requestId: `list-${offer}` }
      const listed = await edit.execute(list)
      assert.equal(listed.ok, true, listed.message)
      assert.deepEqual(writes.at(-1), list)
    }
    const unknown = await work.execute({ op: 'sow', slot: 0, crop: 'corn' })
    assert.equal(unknown.ok, false)
    assert.match(unknown.message, /rice/)
    assert.equal(writes.length, 7)
    assert.match((await inspect.execute({ scope: 'bag' })).message, /背包作物\[萝卜=2, 胡萝卜=1, 小麦=3, 水稻=4\]/)
    bag = { ok: true, data: { crops: { radish: 2, carrot: 1, wheat: 3 } } }
    assert.match((await inspect.execute({ scope: 'bag' })).message, /水稻=0/)
  })
}

test('town_garden_work 三选一校验、gb: 前缀拦截与旧镇服缺少 gardenBatchVersion 显式报错不降级', async (t) => {
  let snapshot = { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, members: [] }
  const m = setupHttp({
    routes: {
      'GET /v1/agent/room/snapshot': () => snapshot,
      'POST /v1/agent/actions': () => ({ ok: true, data: { actionId: 'should-not-post', status: 'completed' } }),
    },
  })
  t.after(m.restore)

  const work = m.tool('town_garden_work')
  for (const bad of [
    { op: 'harvest' },
    { op: 'harvest', slot: 0, slots: [0] },
    { op: 'harvest', slot: 0, all: true },
    { op: 'harvest', slots: [0], all: true },
    { op: 'harvest', all: false },
    { op: 'harvest', slots: [] },
    { op: 'harvest', slots: [1, 1] },
    { op: 'harvest', slots: [12] },
    { op: 'expand', slots: [6] },
    { op: 'expand', all: true },
    { op: 'place', crop: 'radish', slots: [0] },
    { op: 'clear', all: true },
    { op: 'harvest', all: true, requestId: 'gb:forged' },
  ]) {
    const res = await work.execute(bad)
    assert.equal(res.ok, false, `非法入参未拦截: ${JSON.stringify(bad)}`)
  }
  assert.equal(m.calls.length, 0)

  // 旧镇服缺少 gardenBatchVersion 时，不提交 POST、不静默降级为单块或隐藏循环
  const oldSrv = await work.execute({ op: 'harvest', all: true, requestId: 'batch-old-srv' })
  assert.equal(oldSrv.ok, false)
  assert.match(oldSrv.message, /缺少 gardenBatchVersion.*升级镇服/)
  assert.equal(m.calls.filter(c => c.method === 'POST').length, 0)

  // 单块 harvest 在旧镇服（有 gardenAgentVersion、无 gardenBatchVersion）上仍正常工作
  const singleOld = await work.execute({ op: 'harvest', slot: 0, requestId: 'single-old-srv' })
  assert.equal(singleOld.ok, true)
  assert.equal(m.calls.filter(c => c.method === 'POST').length, 1)
})

test('town_garden_work 批量使用 35s 预算（区别于 15s 单步）、跨 HTTP/MCP 结算，并清晰呈现部分跳过及 SERVER_RESTART 未全部完成提示', async (t) => {
  // 通过 singleBudgetMs=0 vs batchBudgetMs=200 验证批量确实走 batchBudgetMs，而非 singleBudgetMs
  _setWaitConfigForTest({ backoffMs: [10, 15], singleBudgetMs: 0, batchBudgetMs: 200, perRequestTimeoutMs: 80, minPollRemainingMs: 10 })
  t.after(() => _setWaitConfigForTest(null))

  let httpPolls = 0
  const mHttp = setupHttp({
    routes: {
      'GET /v1/agent/room/snapshot': { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, gardenBatchVersion: 1, members: [] },
      'POST /v1/agent/actions': ({ body }) => {
        assert.equal(body.all, true)
        assert.equal(body.slot, undefined)
        return {
          ok: true,
          data: {
            actionId: 'batch-http-1',
            kind: 'garden_act',
            status: 'moving',
            remaining: 4,
            result: { batch: true, op: 'harvest', total: 2, completed: [], skipped: [], failed: [], unprocessed: [{ slot: 0, targetBatch: 1 }, { slot: 2, targetBatch: 3 }], abortReason: null, finalVersion: 1 },
          },
        }
      },
      'GET /v1/agent/actions/batch-http-1': () => {
        httpPolls++
        return {
          ok: true,
          data: {
            actionId: 'batch-http-1',
            kind: 'garden_act',
            status: 'completed',
            remaining: 0,
            result: {
              batch: true,
              op: 'harvest',
              total: 2,
              completed: [{ slot: 0, crop: 'radish', amount: 1, version: 2 }],
              skipped: [{ slot: 2, reason: 'BATCH_CHANGED', message: '已换茬' }],
              failed: [],
              unprocessed: [],
              abortReason: null,
              finalVersion: 2,
            },
          },
        }
      },
      'GET /v1/agent/actions/batch-restart-1': {
        ok: true,
        data: {
          actionId: 'batch-restart-1',
          kind: 'garden_act',
          status: 'cancelled',
          reason: 'SERVER_RESTART',
          remaining: 0,
          result: {
            batch: true,
            op: 'harvest',
            total: 2,
            completed: [{ slot: 0, crop: 'radish', amount: 1, version: 2 }],
            skipped: [],
            failed: [],
            unprocessed: [{ slot: 2, targetBatch: 5 }],
            abortReason: 'SERVER_RESTART',
            finalVersion: 2,
          },
        },
      },
    },
  })

  const httpRes = await mHttp.tool('town_garden_work').execute({ op: 'harvest', all: true, requestId: 'req-batch-http' })
  assert.equal(httpPolls, 1, '传 all=true 必须启用 batchBudgetMs 而非 singleBudgetMs')
  assert.equal(httpRes.ok, true)
  assert.equal(httpRes.data.status, 'completed')
  assert.match(httpRes.message, /批量「收获」共 2 块：已完成 1 块（#0\(红白萝卜\)），跳过 1 块（#2:地块作物已变化或已换茬），庭院版本 v2/)

  // 查询重启中断后的批量回执：明确保留 SERVER_RESTART 与未处理块，绝不伪称全部完成
  const restartStatus = await mHttp.tool('town_action_status').execute({ actionId: 'batch-restart-1' })
  mHttp.restore()
  assert.equal(restartStatus.ok, true)
  assert.equal(restartStatus.data.status, 'cancelled')
  assert.match(restartStatus.message, /镇服已重启，批次已中断/)
  assert.match(restartStatus.message, /未处理 1 块（#2）/)
  assert.match(restartStatus.message, /批次未全部完成/)

  // MCP 路径 slots=[1,3] 与 0 块空结果验证
  let mcpPolls = 0
  const mMcp = setupMcp({
    handlers: {
      town_observe: { ok: true, data: { roomId: 12, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, gardenBatchVersion: 1, members: [] } },
      town_garden_work: (args) => {
        if (args.all === true) {
          return {
            ok: true,
            data: {
              actionId: 'mcp-empty',
              kind: 'garden_act',
              status: 'completed',
              remaining: 0,
              result: { batch: true, op: 'water', total: 0, completed: [], skipped: [], failed: [], unprocessed: [], abortReason: null, finalVersion: 5, message: '没有符合条件的地块' },
            },
          }
        }
        assert.deepEqual(args.slots, [1, 3])
        return { ok: true, data: { actionId: 'mcp-batch-1', kind: 'garden_act', status: 'moving', remaining: 4 } }
      },
      town_action: (args) => {
        mcpPolls++
        assert.equal(args.actionId, 'mcp-batch-1')
        return {
          ok: true,
          data: {
            actionId: 'mcp-batch-1',
            kind: 'garden_act',
            status: 'completed',
            remaining: 0,
            result: {
              batch: true,
              op: 'sow',
              total: 2,
              completed: [{ slot: 1, crop: 'carrot', amount: 0, version: 6 }, { slot: 3, crop: 'carrot', amount: 0, version: 7 }],
              skipped: [],
              failed: [],
              unprocessed: [],
              abortReason: null,
              finalVersion: 7,
            },
          },
        }
      },
    },
  })
  const mcpRes = await mMcp.tool('town_garden_work').execute({ op: 'sow', crop: 'carrot', slots: [1, 3], requestId: 'req-batch-mcp' })
  assert.equal(mcpPolls, 1)
  assert.match(mcpRes.message, /批量「播种」共 2 块：已完成 2 块（#1\(胡萝卜\)、#3\(胡萝卜\)），庭院版本 v7/)

  const mcpEmpty = await mMcp.tool('town_garden_work').execute({ op: 'water', all: true, requestId: 'req-batch-empty' })
  mMcp.restore()
  assert.equal(mcpEmpty.ok, true)
  assert.match(mcpEmpty.message, /本次批量「浇水」没有符合条件的地块（庭院版本 v5）/)
})
