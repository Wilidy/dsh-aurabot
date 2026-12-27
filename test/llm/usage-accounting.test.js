import { testDatabase } from '../helpers/database.js'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createContextUsage } from '../../src/core/llm/usage/context.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'

let dir
let usage
let askModel

before(async (t) => {
  dir = mkdtempSync(join(tmpdir(), 'aurabot-accounting-'))
  process.env.AURABOT_DATA_DIR = dir
  usage = await import('../../src/core/llm/usage/usage.ts')
  const storage = await testDatabase(t)
  usage.initUsage(() => storage)
  ;({ askModel } = await import('../../src/core/llm/index.ts'))
})

after(() => {
  usage.closeUsage()
  delete process.env.AURABOT_DATA_DIR
  try {
    cleanupDir(dir)
  } catch (error) {}
})

const snap = async () => {
  const r = await usage.usageReport({ range: 'today' })
  return { runs: r.current.runs, tokens: r.current.totalTokens, modules: r.current.byModule }
}
const moduleRuns = (modules, key) => (modules.find((m) => m.key === key) || { runs: 0 }).runs

function fakeDsh(chunks) {
  const llm = {
    async *stream() {
      for (const c of chunks) yield c
    },
    async resolveModelInfo() {
      return { inputModalities: ['text'], reasoningEfforts: null }
    },
  }
  return { llm, get: (name) => (name === 'llm' ? llm : null) }
}

test('一次调用只记一行：适配器分片上报多个 usage 也只按最后一次算', async () => {
  const before = await snap()
  const dsh = fakeDsh([
    { type: 'text-delta', index: 0, text: '好' },
    { type: 'usage', usage: { inputTokens: 100, outputTokens: 1, cacheReadTokens: 0 } },
    { type: 'usage', usage: { inputTokens: 900, outputTokens: 50, cacheReadTokens: 800 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  await askModel(dsh, {
    system: 's',
    text: 't',
    module: 'memory',
    usageTask: '更新人物卡',
    model: { provider: 'local', model: 'deepseek-v4.1-flash' },
  })
  assert.equal(
    (await usage.usageReport({ range: 'today' })).current.byMemoryTask.find(
      (r) => r.key === '更新人物卡',
    ).runs,
    1,
  )
  const after = await snap()
  assert.equal(after.runs - before.runs, 1, '一次调用只记一行')
  assert.equal(
    after.tokens - before.tokens,
    900 + 800 + 50,
    '取最后一次 usage，不把中间分片也算进去',
  )
  assert.equal(
    moduleRuns(after.modules, '记忆') - moduleRuns(before.modules, '记忆'),
    1,
    '模块名按调用方 id 记',
  )
})

test('流报错也记（已经计费了），但仍然只有一行', async () => {
  const before = await snap()
  const dsh = fakeDsh([
    { type: 'usage', usage: { inputTokens: 500, outputTokens: 10, cacheReadTokens: 0 } },
    { type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } },
  ])
  await assert.rejects(
    () =>
      askModel(dsh, {
        system: 's',
        text: 't',
        module: 'stickers',
        model: { provider: 'local', model: 'deepseek-v4.1-flash' },
      }),
    /boom/,
  )
  const after = await snap()
  assert.equal(after.runs - before.runs, 1, '报错那次也只记一行')
  assert.equal(moduleRuns(after.modules, '表情包') - moduleRuns(before.modules, '表情包'), 1)
})

test('按会话汇总的调用数与总量一致', async () => {
  const before = await snap()
  usage.recordUsage({
    module: usage.moduleLabel('group:1#qq/adapter-onebot'),
    chat: 'group:1#qq/adapter-onebot',
    model: 'deepseek-v4.1-flash',
    usage: { inputTokens: 2000, outputTokens: 100 },
    at: Date.now(),
  })
  const after = await snap()
  assert.equal(after.runs - before.runs, 1)
  assert.equal(moduleRuns(after.modules, '聊天') - moduleRuns(before.modules, '聊天'), 1)
  const sum = after.modules.reduce((n, m) => n + m.runs, 0)
  assert.equal(sum, after.runs, '各模块的调用数加起来必须等于总调用数，说明没有重复计入')
})

test('代理区分并发会话与后台请求，提前退出仍结算最后一次用量', async () => {
  const { sessionStreamProxy, modelProxy } = await import('../../src/core/llm/usage/proxy.ts')
  const hook = sessionStreamProxy(
    (id) => (id === 'owned' ? 'private:test' : ''),
    (id) => (id === 'child' ? 'owned' : undefined),
  )
  const upstream = {
    async *[Symbol.asyncIterator]() {
      yield { type: 'usage', usage: { inputTokens: 90, outputTokens: 10 } }
      yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20 } }
    },
  }
  const llm = { stream: (p) => hook(p, () => upstream) }
  const before = await snap()
  const consume = async (stream) => {
    for await (const _ of stream) {
    }
  }
  const stop = async (stream) => {
    for await (const _ of stream) break
  }
  await Promise.all([
    consume(llm.stream({ sessionId: 'other' })),
    consume(llm.stream({ sessionId: 'child' })),
    stop(modelProxy(llm, { module: '记忆' }).stream({ sessionId: 'owned' })),
  ])
  assert.equal((await snap()).runs - before.runs, 2)
  assert.equal((await snap()).tokens - before.tokens, 220)
})

test('概览按主聊天请求统计实际提供的 AuraBot 工具，排除附件、子会话和后台任务', async () => {
  const { sessionStreamProxy, modelProxy } = await import('../../src/core/llm/usage/proxy.ts')
  const usage = createContextUsage(() => ['aura-tool-a', 'aura-tool-b'])
  const stream = sessionStreamProxy(
    (id) => ({ main: 'group:1', task: 'system:song' })[id],
    (id) => id === 'child' ? 'main' : undefined,
    usage.observe,
  )
  const tools = Object.freeze([
    { name: 'aura-tool-a', description: '执行', parameters: { type: 'object' } },
    { name: 'shell', description: 'host' },
  ])
  const request = Object.freeze({
    sessionId: 'main',
    system: '系统提示',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'test' }, { type: 'image', data: 'x'.repeat(4096) }] }],
    tools,
  })
  const empty = async function* () {}
  assert.equal(usage.latest(), undefined)
  stream(request, empty)
  const sample = usage.latest()
  assert.equal(sample.registered, 2)
  assert.equal(sample.available, 1)
  assert.equal(sample.systemTokens, 2)
  assert.equal(sample.messageTokens, 1)
  assert.ok(sample.toolTokens > 0 && sample.inputTokens > sample.toolTokens + 3)
  assert.equal(sample.toolShare, sample.toolTokens / sample.inputTokens)
  assert.doesNotMatch(JSON.stringify(sample), /系统提示|test|shell|aura-tool/)
  for (const sessionId of ['task', 'child', 'foreign'])
    stream({ sessionId, messages: [] }, empty)
  assert.equal(usage.latest(), sample)
  const direct = modelProxy({ stream: empty }, {}, usage.observe)
  direct.stream({ ...request, tools: [] })
  assert.equal(usage.latest().available, 0)
  assert.equal(usage.latest().toolShare, 0)
})

test('媒体服务重复轮询同一任务只入账一次，未返回 token 的响应原样交付', async () => {
  const { providerFetch } = await import('../../src/core/llm/usage/proxy.ts')
  const before = await snap()
  const json = { usage: { input_tokens: 7, output_tokens: 3 } }
  const request = providerFetch({ module: '视频', id: 'poll-test' }, async () =>
    Response.json(json),
  )
  assert.deepEqual(await (await request('https://example.invalid')).json(), json)
  assert.deepEqual(JSON.parse(await (await request('https://example.invalid')).text()), json)
  const audio = providerFetch(
    { module: '语音合成' },
    async () => new Response(new Uint8Array([1, 2])),
  )
  assert.deepEqual(
    new Uint8Array(await (await audio('https://example.invalid')).arrayBuffer()),
    new Uint8Array([1, 2]),
  )
  assert.equal((await snap()).runs - before.runs, 1)
  assert.equal((await snap()).tokens - before.tokens, 10)
})

test('社区插件的 ctx.ask、ctx.llm 和后台任务按插件合并，老的自驱实例归入自主计划', async () => {
  const { createPluginContext } = await import('../../src/core/module/context/plugin-context.ts')
  const dsh = fakeDsh([
    { type: 'text-delta', text: '回答', index: 0 },
    { type: 'usage', usage: { inputTokens: 120, outputTokens: 30 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  const generate = () =>
    askModel(dsh, {
      text: 'test',
      module: 'background',
      model: { provider: 'local', model: 'test' },
    })
  const id = 'shangxueink/bilibili-browse'
  const ctx = await createPluginContext(
    {
      id,
      instanceId: id + '@demo',
      ask: generate,
      settings: () => ({}),
      log: {},
      onDispose() {},
      on: () => () => {},
    },
    { llm: { generate } },
  )
  await Promise.all([ctx.ask('test'), ctx.llm.generate({ text: 'test' })])
  usage.recordSessionUsage('browse', 'system:ext-' + id + ':task#qq/adapter-onebot', {
    seq: 1,
    type: 'assistant/message',
    data: { turn: 1, step: 1, usage: { inputTokens: 50 } },
  })
  for (const task of ['intent', 'gate', 'review', 'act']) {
    usage.recordUsage({
      module: 'autotelic-' + task + ':' + task + '#qq/adapter-onebot（后台）',
      usage: { inputTokens: 10 },
    })
  }
  const { modules } = await snap()
  const row = modules.find((r) => r.moduleId === id)
  assert.equal(row.totalTokens, 350)
  assert.equal(row.runs, 3)
  assert.equal(modules.find((r) => r.moduleId === 'autotelic').totalTokens, 40)
  assert.equal(usage.moduleLabel('purpose-score:score#qq/adapter-onebot（后台）'), '目的引擎')
  assert.equal(usage.moduleLabel('system:ext-@author/plugin@one:key#qq/bot'), '@author/plugin')
  assert.equal(usage.moduleLabel('chat-tools'), '聊天')
})

test('聊天请求只结算一次，分项含缓存与输出，区间加总守恒且不落聊天原文', async () => {
  const { sessionStreamProxy } = await import('../../src/core/llm/usage/proxy.ts')
  const context = createContextUsage(
    () => [],
    undefined,
    () => '独特人设',
  )
  const before = await snap()
  const chat = 'group:1#qq/demo'
  const hook = sessionStreamProxy(
    () => chat,
    undefined,
    context.observe,
    undefined,
    undefined,
    context.remember,
  )
  const session = { id: 'room' }
  const request = {
    sessionId: session.id,
    toolHistory: { tools: [], updates: [] },
    system: '系统指令独特人设',
    messages: [
      { role: 'user', source: { kind: 'runtime-context' }, content: '环境' },
      {
        role: 'user',
        source: { kind: 'aurabot' },
        content: [
          { type: 'text', text: '<message>群友原文</message><message role="bot">自己</message>' },
        ],
      },
      { role: 'assistant', content: '旧回答' },
      { role: 'tool', content: [{ type: 'text', text: '工具私密结果' }] },
    ],
    tools: [{ name: 'shell' }],
  }
  const actual = { inputTokens: 200, cacheReadTokens: 300, cacheWriteTokens: 10, outputTokens: 19 }
  const stream = hook(request, async function* () {
    yield { type: 'usage', usage: actual }
  })
  for await (const _ of stream) {
  }
  const event = { seq: 1, type: 'assistant/message', data: { turn: 1, step: 1, usage: actual } }
  const parts = context.settle(session, event)
  assert.equal(parts.speakers, 2)
  assert.equal(parts.persona, 2)
  assert.equal(parts.system, 3)
  usage.recordSessionUsage(session.id, chat, { ...event, parts })
  const after = await snap()
  assert.equal(after.tokens - before.tokens, 529)
  assert.equal(after.runs - before.runs, 1)
  const r = await usage.usageReport()
  for (const range of [r.current, r.ranges.today]) {
    assert.ok(range.chatParts.persona && range.chatParts.history && range.chatParts.definitions && range.chatParts.results)
    assert.equal(
      Object.values(range.chatParts).reduce((sum, n) => sum + n, 0),
      range.byModule.find((m) => m.key === '聊天').totalTokens,
    )
    assert.doesNotMatch(JSON.stringify(range), /群友原文|独特人设|工具私密结果/)
  }
  const fallback = context.settle(
    {
      id: 'fallback',
      requestHeader: () => ({ config: { system: request.system }, tools: request.tools }),
      deriveMessages: () => [...request.messages, { role: 'assistant', content: '刚收到的结果' }],
    },
    event,
  )
  assert.deepEqual(fallback, parts)
})

test('插件并发复用同一请求服务时独立归属，命中缓存已包含在输入中', async () => {
  const { providerFetch } = await import('../../src/core/llm/usage/proxy.ts')
  const { caller } = await import('../../src/core/llm/caller.ts')
  const request = providerFetch({ module: '生图' }, async () =>
    Response.json({
      usage: {
        prompt_tokens: 100,
        prompt_tokens_details: { cached_tokens: 40 },
        completion_tokens: 6,
      },
    }),
  )
  const names = ['community/first', 'community/second']
  await Promise.all(
    names.map((name) =>
      caller.run(name + '@one', async () => {
        const response = await request('https://example.invalid')
        await response.json()
      }),
    ),
  )
  const { modules } = await snap()
  for (const name of names) {
    const row = modules.find((m) => m.moduleId === name)
    assert.equal(row.cachedTokens, 40)
    assert.equal(row.totalTokens, 106)
    assert.equal(row.runs, 1)
  }
})

test('工具后续调用按注册插件归属，旧聊天输入不补造分项', async () => {
  const get = async () => (await usage.usageReport({ range: 'today' })).current
  const before = await get()
  const emit = (event) => usage.recordSessionUsage('stats-tool-owner', 'group:1#qq/demo', event)
  emit({
    seq: 1,
    type: 'tool/call',
    owner: 'community/feed',
    data: { name: 'bili_watch', turn: 1 },
  })
  emit({
    seq: 2,
    type: 'assistant/message',
    data: { turn: 1, step: 2, usage: { inputTokens: 76 } },
  })
  emit({
    seq: 3,
    type: 'assistant/message',
    data: { turn: 2, step: 1, usage: { inputTokens: 45, outputTokens: 8 } },
  })
  const after = await get()
  assert.equal(after.byModule.find((row) => row.moduleId === 'community/feed').totalTokens, 76)
  assert.equal(after.chatParts.unknown - before.chatParts.unknown, 45)
  assert.equal(after.chatParts.output - before.chatParts.output, 8)
  assert.equal(after.totalTokens - before.totalTokens, 129)
})

test('主动私聊按收件人记录决策和生成，不从系统会话或消息内容推断联系人', async () => {
  const dsh = fakeDsh([
    { type: 'text-delta', index: 0, text: '好' },
    { type: 'usage', usage: { inputTokens: 90, outputTokens: 10 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  const call = (id, task) => askModel(dsh, {
    module: 'purpose', text: '私聊内容不应出现在用量里', system: '保密设定和指令',
    usageContext: { target: { type: 'private', id, botId: 'test', platform: 'qq' }, task, persona: '保密设定' },
    model: { provider: 'local', model: 'example' },
  })
  await Promise.all([call('100', '生成私聊'), call('200', '私聊决策'), call('100', '私聊决策')])
  await usage.recordUsage({ module: 'purpose', chat: 'system:purpose:old#qq/test', usage: { inputTokens: 3 } })
  const { details } = (await snap()).modules.find(m => m.moduleId === 'purpose')
  assert.deepEqual(details.rooms.map(r => [r.id, r.totalTokens]), [['100', 200], ['200', 100], ['', 3]])
  assert.equal(details.tasks[0].key, '私聊决策')
  assert.ok(details.parts.persona > 0)
  assert.equal(details.parts.unknown, 3)
  assert.doesNotMatch(JSON.stringify(details), /私聊内容|保密设定|system:purpose/)
})
