import { test } from 'node:test'
import assert from 'node:assert/strict'

const { askModel, modelReasoning, pickReasoningEffort, clearReasoningCache } = await import(
  '../../src/core/llm/index.ts'
)

const CFG = { model: { provider: 'p', model: 'm' } }

function fakeDsh({ reasoning, stream }) {
  const calls = []
  let lookups = 0
  const dsh = {
    get: (n) => (n === 'llm' ? dsh.llm : undefined),
    llm: {
      async resolveModelInfo(provider, model) {
        lookups++
        if (reasoning === undefined) throw new Error('adapter 不支持查询')
        return { provider, id: model, name: model, ...(reasoning === null ? {} : { reasoning }) }
      },
      async *stream(params) {
        calls.push(params)
        if (stream) return yield* stream(params, calls)
        yield { type: 'text-delta', text: 'ok' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  return { dsh, calls, lookups: () => lookups }
}

test('关闸无需等待不响应取消的模型流，迟到的空返回也不重试', async () => {
  const controller = new AbortController()
  const blocked = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const { dsh, calls } = fakeDsh({
    reasoning: null,
    async *stream() {
      entered.resolve()
      await blocked.promise
    },
  })
  const result = askModel(dsh, { cfg: CFG, text: '在吗', signal: controller.signal })
  await entered.promise
  controller.abort()
  try {
    await assert.rejects(result, { name: 'AbortError' })
  } finally {
    blocked.resolve()
  }
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 1)
})

test('第一个工具执行期间关闸，跳过剩余工具和后续模型请求', async () => {
  const controller = new AbortController()
  const first = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const executed = []
  const { dsh, calls } = fakeDsh({
    reasoning: null,
    async *stream() {
      for (const name of ['first', 'second']) {
        yield { type: 'block-end', block: { type: 'tool-call', id: name, name, arguments: '{}' } }
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    },
  })
  const tools = ['first', 'second'].map(name => ({
    name, description: name, parameters: { type: 'object' },
    async execute() {
      executed.push(name)
      entered.resolve()
      await first.promise
    },
  }))
  const result = askModel(dsh, {
    cfg: CFG, text: '执行两个工具', signal: controller.signal,
    turn: { available: () => tools, active: () => true },
  })
  await entered.promise
  controller.abort()
  first.resolve()
  await assert.rejects(result, { name: 'AbortError' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(executed, ['first'])
  assert.equal(calls.length, 1)
})

test('没有推理元数据的模型：不返回档位，也不传 reasoningEffort', async () => {
  clearReasoningCache()
  const { dsh, calls } = fakeDsh({ reasoning: null })
  assert.equal(await modelReasoning(dsh, 'p', 'm'), null)
  assert.equal(await pickReasoningEffort(dsh, 'p', 'm', 'low'), undefined)

  const text = await askModel(dsh, { cfg: CFG, text: '在吗' })
  assert.equal(text, 'ok')
  assert.equal('reasoningEffort' in calls[0], false, '非推理模型不能带 reasoningEffort')
})

test('查不到能力（适配器报错）也当作不支持', async () => {
  clearReasoningCache()
  const { dsh, calls } = fakeDsh({ reasoning: undefined })
  assert.equal(await modelReasoning(dsh, 'p', 'm'), null)
  await askModel(dsh, { cfg: CFG, text: '在吗' })
  assert.equal('reasoningEffort' in calls[0], false)
})

test('按能力选档，没有更低的支持档位才退回有效默认值', async () => {
  clearReasoningCache()
  const { dsh } = fakeDsh({
    reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' },
  })
  assert.deepEqual(await modelReasoning(dsh, 'p', 'm'), {
    efforts: ['low', 'high'],
    default: 'high',
  })
  assert.equal(await pickReasoningEffort(dsh, 'p', 'm', 'low'), 'low', '想要的档位支持就用')
  assert.equal(await pickReasoningEffort(dsh, 'p', 'm', 'minimal'), 'high', '找不到更低档位')
  assert.equal(await pickReasoningEffort(dsh, 'p', 'm', 'custom'), 'high', '未知档位不猜测顺序')
  assert.equal(await pickReasoningEffort(dsh, 'p', 'm', ''), 'high', '没指定就用模型默认')
})

test('不支持最高时选择就近的较低档位，忽略模型上报顺序，不被默认关闭覆盖', async () => {
  clearReasoningCache()
  const { dsh, calls } = fakeDsh({
    reasoning: {
      efforts: [{ id: 'high' }, { id: 'off' }, { id: 'xhigh' }, { id: 'low' }, { id: 'custom' }],
      defaultEffort: 'off',
    },
  })
  await askModel(dsh, { cfg: CFG, text: '读一下', reasoningEffort: 'max' })
  assert.equal(calls[0].reasoningEffort, 'xhigh')
  const pick = (level) => pickReasoningEffort(dsh, 'p', 'm', level)
  assert.equal(await pick('medium'), 'low')
  assert.equal(await pick('high'), 'high')
  assert.equal(await pick('custom'), 'custom')
  assert.equal(await pick(''), 'off')
  assert.equal(await pick('minimal'), 'off')
})

test('未声明可用默认值时也能跨多档回退，不向上猜测', async () => {
  clearReasoningCache()
  const { dsh } = fakeDsh({ reasoning: { efforts: ['low', 'medium'], defaultEffort: 'none' } })
  assert.equal(await pickReasoningEffort(dsh, 'p', 'm', 'max'), 'medium')
  assert.equal(await pickReasoningEffort(dsh, 'p', 'm', 'minimal'), undefined)
  assert.equal(await pickReasoningEffort(dsh, 'p', 'm', ''), undefined)
})

test('支持的模型：askModel 会把档位传下去', async () => {
  clearReasoningCache()
  const { dsh, calls } = fakeDsh({
    reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' },
  })
  await askModel(dsh, { cfg: CFG, text: '在吗', reasoningEffort: 'low' })
  assert.equal(calls[0].reasoningEffort, 'low')
})

test('万一还是被拒：去掉 reasoningEffort 自动重试一次', async () => {
  clearReasoningCache()
  let n = 0
  const { dsh, calls } = fakeDsh({
    reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' },
    stream: async function* (params) {
      if (params.reasoningEffort && n++ === 0) {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              code: 'UNSUPPORTED_REASONING_EFFORT',
              message: 'model does not support reasoning effort "high"',
            },
          },
        }
        return
      }
      yield { type: 'text-delta', text: '第二次好了' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
  const text = await askModel(dsh, { cfg: CFG, text: '在吗' })
  assert.equal(text, '第二次好了')
  assert.equal(calls.length, 2, '应该重试一次')
  assert.ok(calls[0].reasoningEffort, '第一次带了档位')
  assert.equal('reasoningEffort' in calls[1], false, '第二次不带档位')

  assert.equal(await modelReasoning(dsh, 'p', 'm'), null)
})

test('能力结果有缓存，不会每次都去问适配器', async () => {
  clearReasoningCache()
  const { dsh, lookups } = fakeDsh({ reasoning: { efforts: [{ id: 'low' }] } })
  await modelReasoning(dsh, 'p', 'm')
  await modelReasoning(dsh, 'p', 'm')
  await pickReasoningEffort(dsh, 'p', 'm', 'low')
  assert.equal(lookups(), 1, '同一个模型只查一次')
})

test('宿主没有能力查询接口（老版本 DSH）：维持老行为，照传配置的档位', async () => {
  clearReasoningCache()
  const calls = []
  const dsh = {
    get: (n) => (n === 'llm' ? dsh.llm : undefined),
    llm: {
      async *stream(params) {
        calls.push(params)
        yield { type: 'text-delta', text: 'ok' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  assert.equal(await pickReasoningEffort(dsh, 'p', 'm', 'max'), 'max')
  await askModel(dsh, { cfg: CFG, text: '在吗', reasoningEffort: 'max' })
  assert.equal(calls[0].reasoningEffort, 'max', '查不了就别偷偷丢掉用户配置')
})

test('温度参数被模型明确拒绝：去掉 temperature 重试一次并缓存', async () => {
  clearReasoningCache()
  let n = 0
  const { dsh, calls } = fakeDsh({
    reasoning: null,
    stream: async function* (params) {
      if ('temperature' in params && n++ === 0) {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              message: "Unsupported parameter: 'temperature' is not supported with this model.",
            },
          },
        }
        return
      }
      yield { type: 'text-delta', text: '温度降级成功' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
  const text = await askModel(dsh, { cfg: CFG, text: '在吗' })
  assert.equal(text, '温度降级成功')
  assert.equal(calls.length, 2, '应该去掉 temperature 重试一次')
  assert.ok('temperature' in calls[0], '第一次带默认温度')
  assert.equal('temperature' in calls[1], false, '第二次不带温度')
  const before = calls.length
  await askModel(dsh, { cfg: CFG, text: '在吗' })
  assert.equal('temperature' in calls[before], false, '同模型后续直接不带温度')
})
