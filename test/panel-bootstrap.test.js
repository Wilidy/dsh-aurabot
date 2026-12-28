// 面板首屏读取与 /save 保存回执回归测试。
//
// 被测改动（feat/panel-firstscreen）：
//   · src/core/config.js：configRevision() / commitConfig(cfg, previous)（值不变不递增）
//   · src/core/modules.js：summarizeModules()（纯内存摘要）与 navigationRevision()（启停/失败递增）
//   · src/host.js：bootId、轻量 GET（未就绪 503 BOOTSTRAPPING、connections 只读缓存无探测）、
//     /save 回执新增 bootId / configRevision / committedPaths / unchangedPaths（RFC6901 路径）
//
// 启动方式对齐 test/panel-access-gate.test.js：AURABOT_DATA_DIR 隔离 + createFakeDsh。
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createFakeDsh } from './helpers/fake-dsh.js'

const OWNER = '10000001'
const BOT = '20000002'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const FIRSTSCREEN_GETS = ['/panel/bootstrap', '/panel/pulse', '/panel/config', '/panel/overview']

let fake
let api
let dataDir
let tickWatchdog

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'aurabot-panel-firstscreen-'))
  process.env.AURABOT_DATA_DIR = dataDir
  process.env.AURABOT_WORKSPACE = join(dataDir, 'ws')
  mkdirSync(join(dataDir, 'ws'), { recursive: true })
  // 预置密钥字段（测 /panel/config 脱敏）；网关全部关死（autoStart/autoAttach=false、无地址），
  // 保证「轻量 GET 无探测」的断言干净——有探测也打不出去，但配合 fetch 计数一起验。
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    enabled: true,
    dryRun: true,
    setupDone: true,
    botQQ: BOT,
    ownerQQ: OWNER,
    ownerName: '主人',
    allow: { private: [OWNER], groups: [] },
    snowluma: { autoStart: false, autoAttach: false, dir: join(dataDir, 'no-snowluma'), webuiPassword: 'pw-secret-12345', httpToken: 'tok-secret-6789' },
    imageGen: { enabled: false, apiKey: 'img-key-98765' },
    voice: { engine: 'windows', autoChance: 0 },
    stickers: { autoChance: 0 },
  }))
  // 一个 setup 必炸的用户模块：导航摘要里应出现 availability=error
  const broken = join(dataDir, 'modules', 'broken-mod')
  mkdirSync(broken, { recursive: true })
  writeFileSync(join(broken, 'index.mjs'), "export default { id: 'broken-mod', name: '坏模块', setup() { throw new Error('boom-测试炸') } }\n")
  fake = createFakeDsh({ brain: async () => '嗯' })
  fake.ctx.webServer.port = 5123
  const host = await import('../src/host.js')
  delete fake.ctx.interval
  assert.ok(!host.inject.includes('timer'))
  const originalSetInterval = globalThis.setInterval
  globalThis.setInterval = (fn, ms, ...args) => {
    if (ms === 30_000) {
      tickWatchdog = fn
      return { [Symbol.toPrimitive]: () => 0, unref () {}, refresh () {} }
    }
    return originalSetInterval(fn, ms, ...args)
  }
  try {
    api = host.apply(fake.ctx)
  } finally {
    globalThis.setInterval = originalSetInterval
  }
  await api.ready.catch(() => {})
})

after(async () => {
  try { fake.dispose() } catch (e) {}
  try { await api?.dispose?.() } catch (e) {}
})

// ---- 小工具：自带 header 捕获的原始调用（fake.call 的 res 不记 header，测 no-store 用它） ----
async function callRaw(path, { method, headers = {}, body, response = {}, events = new EventEmitter(), socket } = {}) {
  const full = '/aurabot/api' + path.split('?')[0]
  const r = fake.routes.get(full)
  assert.ok(r, `路由没注册：${path}`)
  let out = ''
  let status = 200
  const resHeaders = {}
  const req = {
    url: '/aurabot/api' + path,
    headers: { host: '127.0.0.1:5123', ...headers },
    method: method || (body != null ? 'POST' : 'GET'),
    ...(socket ? { socket: { remoteAddress: socket } } : {}),
    async *[Symbol.asyncIterator]() { if (body) yield JSON.stringify(body) },
  }
  const res = {
    get destroyed() { return response.destroyed },
    get writableEnded() { return response.writableEnded },
    get writable() { return response.writable },
    set statusCode(v) { status = v },
    get statusCode() { return status },
    setHeader(k, v) { resHeaders[k.toLowerCase()] = v },
    once(event, fn) { events.once(event, fn) },
    removeListener(event, fn) { events.removeListener(event, fn) },
    end(s) { out = s; events.emit('finish'); events.emit('close') },
  }
  await r.handler(req, res)
  let json = null
  try { json = JSON.parse(out) } catch (e) {}
  return { status, headers: resHeaders, json, raw: () => out }
}

const get = (path) => fake.call(path)
const jsonOf = async (path) => (await fake.call(path)).json()

const hostSource = () => readFileSync(new URL('../src/host.js', import.meta.url), 'utf8')

test('断联通知写接口拒绝 GET 和 HEAD，绑定状态只读 GET', async () => {
  for (const path of ['/panel/notice-test', '/panel/qq-bind/start', '/panel/qq-bind/confirm', '/panel/qq-bind/cancel']) {
    for (const method of ['GET', 'HEAD']) {
      const r = await callRaw(path, { method })
      assert.equal(r.status, 405, `${method} ${path}`)
      assert.equal(r.headers.allow, 'POST')
    }
  }
  const state = await callRaw('/panel/qq-bind/status', { method: 'POST' })
  assert.equal(state.status, 405)
  assert.equal(state.headers.allow, 'GET')
})

// ================= 1. 三接口契约 =================

test('bootstrap：字段齐全，bootId 是 UUID，三条 GET 同一 bootId', async () => {
  const b = await jsonOf('/panel/bootstrap')
  for (const k of ['ok', 'bootId', 'configRevision', 'version', 'setupDone', 'controls', 'connections', 'modulesReady', 'navigationRevision', 'modules']) {
    assert.ok(Object.hasOwn(b, k), `bootstrap 缺字段 ${k}`)
  }
  assert.equal(b.ok, true)
  assert.match(b.bootId, UUID_RE, 'bootId 应是 UUID')
  assert.equal(b.setupDone, true)
  assert.equal(b.modulesReady, true, 'boot 完成后 modulesReady 应为 true')

  const p = await jsonOf('/panel/pulse')
  for (const k of ['ok', 'bootId', 'configRevision', 'navigationRevision', 'setupDone', 'controls', 'connections']) {
    assert.ok(Object.hasOwn(p, k), `pulse 缺字段 ${k}`)
  }
  const c = await jsonOf('/panel/config')
  for (const k of ['ok', 'bootId', 'configRevision', 'config']) assert.ok(Object.hasOwn(c, k), `config 缺字段 ${k}`)

  assert.equal(p.bootId, b.bootId, '同一实例三条 GET 的 bootId 一致')
  assert.equal(c.bootId, b.bootId)
  assert.equal(p.configRevision, b.configRevision)
  assert.equal(p.navigationRevision, b.navigationRevision)
})

test('bootstrap：controls 是四个开关的显示值（试运行口径：debug 开时 dryRun 显示为关）', async () => {
  const { controls } = await jsonOf('/panel/bootstrap')
  assert.deepEqual(controls, { enabled: true, dryRun: true, debug: false, safeMode: false })
})

test('connections：只读快照，网关没配时 stage=unconfigured，不连接', async () => {
  const { connections } = await jsonOf('/panel/pulse')
  assert.ok(Array.isArray(connections) && connections.length >= 1, 'connections 要是数组')
  const qq = connections.find((c) => c.platform === 'qq')
  assert.ok(qq, '要有 qq 连接项')
  for (const k of ['platform', 'instanceId', 'enabled', 'stage', 'verified', 'reason', 'login', 'warmupSeconds']) {
    assert.ok(Object.hasOwn(qq, k), `connections.qq 缺字段 ${k}`)
  }
  // 没配网关时：SnowLuma 未装是 disconnected / 完全没配是 unconfigured（两者都算「没连上」）
  assert.ok(['unconfigured', 'disconnected'].includes(qq.stage), `没配网关时应是 unconfigured/disconnected，实际 ${qq.stage}`)
  assert.equal(qq.verified, false)
  assert.equal(qq.login, null, '未核验时 login 必须是 null（不回登录信息）')
})

test('/panel/config 走 publicConfig 脱敏：密钥不回原文，只回 *Set 标记', async () => {
  const { config } = await jsonOf('/panel/config')
  assert.equal(config.snowluma.webuiPassword, '', 'webuiPassword 不能回原文')
  assert.equal(config.snowluma.webuiPasswordSet, true, '要回 webuiPasswordSet=true 告诉面板已设置')
  assert.equal(config.snowluma.httpToken, '')
  assert.equal(config.snowluma.httpTokenSet, true)
  assert.equal(config.platforms.qq.webuiPassword, '', '派生到平台实例的控制台密码也要脱敏')
  assert.equal(config.platforms.qq.webuiPasswordSet, true)
  assert.equal(config.imageGen.apiKey, '')
  assert.equal(config.imageGen.apiKeySet, true)
  assert.equal(Object.hasOwn(config, 'ownerAuthorization'), false, '主人授权内部记录不能回面板')
  // 脱敏结果与直接调 publicConfig 一致（面板草稿的唯一来源就是它）
  const { publicConfig } = await import('../src/core/config.js')
  assert.deepEqual(config, publicConfig(api.getConfig()))
})

test('bootstrap 仅在显式请求时合并同一实例和版本的脱敏配置', async () => {
  assert.equal(Object.hasOwn((await callRaw('/panel/bootstrap')).json, 'config'), false)
  assert.equal(Object.hasOwn((await callRaw('/panel/bootstrap?config=0')).json, 'config'), false)
  const { status, headers, json, raw } = await callRaw('/panel/bootstrap?config=1')
  const config = await jsonOf('/panel/config')
  assert.equal(status, 200)
  assert.equal(headers['cache-control'], 'no-store')
  assert.match(headers['server-timing'], /^aurabot-bootstrap;dur=\d+\.\d{2}$/)
  assert.equal(json.bootId, config.bootId)
  assert.equal(json.configRevision, config.configRevision)
  assert.equal(json.setupDone, config.config.setupDone)
  assert.deepEqual(json.config, config.config)
  assert.equal(Object.hasOwn(json.config, 'ownerAuthorization'), false)
  assert.equal(/pw-secret-12345|tok-secret-6789|img-key-98765/.test(raw()), false, '合并响应不能返回密钥原文')
})

test('完成向导后的合并 bootstrap 只读取四项内存统计', async (t) => {
  const original = api.getConfig()
  t.after(() => api.setConfig(original))
  const counts = { received: 12, sent: 2, voice: 0, stickers: 4 }
  let data = { ...counts, errors: 1, day: 'today' }
  const stats = t.mock.method(api.hub, 'stats', () => data)
  const sessions = t.mock.method(api.hub, 'panelSessionSummary')
  for (const path of ['/panel/bootstrap', '/panel/bootstrap?config=0', '/panel/pulse', '/panel/config']) {
    assert.equal(Object.hasOwn(await jsonOf(path), 'overviewStats'), false)
  }
  assert.equal(stats.mock.callCount(), 0)
  assert.deepEqual((await jsonOf('/panel/bootstrap?config=1')).overviewStats, counts)
  data = { ...data, voice: NaN }
  assert.equal(Object.hasOwn(await jsonOf('/panel/bootstrap?config=1'), 'overviewStats'), false)
  assert.equal(stats.mock.callCount(), 2)

  api.setConfig({ ...original, setupDone: false })
  const pendingSetup = await jsonOf('/panel/bootstrap?config=1')
  assert.equal(pendingSetup.setupDone, false)
  assert.equal(Object.hasOwn(pendingSetup, 'overviewStats'), false)
  assert.equal(stats.mock.callCount(), 2)
  assert.equal(sessions.mock.callCount(), 0)
})

test('首屏计时由合法关联 ID 开启，仅保留指定路由的计时元数据', async () => {
  const routes = [
    ['/panel/bootstrap?config=1&', 'startuptrace001'],
    ['/panel/config?', 'startuptrace002'],
    ['/panel/overview?', 'startuptrace003'],
  ]
  for (const [route, traceId] of routes) {
    const r = await callRaw(route + 'trace=' + traceId + '&opaque=ignored-value', {
      headers: { authorization: 'Bearer ignored-secret' },
    })
    assert.equal(r.status, 200)
    assert.equal(r.headers['x-aurabot-trace-id'], traceId)
    assert.equal(r.headers['cache-control'], 'no-store')
  }
  const pulse = await callRaw('/panel/pulse?trace=startuptrace004')
  assert.equal(pulse.headers['x-aurabot-trace-id'], undefined)
  const invalid = await callRaw('/panel/bootstrap?trace=bad%0Astartuptrace')
  assert.equal(invalid.headers['x-aurabot-trace-id'], undefined)
  const bare = await callRaw('/panel/bootstrap?config=1')
  assert.equal(bare.headers['x-aurabot-trace-id'], undefined)

  const metrics = await callRaw('/panel/timing')
  assert.equal(metrics.headers['cache-control'], 'no-store')
  assert.doesNotMatch(metrics.raw(), /ignored-value|ignored-secret|pw-secret-12345|bad|startuptrace004/)
  for (const [route, traceId] of routes) {
    const entries = metrics.json.entries.filter((entry) => entry.traceId === traceId)
    assert.deepEqual(entries.map((entry) => entry.event), ['enter', 'finish'])
    assert.ok(entries.every((entry) => entry.path === route.split('?')[0]))
    const [enter, finish] = entries
    assert.deepEqual(Object.keys(enter).sort(), ['at', 'elapsedMs', 'event', 'path', 'traceId'])
    assert.deepEqual(Object.keys(finish).sort(), ['at', 'elapsedMs', 'event', 'path', 'status', 'traceId'])
    assert.ok(Number.isInteger(enter.at) && Number.isInteger(finish.at))
    assert.equal(enter.elapsedMs, 0)
    assert.ok(finish.elapsedMs >= 0)
    assert.equal(finish.status, 200)
  }
})

test('合并首屏配置和计时查询均经过现有面板访问闸', async () => {
  const traceId = 'blockedtrace001'
  for (const caller of [{ headers: { host: 'unexpected.example' } }, { socket: '203.0.113.7' }]) {
    const bootstrap = await callRaw('/panel/bootstrap?config=1&trace=' + traceId, caller)
    assert.equal(bootstrap.status, 403)
    assert.equal(Object.hasOwn(bootstrap.json, 'config'), false)
    assert.equal(Object.hasOwn(bootstrap.json, 'overviewStats'), false)
    assert.equal(bootstrap.headers['x-aurabot-trace-id'], undefined)
    const metrics = await callRaw('/panel/timing', caller)
    assert.equal(metrics.status, 403)
    assert.equal(Object.hasOwn(metrics.json, 'entries'), false)
  }
  const { entries } = await jsonOf('/panel/timing')
  assert.equal(entries.some((entry) => entry.traceId === traceId), false)
})

test('首屏 GET 都带 no-store（面板状态绝不能被缓存）', async () => {
  for (const p of FIRSTSCREEN_GETS) {
    const r = await callRaw(p)
    assert.equal(r.status, 200)
    assert.equal(r.headers['cache-control'], 'no-store', `${p} 必须带 cache-control: no-store`)
  }
})

test('只有 bootstrap 回传宿主侧 Server-Timing，供桌面端分离排队与处理耗时', async () => {
  for (const path of FIRSTSCREEN_GETS) {
    const { status, headers, json } = await callRaw(path)
    assert.equal(status, 200)
    assert.equal(json.ok, true)
    if (path === '/panel/bootstrap') assert.match(headers['server-timing'], /^aurabot-bootstrap;dur=\d+\.\d{2}$/)
    else assert.equal(headers['server-timing'], undefined)
  }
})

test('响应已关闭时不会再构建或编码 bootstrap', async (t) => {
  let summarized = 0
  let serialized = 0
  t.mock.method(api.modules, 'summarizeModules', () => {
    summarized++
    return {
      navigationRevision: 1,
      modules: { toJSON() { serialized++; return [] } },
    }
  })
  const closed = await callRaw('/panel/bootstrap?config=1', { response: { writableEnded: true } })
  assert.equal(closed.raw(), '')
  assert.deepEqual(closed.headers, {})
  assert.equal(summarized, 0)
  assert.equal(serialized, 0)

  const open = await callRaw('/panel/bootstrap?config=1')
  assert.deepEqual(open.json.modules, [])
  assert.equal(summarized, 1)
  assert.equal(serialized, 1)
})

// ================= 2. 503 BOOTSTRAPPING =================

test('首屏路由都先过 bootstrapping 闸（静态契约），就绪后 200（动态）', async () => {
  const src = hostSource()
  // 闸本体：未就绪 → 503 + { ok:false, code:'BOOTSTRAPPING', bootId }
  assert.match(src, /const bootstrapping = \(res\) => \{[\s\S]{0,200}?panelCoreReady[\s\S]{0,200}?send\(res, 503, \{ ok: false, code: 'BOOTSTRAPPING', bootId \}\)/, '要有 503 BOOTSTRAPPING 闸')
  for (const p of FIRSTSCREEN_GETS) {
    assert.match(src, new RegExp(`route\\('${p.replace(/\//g, '\\/')}', async \\(req, res\\) => \\{\\s*if \\(bootstrapping\\(res\\)\\) return`), `${p} 必须先过 503 闸`)
  }
  assert.match(src, /panelCoreReady = true/, '要有就绪开关')
  // 动态：宿主就绪后绝不回 503
  for (const p of FIRSTSCREEN_GETS) {
    const r = await get(p)
    assert.equal(r.status, 200, `${p} 就绪后应是 200`)
    assert.notEqual(r.json().code, 'BOOTSTRAPPING')
  }
})

// ================= 3. 无探测隔离 =================

test('首屏 GET 不触发 SnowLuma 或 OneBot 网络探测', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('隔离测试不访问网络') })
  for (const path of FIRSTSCREEN_GETS) {
    const response = await get(path)
    assert.equal(response.status, 200, path)
    assert.equal(response.json().ok, true, path)
  }
  assert.equal(network.mock.callCount(), 0)
  // 顺手确认没把网关带起来：连接快照仍是非连接态
  const { connections } = await jsonOf('/panel/pulse')
  const qq = connections.find((c) => c.platform === 'qq')
  assert.ok(['unconfigured', 'disconnected', 'connecting'].includes(qq.stage), '轻量 GET 不允许触发网关连接')
})

test('会话索引为空或损坏时，概览仍返回其他摘要并能读取恢复后的会话', async (t) => {
  const { personaDataDir, personaNow } = await import('../src/persona/personas.js')
  const cfg = api.getConfig()
  const file = personaDataDir(cfg, personaNow(cfg), 'sessions.json')
  const original = existsSync(file) ? readFileSync(file) : null
  t.after(() => {
    if (original) writeFileSync(file, original)
    else if (existsSync(file)) unlinkSync(file)
  })
  mkdirSync(dirname(file), { recursive: true })
  for (const content of ['', '{"chats":', '[]']) {
    writeFileSync(file, content, 'utf8')
    const summary = await jsonOf('/panel/overview')
    assert.equal(summary.ok, true, summary.message)
    assert.equal(summary.sessionCount, 0)
    assert.deepEqual(summary.sessionTitles, {})
    assert.equal(typeof summary.stats.received, 'number')
    assert.equal(typeof summary.mood.value, 'number')
    assert.equal(typeof summary.stickers.count, 'number')
    assert.equal(readFileSync(file, 'utf8'), content, '摘要读取不修写会话文件')
  }
  writeFileSync(file, JSON.stringify({ chats: { 'private:10000001': { title: '恢复后的会话' } } }))
  const recovered = await jsonOf('/panel/overview')
  assert.equal(recovered.sessionCount, 1)
  assert.deepEqual(recovered.sessionTitles, { 'private:10000001': { title: '恢复后的会话' } })
})

test('详细状态的 SnowLuma 探测挂起时，概览摘要仍可独立返回', { timeout: 10000 }, async (t) => {
  const { bootId, overviewSummary } = await jsonOf('/panel/bootstrap')
  assert.equal(overviewSummary, true)
  const entered = Promise.withResolvers()
  const probe = Promise.withResolvers()
  t.mock.method(api.snowluma, 'detect', () => ({ installed: true }))
  t.mock.method(api.snowluma, 'running', () => {
    entered.resolve()
    return probe.promise
  })
  const legacySessions = t.mock.method(api.hub, 'sessions')
  t.mock.method(api.hub, 'panelSessionSummary', async () => ({
    sessionCount: 1,
    sessionTitles: { 'private:10000001': { title: '私聊会话' } },
  }))
  let detailDone = false
  const detail = jsonOf('/state').finally(() => { detailDone = true })
  try {
    await entered.promise
    const result = await jsonOf('/panel/overview')
    assert.equal(result.ok, true)
    assert.equal(result.bootId, bootId)
    assert.equal(result.sessionCount, 1)
    assert.deepEqual(result.sessionTitles, { 'private:10000001': { title: '私聊会话' } })
    assert.equal(typeof result.stats.received, 'number')
    assert.equal(typeof result.mood.value, 'number')
    assert.equal(typeof result.stickers.count, 'number')
    assert.equal(typeof result.outbox.count, 'number')
    for (const key of ['config', 'sessions', 'snowluma', 'onebot', 'modules']) assert.equal(Object.hasOwn(result, key), false)
    assert.equal(legacySessions.mock.callCount(), 0, '概览不应同步读取完整会话表')
    assert.equal(detailDone, false)
  } finally {
    probe.resolve(false)
    await detail
  }
})

test('概览会话摘要读取期间配置变更，不会把旧摘要标记成新版本', { timeout: 10000 }, async (t) => {
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const original = api.getConfig()
  let calls = 0
  t.mock.method(api.hub, 'panelSessionSummary', async () => {
    if (++calls === 1) {
      started.resolve()
      return pending.promise
    }
    return { sessionCount: 1, sessionTitles: { 'private:10000001': { title: '新快照' } } }
  })
  t.after(() => { pending.resolve({ sessionCount: 0, sessionTitles: {} }); api.setConfig(original) })
  const overview = jsonOf('/panel/overview')
  await started.promise
  api.setConfig({ ...original, ownerName: '概览切换测试' })
  const { configRevision } = await jsonOf('/panel/config')
  pending.resolve({ sessionCount: 0, sessionTitles: {} })
  const result = await overview
  assert.equal(result.ok, true)
  assert.equal(result.configRevision, configRevision)
  assert.equal(result.sessionCount, 1)
  assert.equal(result.sessionTitles['private:10000001'].title, '新快照')
  assert.equal(calls, 2)
})

test('断开的概览响应不再处理卡片，共用会话摘要的活跃请求照常完成', { timeout: 10000 }, async (t) => {
  const reading = Promise.withResolvers()
  const shared = Promise.withResolvers()
  const response = { destroyed: false }
  const events = new EventEmitter()
  const traceId = 'closetrace001'
  let readers = 0
  t.mock.method(api.hub, 'panelSessionSummary', () => {
    if (++readers === 2) reading.resolve()
    return shared.promise
  })
  const stats = t.mock.method(api.hub, 'stats')
  try {
    const closed = callRaw('/panel/overview?trace=' + traceId, { response, events })
    const open = callRaw('/panel/overview')
    await reading.promise
    const getStages = async () => (await jsonOf('/panel/timing')).entries.filter((entry) => entry.traceId === traceId)
    assert.deepEqual((await getStages()).map((entry) => entry.event), ['enter'])
    response.destroyed = true
    events.emit('close')
    shared.resolve({ sessionCount: 5, sessionTitles: {} })
    assert.equal((await closed).raw(), '')
    assert.equal((await open).json.sessionCount, 5)
    assert.equal(stats.mock.callCount(), 1)
    const stages = await getStages()
    assert.deepEqual(stages.map((entry) => entry.event), ['enter', 'close'])
    assert.ok(stages[1].elapsedMs >= 0)
    assert.equal(Object.hasOwn(stages[1], 'status'), false)
    assert.equal(events.listenerCount('finish'), 0)
  } finally { shared.resolve({ sessionCount: 0, sessionTitles: {} }) }
})

test('轻量首屏复用 SnowLuma 缓存，未知时返回空状态', async (t) => {
  const original = api.getConfig()
  api.setConfig({ ...original, gateway: 'snowluma', legacyQqEnabled: true, enabled: false })
  t.after(() => api.setConfig(original))
  let snapshot = { installed: true, running: true }
  t.mock.method(api.snowluma, 'statusSnapshot', () => snapshot)
  const detect = t.mock.method(api.snowluma, 'detect')
  const running = t.mock.method(api.snowluma, 'running')
  assert.deepEqual((await jsonOf('/panel/bootstrap')).snowluma, snapshot)
  assert.deepEqual((await jsonOf('/panel/pulse')).snowluma, snapshot)
  snapshot = null
  assert.equal((await jsonOf('/panel/pulse')).snowluma, null)
  assert.equal(detect.mock.callCount(), 0)
  assert.equal(running.mock.callCount(), 0)
})

test('面板活跃时看门狗续期 SnowLuma 缓存，关闭总开关或自动启动均可', async (t) => {
  const original = api.getConfig()
  const dir = join(dataDir, 'watchdog-snowluma')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.mjs'), '// test fixture')
  api.setConfig({ ...original, gateway: 'snowluma', enabled: false,
    snowluma: { ...original.snowluma, dir, autoStart: false, autoAttach: false } })
  t.after(() => api.setConfig(original))

  const openedAt = Date.now()
  let now = openedAt
  t.mock.method(Date, 'now', () => now)
  const checked = { installed: true, running: true }
  const firstProbe = Promise.withResolvers()
  let calls = 0
  const fetch = t.mock.method(globalThis, 'fetch', (url) => {
    assert.match(String(url), /^http:\/\/127\.0\.0\.1:\d+\/api\/status$/)
    return ++calls === 1 ? firstProbe.promise : Promise.resolve({ status: 200 })
  })
  const tick = async () => {
    tickWatchdog()
    await new Promise(setImmediate)
  }

  assert.equal((await jsonOf('/panel/bootstrap')).snowluma, null)
  assert.equal(fetch.mock.callCount(), 0)
  await tick()
  await tick()
  assert.equal(fetch.mock.callCount(), 1, '后台单飞，重复 tick 不会并发探测')
  assert.equal((await jsonOf('/panel/pulse')).snowluma, null)
  firstProbe.resolve({ status: 200 })
  await new Promise(setImmediate)
  assert.deepEqual((await jsonOf('/panel/pulse')).snowluma, checked)

  now = openedAt + 30_000
  await tick()
  assert.deepEqual((await jsonOf('/panel/pulse')).snowluma, checked)
  now = openedAt + 65_000
  assert.deepEqual((await jsonOf('/panel/pulse')).snowluma, checked)
  assert.equal(fetch.mock.callCount(), 2, '总开关关闭时后台仍会续期')

  api.setConfig({ ...api.getConfig(), enabled: true })
  await tick()
  now = openedAt + 98_000
  assert.deepEqual((await jsonOf('/panel/pulse')).snowluma, checked)
  await tick()
  now = openedAt + 131_000
  assert.deepEqual((await jsonOf('/panel/pulse')).snowluma, checked)
  assert.equal(fetch.mock.callCount(), 4, '自动启动关闭时也由后台续期')

  now += 65_000
  await tick()
  assert.equal(fetch.mock.callCount(), 4, '面板离开后停止额外的后台探测')
})

// ================= 4. 保存回执 =================

test('保存回执：正常保存 committedPaths 正确，版本恰好 +1', async () => {
  const revBefore = (await jsonOf('/panel/pulse')).configRevision
  const r = (await fake.call('/save', { voice: { engine: 'http', http: { urlTemplate: 'http://127.0.0.1:9/tts?text={text}' } } })).json()
  assert.equal(r.ok, true)
  assert.match(r.bootId, UUID_RE, '保存回执也要带 bootId')
  assert.ok(r.committedPaths.includes('/voice/engine'), `committedPaths 应含 /voice/engine，实际 ${JSON.stringify(r.committedPaths)}`)
  assert.ok(r.committedPaths.includes('/voice/http/urlTemplate'), 'committedPaths 应含 /voice/http/urlTemplate')
  assert.deepEqual(r.unchangedPaths, [], '这次全是改动，unchangedPaths 应为空')
  assert.equal(r.configRevision, revBefore + 1, '一次提交，版本应恰好 +1')
  assert.equal(api.getConfig().voice.engine, 'http', '保存真的生效了')
})

test('保存回执：RFC6901 路径转义（~ → ~0、/ → ~1）', async () => {
  const r = (await fake.call('/save', { ext: { 'mod~a/b': { flag: true } } })).json()
  assert.equal(r.ok, true)
  assert.ok(r.committedPaths.includes('/ext/mod~0a~1b/flag'), `含 ~ 与 / 的键要按 RFC6901 转义，实际 ${JSON.stringify(r.committedPaths)}`)
  assert.equal(api.getConfig().ext['mod~a/b']?.flag, true, '转义路径要能对应回真实配置')
})

test('保存回执：值相同 → unchangedPaths + 版本不递增（不重复落盘）', async () => {
  const revBefore = (await jsonOf('/panel/pulse')).configRevision
  const r = (await fake.call('/save', { voice: { engine: 'http', http: { urlTemplate: 'http://127.0.0.1:9/tts?text={text}' } } })).json()
  assert.equal(r.ok, true)
  assert.deepEqual(r.committedPaths, [], '没变化的字段不能进 committedPaths')
  assert.ok(r.unchangedPaths.includes('/voice/engine'), 'unchangedPaths 应含 /voice/engine')
  assert.ok(r.unchangedPaths.includes('/voice/http/urlTemplate'))
  assert.equal(r.configRevision, revBefore, '值没变版本不得递增')
})

test('保存回执：校验失败 → committed/unchanged 都是空数组 + 当前版本', async () => {
  const revBefore = (await jsonOf('/panel/pulse')).configRevision
  const r = (await fake.call('/save', { memory: { passiveGroups: '不是群号' } })).json()
  assert.equal(r.ok, false)
  assert.equal(r.code, 'invalid_passive_groups')
  assert.deepEqual(r.committedPaths, [], '校验失败不能有任何 committedPaths')
  assert.deepEqual(r.unchangedPaths, [], '校验失败也不能有 unchangedPaths')
  assert.equal(r.configRevision, revBefore, '失败的保存不递增版本')
  assert.match(r.bootId, UUID_RE)
})

test('保存回执：部分失败（控制台密码没改成）→ 回执仍含已落盘字段与其版本', async () => {
  const revBefore = (await jsonOf('/panel/pulse')).configRevision
  const r = (await fake.call('/save', { ownerName: '回执测试主人', snowluma: { webuiPassword: 'weak' } })).json()
  assert.equal(r.ok, false, '弱密码改控制台密码要失败')
  assert.match(String(r.message || ''), /控制台密码没改/)
  assert.ok(r.committedPaths.includes('/ownerName'), '其他已落盘字段要如实进 committedPaths')
  assert.ok(r.configRevision > revBefore, '已落盘的提交要推进版本')
  assert.equal(api.getConfig().ownerName, '回执测试主人', '除密码外的字段要真的保存了')
})

// ================= 5. 版本语义 =================

test('configRevision：api.setConfig 写入推进版本；值相同不递增（单调不回退）', async () => {
  const { configRevision } = await import('../src/core/config.js')
  const r0 = configRevision()
  assert.equal((await jsonOf('/panel/pulse')).configRevision, r0, '面板接口报的版本要和 configRevision() 一致')
  api.setConfig({ ...api.getConfig(), ownerName: '版本递增主人' })
  assert.equal(configRevision(), r0 + 1, '有实际变化的 setConfig 要 +1')
  api.setConfig({ ...api.getConfig(), ownerName: '版本递增主人' })
  assert.equal(configRevision(), r0 + 1, '值完全相同的 setConfig 不得递增')
  api.setConfig({ ...api.getConfig(), ownerName: '版本递增主人2' })
  assert.equal(configRevision(), r0 + 2, '再次变化继续 +1（单调递增）')
})

test('重启语义：新实例（新 bootId）版本从 0 重算', async () => {
  // configRevision 计数器是模块级状态：真重启 = 新进程 = 新模块实例。这里用 cache-busting
  // import 拿一个全新实例来验证「实例内从 0 起算 + 实例内单调」。
  const fresh = await import('../src/core/config.js?fresh-instance=1')
  assert.equal(fresh.configRevision(), 0, '全新实例版本从 0 起算')
  const c1 = fresh.commitConfig({ ownerName: '新实例甲' }, {})
  assert.equal(fresh.configRevision(), 1, '首次提交 → 1')
  fresh.commitConfig({ ownerName: '新实例甲' }, c1)
  assert.equal(fresh.configRevision(), 1, '值相同不递增')
  fresh.commitConfig({ ownerName: '新实例乙' }, c1)
  assert.equal(fresh.configRevision(), 2, '变化继续递增')
  // 宿主实例自己的版本不受新实例影响（各自独立计数）
  const host = await import('../src/core/config.js')
  const rev = host.configRevision()
  assert.ok(rev >= 0)
  assert.equal((await jsonOf('/panel/pulse')).configRevision, rev)
})

// ================= 6. summarizeModules =================

test('summarizeModules：字段齐全、内置模块 ready、坏模块 error、导航版本一致', async () => {
  const mods = api.modules
  const s = mods.summarizeModules()
  assert.ok(Array.isArray(s.modules) && s.modules.length > 0, '要有模块摘要')
  assert.equal(s.navigationRevision, mods.navigationRevision(), '摘要里带的版本号要和 navigationRevision() 一致')
  const byId = new Map(s.modules.map((m) => [m.id, m]))
  // 每项字段齐全
  for (const m of s.modules) {
    for (const k of ['id', 'name', 'tab', 'navGroup', 'hasSettings', 'hasPanel', 'enabled', 'running', 'platforms', 'availability', 'error']) {
      assert.ok(Object.hasOwn(m, k), `模块摘要缺字段 ${k}（${m.id}）`)
    }
    assert.ok(['ready', 'error', 'disabled', 'stopped', 'unloaded'].includes(m.availability), `availability 枚举外的值：${m.availability}`)
  }
  // 内置模块在跑：ready + running='builtin'
  const mood = byId.get('mood')
  assert.ok(mood, '摘要要含内置模块 mood')
  assert.equal(mood.availability, 'ready')
  assert.equal(mood.running, 'builtin')
  assert.equal(mood.enabled, true)
  assert.equal(mood.error, '')
  // setup 必炸的用户模块：error 态
  const broken = byId.get('broken-mod')
  assert.ok(broken, '摘要要含坏的用户模块')
  assert.equal(broken.availability, 'error')
  assert.equal(broken.running, null)
  assert.match(broken.error, /boom-测试炸/, 'error 态要带错误消息')
})

test('导航版本：模块停/起时 navigationRevision 递增，摘要同步变化', async () => {
  const mods = api.modules
  const revBefore = mods.navigationRevision()
  // 停 song（低风险模块，不影响聊天链路）
  const off = (await fake.call('/save', { modules: { song: { enabled: false } } })).json()
  assert.equal(off.ok, true)
  assert.ok(mods.navigationRevision() > revBefore, '停用模块要递增导航版本')
  let song = mods.summarizeModules().modules.find((m) => m.id === 'song')
  assert.equal(song.availability, 'disabled', '停用后 availability=disabled')
  assert.equal(song.running, null)
  assert.equal(song.enabled, false)

  const revOff = mods.navigationRevision()
  const on = (await fake.call('/save', { modules: { song: { enabled: true } } })).json()
  assert.equal(on.ok, true)
  assert.ok(mods.navigationRevision() > revOff, '重新启用也要递增导航版本')
  song = mods.summarizeModules().modules.find((m) => m.id === 'song')
  assert.equal(song.availability, 'ready')
  assert.equal(song.running, 'builtin')
  assert.equal(song.enabled, true)
})

test('summarizeModules 纯内存：不调 scanUser 重扫、不做文件系统遍历（静态契约）', async () => {
  const src = readFileSync(new URL('../src/core/modules.js', import.meta.url), 'utf8')
  const start = src.indexOf('function summarizeModules')
  assert.ok(start > 0, '要有 summarizeModules')
  // 函数体截到下一个顶层函数为止
  const end = src.indexOf('\n  function ', start + 10)
  const body = src.slice(start, end)
  assert.ok(!/scanUser\s*\(/.test(body), 'summarizeModules 不准调 scanUser（首屏只准碰内存）')
  assert.ok(!/readdirSync|statSync|readFileSync/.test(body), 'summarizeModules 不准碰文件系统')
})

test('精简保存返回已提交配置与版本，跳过完整状态聚合', async () => {
  const { config } = await jsonOf('/panel/bootstrap?config=1')
  const reply = await callRaw('/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-aurabot-save-view': 'compact' },
    body: { ownerName: '精简保存', platforms: { qq: config.platforms.qq } },
  })
  assert.equal(reply.status, 200)
  assert.equal(reply.json.ok, true)
  assert.equal(reply.json.config.ownerName, '精简保存')
  assert.equal(reply.json.config.snowluma.webuiPassword, '')
  assert.equal(reply.json.config.platforms.qq.webuiPassword, '')
  const saved = api.getConfig()
  assert.equal(saved.platforms.qq.webuiPassword, 'pw-secret-12345', '空白脱敏字段不能覆盖已保存密码')
  assert.equal(Object.hasOwn(saved.platforms.qq, 'webuiPasswordSet'), false, '脱敏标记不能写回配置')
  assert.ok(reply.json.committedPaths.includes('/ownerName'))
  assert.equal(Object.hasOwn(reply.json, 'sessions'), false)
  assert.equal(Object.hasOwn(reply.json, 'snowluma'), false)
  const legacy = await callRaw('/save', { method: 'POST', body: { ownerName: '旧版保存' } })
  assert.ok(legacy.json.sessions)
})
