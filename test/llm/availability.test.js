import assert from 'node:assert/strict'
import test from 'node:test'
import { askModel } from '../../src/core/llm/index.ts'
import { listHostModels } from '../../src/core/llm/catalog.ts'
import { ModelUnavailable, resetModelAvailability } from '../../src/core/llm/availability.ts'
import { registerModelRoutes } from '../../packages/app/panel/agent/models.ts'
import { createSessionManager } from '../../packages/modules/chat/session/manager.ts'

const model = { provider: 'deepseek-official', model: 'm' }
const request = { model, text: 'test' }
function fixture() {
  let calls = 0
  const llm = {
    listProviders: () => [{ id: model.provider }],
    listModels: async () => [],
    async *stream() {
      calls++
      yield { type: 'text-delta', text: 'ok' }
    },
  }
  const ctx = { llm, get: () => null }
  const routes = {}
  registerModelRoutes({
    ctx, http: { route: (path, handler) => { routes[path] = handler } },
    getConfig: () => ({ model }), listModels: () => listHostModels(ctx),
    generate: (options) => askModel(ctx, options),
  })
  return { ctx, llm, calls: () => calls, models: (url = '/models') => routes['/models']({ url }) }
}

test('空目录优先于已保存的模型，合并并发查询，登录后刷新无需重启', async (t) => {
  const { ctx, llm, calls, models } = fixture()
  const list = t.mock.method(llm, 'listModels')
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => askModel(ctx, request)))
  assert.ok(results.every((r) => r.reason instanceof ModelUnavailable))
  assert.equal(list.mock.callCount(), 1)
  assert.equal(calls(), 0)
  const empty = await models()
  assert.deepEqual(empty.list, [])
  assert.match(empty.issue, /暂无可用模型/)
  llm.listModels = async () => [{ id: 'm' }]
  assert.equal((await models('/models?refresh=1')).list.length, 1)
  assert.equal(await askModel(ctx, request), 'ok')
  llm.listProviders = () => []
  assert.deepEqual((await models('/models?refresh=1')).list, [])
  await assert.rejects(askModel(ctx, request), ModelUnavailable)
  assert.equal(calls(), 1)
})

test('没有可用模型时不创建聊天或后台会话', async () => {
  const { ctx } = fixture()
  const manager = createSessionManager({
    dsh: ctx, store: { pnow: () => 'test' }, getConfig: () => ({ model }),
    checkTurn() {}, systemFailures: new Map(), sessionToChat: new Map(),
  })
  for (const kind of ['private', 'group', 'system']) {
    await assert.rejects(manager.agentFor({ kind, chatId: kind + ':123' }), ModelUnavailable)
  }
})

test('凭据失败只暂停对应服务，刷新后恢复，普通错误不屏蔽', async () => {
  const { ctx, llm, models } = fixture()
  llm.listProviders = () => [model.provider, 'second']
  llm.listModels = async () => [{ id: 'm' }]
  let calls = 0
  llm.stream = async function* ({ provider }) {
    calls++
    if (provider === 'second') yield { type: 'text-delta', text: 'second' }
    else yield { type: 'finish', reason: { kind: 'error', failure: {
      code: 'MISSING_CREDENTIAL', message: 'no API key for provider route "deepseek-official"',
    } } }
  }
  await assert.rejects(askModel(ctx, request), /凭据/)
  await assert.rejects(askModel(ctx, request), /凭据/)
  assert.equal(calls, 1)
  assert.match((await models()).issue, /凭据/)
  assert.equal(await askModel(ctx, { ...request, model: { ...model, provider: 'second' } }), 'second')
  llm.stream = async function* () { throw Error('offline') }
  await models('/models?refresh=1')
  await assert.rejects(askModel(ctx, request), /offline/)
  llm.stream = async function* () { yield { type: 'text-delta', text: 'recovered' } }
  assert.equal(await askModel(ctx, request), 'recovered')
})

test('目录故障和未配置分开提示，独立服务商可以继续生成', async () => {
  const { ctx, llm, models } = fixture()
  llm.listModels = async () => { throw Error('offline') }
  assert.match((await models()).issue, /无法读取/)
  llm.listProviders = () => ['broken', model.provider]
  llm.listModels = async (provider) => {
    if (provider === 'broken') throw Error('offline')
    return [{ id: 'm' }]
  }
  resetModelAvailability(ctx)
  assert.equal(await askModel(ctx, request), 'ok')
  assert.equal((await models()).issue, undefined)
})
