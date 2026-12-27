import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { askModel } from '../../src/core/llm/index.ts'
import { createModelPing } from '../../packages/app/panel/agent/model-ping.ts'

const choice = { provider: 'mock', model: 'draft', reasoningEffort: 'high' }

function setup(events) {
  let clock = 0
  const requests = []
  const ctx = {
    get: key => key === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'mock', model: 'host' }) } : null,
    llm: {
      listProviders: () => ['mock'],
      listModels: async () => [{ id: 'draft' }, { id: 'host' }],
      resolveModelInfo: async () => {
        clock += 200
        return { reasoning: { efforts: ['low', 'high'] } }
      },
      async *stream(request) {
        requests.push(request)
        for (const [ms, event] of events) {
          clock += ms
          yield await event
        }
      },
    },
  }
  const handler = createModelPing({
    ctx,
    readBody: async req => req.body,
    generate: options => askModel(ctx, options),
  }, () => clock, async () => ({ apiMs: 32, belowResolution: false }))
  return { requests, run: (body = choice, method = 'POST') => handler({ body, method }) }
}

test('模拟宿主经控制台和模型服务测速，保存的全局选择保持不变', async t => {
  const previous = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'aurabot-ping-'))
  process.env.AURABOT_DATA_DIR = root
  const host = createFakeDsh({ brain: async () => '' })
  t.after(async () => {
    await host.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const saved = { provider: 'fake', model: 'm-pdef', reasoningEffort: 'low' }
  writeFileSync(join(root, 'config.json'), JSON.stringify({ enabled: true, setupDone: true, model: saved }))
  const calls = []
  host.ctx.llm.stream = async function* (params) {
    calls.push(params.model)
    yield { type: 'reasoning-delta', text: '准备' }
    yield { type: 'text-delta', text: '你好' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const app = (await import('../../packages/app/index.ts')).apply(host.ctx)
  await app.ready
  const current = async () => (await host.call('/panel/config')).json().config.model
  const before = await current()
  assert.equal(before.model, saved.model)
  assert.deepEqual(calls, [])
  const result = (await host.call('/model/ping', { ...saved, model: 'm-owner' })).json()
  assert.ok(result.ok, result.message)
  assert.equal(result.apiMs, null)
  assert.ok(result.firstTextMs >= 0)
  assert.deepEqual(calls, ['m-owner'])
  assert.deepEqual(await current(), before)
})

test('所选草稿只发一次你好，忽略准备时间、本地开始事件、空分片、思考和尾段', async () => {
  const { requests, run } = setup([
    [1, { type: 'start' }],
    [2, { type: 'block-start' }],
    [3, { type: 'text-delta', text: '' }],
    [4, { type: 'reasoning-delta', text: '分析' }],
    [5, { type: 'text-delta', text: ' \n' }],
    [6, { type: 'text-delta', text: '你' }],
    [7, { type: 'text-delta', text: '好' }],
    [400, { type: 'finish', reason: { kind: 'stop' } }],
  ])
  assert.equal(requests.length, 0)
  const result = await run({ ...choice, apiKey: 'unused', text: '禁止覆盖' })
  assert.deepEqual(result, {
    ok: true, provider: 'mock', model: 'draft', apiMs: 32, firstTextMs: 21,
  })
  assert.equal(requests.length, 1)
  const [request] = requests
  assert.equal(request.provider, choice.provider)
  assert.equal(request.model, choice.model)
  assert.equal(request.reasoningEffort, 'high')
  assert.deepEqual(request.messages.map(m => m.content), [[{ type: 'text', text: '你好' }]])
  assert.equal(request.tools, undefined)
  assert.equal(request.apiKey, undefined)
  assert.equal(request.signal.aborted, false)
})

test('跟随宿主默认时独立测量网络和首字，换模型或重入不会并发发送', async () => {
  const delayed = Promise.withResolvers()
  const { requests, run } = setup([[8, delayed.promise]])
  const pending = run({ provider: '', model: '' })
  assert.match((await run()).message, /正在测速/)
  delayed.resolve({ type: 'text-delta', text: '你好' })
  const result = await pending
  assert.deepEqual(result, { ok: true, provider: 'mock', model: 'host', apiMs: 32, firstTextMs: 8 })
  assert.equal(requests.length, 1)
  assert.equal((await run()).ok, true)
  assert.equal(requests.length, 2)
})

test('空正文不重试，保留独立 Ping 结果，失败消息不回传上游凭证或正文', async () => {
  const empty = setup([[4, { type: 'response-headers' }], [17, { type: 'text-delta', text: ' ' }]])
  const result = await empty.run()
  assert.equal(result.ok, false)
  assert.equal(result.apiMs, 32)
  assert.equal(result.firstTextMs, null)
  assert.match(result.message, /正文/)
  assert.equal(empty.requests.length, 1)
  const failed = setup([[1, { type: 'finish', reason: { kind: 'error', failure: {
    message: '429 retry, Authorization: Bearer private-test-value',
  } } }]])
  const error = await failed.run()
  assert.equal(error.ok, false)
  assert.match(error.message, /频率/)
  assert.doesNotMatch(JSON.stringify(error), /private-test-value|Bearer/)
  assert.equal(failed.requests.length, 1)
})

test('非 POST、无效选择与不存在的模型不会偷偷回退或发起请求', async () => {
  const { requests, run } = setup([])
  assert.equal((await run(choice, 'GET')).ok, false)
  assert.equal((await run({ provider: 'mock', model: '' })).ok, false)
  assert.equal((await run({ provider: 'mock', model: 'missing' })).ok, false)
  assert.equal(requests.length, 0)
})

test('按所选模型取得服务主机，只提取 Ping 往返延迟', async () => {
  const { providerHost, pingResult } = await import('../../packages/app/panel/agent/provider-latency.ts')
  const ctx = {
    llm: { listConfigurableProviders: () => [
      { provider: 'mock', settingsNs: 'providers', settingsPath: ['mock'], defaultBaseURL: 'https://default.example' },
    ] },
    get: () => ({ describe: options => {
      assert.equal(options.redactSecrets, true)
      return [{ ns: 'providers', value: { mock: {
        baseURL: 'https://route.example/v1', models: { draft: { baseURL: 'https://selected.example:8443/v1' } },
      } } }]
    } }),
  }
  assert.equal(await providerHost(ctx, choice), 'selected.example')
  assert.equal(await providerHost(ctx, { ...choice, model: 'other' }), 'route.example')
  assert.equal(await providerHost(ctx, { ...choice, provider: 'missing' }), undefined)
  assert.deepEqual(pingResult('来自 127.0.0.1 的回复: 字节=32 时间<1ms TTL=128'), { apiMs: 1, belowResolution: true })
  assert.deepEqual(pingResult('ttl=59 time=31.25 ms'), { apiMs: 31.25, belowResolution: false })
  assert.equal(pingResult('Request timed out.'), null)
})
