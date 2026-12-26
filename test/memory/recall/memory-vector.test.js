import { registerQueriesTests } from './memory-vector-queries.cases.js'
import { testDatabase } from '../../helpers/database.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../../../src/core/config/index.ts'
import { initUsage, closeUsage, usageReport } from '../../../src/core/llm/usage/usage.ts'
import { createVectorIndex } from '../../../packages/modules/memory/engine/vector/index.ts'
import { createMemoryStore } from '../../helpers/memory-engine.js'
import { installMemory } from '../../helpers/memory-plugin.js'
import { tempV2Dir } from '../../helpers/v2-data.js'
import { cleanupDir } from '../../helpers/cleanup.js'

const OWNER = '10000001'
const FRIEND = '30000001'
const log = { info() {}, warn() {}, debug() {} }

function setup(t, fetchImpl) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-vector-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    memory: {
      dailyConsolidate: false,
      vector: {
        enabled: true,
        baseUrl: 'http://localhost:1234/v1/',
        model: 'fake',
        apiKey: '秘密密钥',
        batchSize: 32,
        queryTimeoutMs: 2000,
      },
    },
  })
  const hub = {
    chatLogDays: () => [],
    chatLogOf: () => [],
    speakersOf: () => [FRIEND],
    turnSenders: () => [FRIEND],
  }
  const calls = []
  const fake =
    fetchImpl ||
    (async (url, options) => {
      const body = JSON.parse(options.body)
      calls.push({ url, options, body })
      const vectorOf = (text) =>
        /宠物|橘猫|猫毛|小猫/.test(text)
          ? [1, 0, 0]
          : /医院|护士/.test(text)
            ? [0, 1, 0]
            : [0, 0, 1]
      return {
        ok: true,
        json: async () => ({
          data: body.input.map((text, index) => ({ index, embedding: vectorOf(text) })).reverse(),
        }),
      }
    })
  const index = () => createVectorIndex({ getConfig: () => cfg, log, fetchImpl: fake })
  const store = () => createMemoryStore({ getConfig: () => cfg, hub, log, fetchImpl: fake })
  t.after(() => {
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
    cleanupDir(dir)
  })
  return { dir, cfg, hub, calls, fake, index, store }
}

const items = () => [
  { id: 'cat', text: '小明养了一只橘猫叫年糕', about: FRIEND, importance: 0.6, at: Date.now() },
  { id: 'nurse', text: '阿花在杭州当护士', about: FRIEND, importance: 0.6, at: Date.now() },
]

registerQueriesTests({ setup, items, FRIEND, OWNER, log })

test('并发的同一查询共用一次请求，配置变化后不会缓存旧响应', async (t) => {
  let calls = 0,
    reply
  const s = setup(t, () => {
    calls++
    return new Promise((resolve) => {
      reply = resolve
    })
  })
  const vector = s.index()
  const first = vector.queryVector('宠物')
  const second = vector.queryVector('宠物')
  assert.equal(calls, 1)
  s.cfg.memory.vector.model = 'new-model'
  reply({ ok: true, json: async () => ({ data: [{ embedding: [1, 0] }] }) })
  assert.equal(await first, null)
  assert.equal(await second, null)
  const third = vector.queryVector('宠物')
  assert.equal(calls, 2)
  reply({ ok: true, json: async () => ({ data: [{ embedding: [0, 1] }] }) })
  assert.deepEqual(await third, [0, 1])
  s.cfg.memory.vector.enabled = false
  assert.equal(await vector.queryVector('宠物'), null, '关闭后不能命中旧查询缓存')
})

test('同步期间删除或修改记忆不会把旧文字的向量写回', async (t) => {
  let finish
  const started = new Promise((resolve) => {
    finish = resolve
  })
  let reply
  const s = setup(t, async () => {
    finish()
    return new Promise((resolve) => {
      reply = resolve
    })
  })
  const vector = s.index()
  const original = items()
  const live = structuredClone(original)
  const pending = vector.sync(original, () => live)
  await started
  live[0].text = '内容已改'
  live.splice(1, 1)
  reply({ ok: true, json: async () => ({ data: [{ embedding: [1, 0] }, { embedding: [0, 1] }] }) })
  await pending
  assert.deepEqual(vector.validIds(live), [])
})

test('切换模型后旧请求返回不会污染新模型的冷却状态', async (t) => {
  let firstReply,
    calls = 0
  const s = setup(t, () => {
    calls++
    return calls === 1
      ? new Promise((resolve) => {
          firstReply = resolve
        })
      : Promise.resolve({ ok: false })
  })
  const vector = s.index()
  const old = vector.queryVector('旧请求')
  s.cfg.memory.vector.model = 'new-model'
  for (let i = 0; i < 3; i++) assert.equal(await vector.queryVector('新请求' + i), null)
  assert.equal(calls, 4)
  firstReply({ ok: true, json: async () => ({ data: [{ embedding: [1, 0] }] }) })
  assert.equal(await old, null)
  assert.equal(await vector.queryVector('仍在冷却'), null)
  assert.equal(calls, 4)
})

test('查询超时最多两秒，连续三次失败冷却十分钟，warn 带超时原因及时间', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  let calls = 0
  const messages = []
  const s = setup(t, () => {
    calls++
    return new Promise(() => {})
  })
  const vector = createVectorIndex({
    getConfig: () => s.cfg,
    log: { warn: (...a) => messages.push(a.join(' ')) },
    fetchImpl: s.fake,
  })
  for (let i = 0; i < 3; i++) {
    const pending = vector.queryVector('问题' + i)
    t.mock.timers.tick(2000)
    assert.equal(await pending, null)
  }
  assert.equal(calls, 3)
  assert.equal(await vector.queryVector('冷却中'), null)
  assert.equal(calls, 3)
  assert.equal(messages.length, 3)
  assert.match(messages[0], /请求超时/)
  assert.equal(vector.status().lastError, '请求超时')
  assert.equal(vector.status().lastErrorAt, Date.now())
  t.mock.timers.tick(10 * 60_000)
  const retry = vector.queryVector('恢复后')
  t.mock.timers.tick(2000)
  assert.equal(await retry, null)
  assert.equal(calls, 4)
})

test('自动回忆和 recall_memory 工具都使用向量，失败时保留关键词', async (t) => {
  let broken = false
  const s = setup(t)
  const fetchImpl = (...args) => (broken ? Promise.reject(new Error('秘密密钥')) : s.fake(...args))
  let prompt, builder, tick
  const notes = []
  t.mock.method(globalThis, 'fetch', fetchImpl)
  const mem = await installMemory(t, {
    append: (room, text) => notes.push({ room, text }),
    cfg: s.cfg,
    hub: s.hub,
    log,
    on: (event, fn) => {
      if (event === 'prompt') prompt ??= fn
    },
    tool: (fn) => {
      builder = fn
    },
    setInterval: (fn, ms) => {
      if (ms === 60_000) tick = fn
    },
  })
  await mem.add({
    text: '小明养了一只橘猫叫年糕',
    about: FRIEND,
    chatId: `private:${FRIEND}#qq/adapter-onebot`,
  })
  await mem.add({
    text: '阿花在杭州当护士',
    about: FRIEND,
    chatId: `private:${FRIEND}#qq/adapter-onebot`,
  })
  await tick()
  const chat = { kind: 'private', chatId: `private:${FRIEND}#qq/adapter-onebot`, userId: FRIEND }
  const content = [{ type: 'text', text: '他有宠物吗' }]
  const injected = await prompt(content, { chat, queryText: '他有宠物吗' })
  assert.equal(injected[0].text, '他有宠物吗')
  assert.equal(notes.length, 1)
  assert.equal(notes[0].room, chat.chatId)
  assert.match(notes[0].text, /橘猫/)
  const tool = builder({ chat, sessionId: 's' }).find((x) => x.name === 'aura-tool-recall_memory')
  assert.match((await tool.execute({ query: '谁在医院上班' })).message, /护士/)
  broken = true
  assert.match((await tool.execute({ query: '杭州' })).message, /护士/)
  s.cfg.memory.vector.enabled = false
  assert.equal(mem.stats().vector, 2, '关闭检索后仍显示已同步数量')
  assert.match((await tool.execute({ query: '杭州' })).message, /护士/)
})

test('服务地址误填完整 /embeddings 时自动去掉，不拼成双路径', async (t) => {
  const s = setup(t)
  s.cfg.memory.vector.baseUrl = 'http://localhost:1234/v1/embeddings'
  await s.index().embed(['x'])
  assert.equal(s.calls.at(-1).url, 'http://localhost:1234/v1/embeddings')
})

test('自定义请求头、维度、批量、base64 向量；状态/测试/重建', async (t) => {
  const s = setup(t)
  const v = s.cfg.memory.vector
  v.headers = 'X-Api-Key: header-key\nAuthorization: Custom token'
  v.dimensions = 3
  v.batchSize = 2
  const calls = []
  const fake = async (url, options) => {
    const body = JSON.parse(options.body)
    calls.push({ url, options, body })
    const vec = Buffer.from(new Float32Array([1, 0, 0]).buffer).toString('base64')
    return {
      ok: true,
      json: async () => ({ data: body.input.map((_, index) => ({ index, embedding: vec })) }),
    }
  }
  const vector = createVectorIndex({ getConfig: () => s.cfg, log, fetchImpl: fake })
  const facts = [1, 2, 3].map((i) => ({ id: String(i), text: '小猫' + i }))
  await vector.sync(facts)
  assert.equal(calls[0].body.input.length, 2, '按 batchSize 分批')
  assert.equal(calls[0].body.dimensions, 3)
  assert.equal(calls[0].options.headers['X-Api-Key'], 'header-key')
  assert.equal(calls[0].options.headers.Authorization, 'Custom token', '自定义 Authorization 优先')
  assert.equal(vector.validIds(facts).length, 2)
  await vector.sync(facts)
  assert.equal(vector.validIds(facts).length, 3)
  assert.equal(vector.status(facts).indexed, 3)
  assert.equal(vector.status(facts).dims, 3)
  const tested = await vector.test('测试')
  assert.equal(tested.dims, 3)
  assert.equal(vector.reset(), true)
  assert.equal(vector.validIds(facts).length, 0)
})

test('HTTP 失败写 warn 和面板统计，按关键词回退，成功清除失败状态', async (t) => {
  const messages = []
  let fail = false
  const s = setup(t)
  const fetchImpl = (...args) =>
    fail
      ? Promise.resolve({
          ok: false,
          status: 401,
          json: async () => {
            assert.fail('不能读取错误正文')
          },
        })
      : s.fake(...args)
  let prompt
  const notes = []
  t.mock.method(globalThis, 'fetch', fetchImpl)
  const mem = await installMemory(t, {
    append: (room, text) => notes.push({ room, text }),
    cfg: s.cfg,
    hub: s.hub,
    log: { debug() {}, info() {}, warn: (...args) => messages.push(args.join(' ')) },
    on: (event, fn) => {
      if (event === 'prompt') prompt ??= fn
    },
  })
  await mem.add({
    text: '阿花在杭州当护士',
    about: FRIEND,
    chatId: `private:${FRIEND}#qq/adapter-onebot`,
  })
  await mem.tick()
  fail = true
  const chat = { kind: 'private', chatId: `private:${FRIEND}#qq/adapter-onebot`, userId: FRIEND }
  const injected = await prompt([{ type: 'text', text: '杭州' }], { chat, queryText: '杭州' })
  assert.equal(injected[0].text, '杭州')
  assert.equal(notes.length, 1)
  assert.equal(notes[0].room, chat.chatId)
  assert.match(notes[0].text, /护士/)
  assert.equal(messages.length, 1)
  assert.match(messages[0], /HTTP 401 Unauthorized/)
  assert.equal(mem.stats().vectorLastError, 'HTTP 401 Unauthorized')
  assert.ok(mem.stats().vectorLastErrorAt > 0)
  fail = false
  await prompt([{ type: 'text', text: '杭州' }], { chat, queryText: '杭州' })
  assert.equal(messages.length, 1)
  assert.equal(mem.stats().vectorLastError, '')
  assert.equal(mem.stats().vectorLastErrorAt, null)
})

test('网络失败保留原始 message 及 cause.code，隐藏请求中的凭证和文字', async (t) => {
  const messages = []
  const s = setup(t, async () => {
    throw new Error(
      'fetch failed 秘密密钥 custom-token 私密问题 https://user:pass@host/?key=query-token',
      { cause: { code: 'ECONNREFUSED' } },
    )
  })
  s.cfg.memory.vector.headers = 'Authorization: Bearer custom-token'
  const index = createVectorIndex({
    getConfig: () => s.cfg,
    log: { warn: (message) => messages.push(message) },
    fetchImpl: s.fake,
  })
  assert.equal(await index.queryVector('私密问题'), null)
  assert.match(index.status().lastError, /fetch failed.*ECONNREFUSED/)
  assert.match(messages[0], /fetch failed.*ECONNREFUSED/)
  assert.doesNotMatch(messages[0], /秘密密钥|custom-token|私密问题|user:pass|query-token/)
  s.cfg.memory.vector.model = 'new-model'
  assert.equal(index.status().lastErrorAt, null)
})

test('一次远程请求只计一笔；两条输入不重复计数，缓存命中不收费', async (t) => {
  const s = setup(t, async (_, opt) => ({
    ok: true,
    json: async () => ({
      usage: { prompt_tokens: 15, total_tokens: 15 },
      data: JSON.parse(opt.body).input.map((_, index) => ({ index, embedding: [1, 0] })),
    }),
  }))
  const storage = await testDatabase(t)
  initUsage(() => storage)
  try {
    const index = s.index()
    await index.sync(items())
    await index.queryVector('猫')
    await index.queryVector('猫')
    const [r] = (await usageReport({ range: 'all' })).current.byMemoryTask
    assert.equal(r.key, '生成记忆向量')
    assert.equal(r.runs, 2)
    assert.equal(r.totalTokens, 30)
  } finally {
    closeUsage()
  }
})
