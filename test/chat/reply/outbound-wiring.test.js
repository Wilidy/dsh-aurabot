import { registerGuardTests } from './outbound-wiring-guard.cases.js'
import { registerScopeTests } from './outbound-wiring-scope.cases.js'
import { registerBrokerTests } from './outbound-wiring-broker.cases.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHub } from '../../helpers/hub.js'
import { createOutboundPolicy } from '../../../src/chat/policy/outbound/index.ts'
import { scopeCoreForModule } from '../../../src/core/module/index.ts'

process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'aurabot-outbound-wiring-'))

function makeHub(t, overrides = {}) {
  const sent = []
  const cfg = {
    enabled: true,
    owners: [{ platform: 'qq', userId: '10001' }],
    stickers: { faces: false, enabled: false },
    voice: { enabled: false, emojiSeparate: true, autoMaxChars: 0, autoChance: 0 },
    files: {},
    cleaning: {},
    ...(overrides.config || {}),
  }
  const hub = createHub({
    dsh: {},
    getConfig: () => cfg,
    log: {
      info() {},
      debug() {},
      warn() {},
      error() {},
      child() {
        return this
      },
    },
    onebot: {
      call: async (action, params) => {
        sent.push({ action, params })
        return { message_id: 'm' + sent.length }
      },
      state: 'connected',
    },
    stickers: {
      library: () => ({ items: [] }),
      idOf: () => null,
      random: () => null,
      sendable: () => null,
    },
    tts: { speak: async () => ({ engine: 'x', file: '' }) },
    buildTools: () => [],
    contextProviders: [],
    onActivity: () => {},
    memoryScore: () => 0,
    isMuted: () => false,
    dislikes: { list: () => [] },
    localApi: {},
    hooks: {},
    availableModels: [],
    capabilitiesOf: () => ({}),
    ...overrides.hub,
  })
  return { hub, sent, cfg }
}

registerGuardTests({ makeHub })

function makeScopedCore(hub, outbound) {
  const core = { hub: { ...hub, subagentFor: () => () => 'ok' } }
  if (outbound !== undefined) core.outbound = outbound
  return core
}

registerScopeTests({ makeHub, makeScopedCore }, {
  get startProbeModule() { return startProbeModule }
})

const makeBroker = (t) => {
  const svc = createOutboundPolicy({
    getConfig: () => ({
      owners: [{ platform: 'qq', userId: '10001' }],
      ext: { outboundPolicy: { tier: 'broker' } },
    }),
    dataDir: null,
    hooks: { fsSync: false },
  })
  const counters = { reserves: 0 }
  svc.registerPolicySource({
    name: 'purpose',
    state: () => 'ready',
    ready: () => true,
    reserve: () => {
      counters.reserves++
      return { ok: true, reserveId: 'r1' }
    },
    commit: () => ({ ok: true }),
    release: () => ({ ok: true }),
  })
  const submitted = []
  svc.setDeliverer(async (to, text) => {
    submitted.push({ to, text })
    return true
  })
  const { hub, sent } = makeHub(t)

  const state = { inTurn: true }
  hub.turnRunning = (chatId) => state.inTurn && chatId === 'private:10001#qq/adapter-onebot'
  const scopedFor = (id) =>
    scopeCoreForModule({ hub: { ...hub, subagentFor: () => () => 'ok' }, outbound: svc }, id)
  return { svc, counters, submitted, sent, state, scopedFor }
}

registerBrokerTests({ makeBroker, makeHub }, {
  get startProbeModule() { return startProbeModule }
})

async function startProbeModule(t, coreExtra = {}, id = 'probe-mod') {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-probe-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const { createModules } = await import('../../../src/core/module/index.ts')
  let captured = null
  const sends = []
  const hubStub = {
    sendText: (...a) => {
      sends.push(['sendText', ...a])
      return { message_id: 1 }
    },
    sendSegments: () => ({ message_id: 2 }),
    sendImage: () => ({ message_id: 3 }),
    sendFile: () => ({ message_id: 4 }),
    sendVoiceFile: () => ({ message_id: 5 }),
    deliver: () => ({ missedAt: [] }),
    runSystemTurn: async () => '',
  }
  const core = {
    hub: { ...hubStub, subagentFor: () => () => 'ok' },
    onebot: { call: () => null },
    ask: async () => '',
    ...coreExtra,
  }
  const modules = createModules({
    ctx: {},
    core,
    getConfig: () => ({ modules: {}, ext: {}, safeMode: false }),
    setConfig: () => {},
    logger: { child: () => ({ info() {}, warn() {}, debug() {}, error() {} }) },
    version: 'test',
    builtins: [
      {
        id,
        name: id,
        apply(ctx) {
          const hub = ctx.chat
          captured = {
            proactive: ctx.proactive,
            sendText: (...a) => hub.sendText(...a),
            sendImage: (...a) => hub.sendImage(...a),
            sendFile: (...a) => hub.sendFile(...a),
          }
          return {}
        },
      },
    ],
  })
  t.after(() => {
    modules.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
  })
  await modules.boot()
  assert.ok(captured, '模块必须真的启动过')
  return { api: captured, modules, sends, dir }
}

test('面板路由：/panel/outbound-policy 能读能写，且只认合法档位', async (t) => {
  const { createFakeDsh } = await import('../../helpers/fake-dsh.js')
  const { mkdtempSync: mkdtemp, writeFileSync: writeF } = await import('node:fs')
  const { join: pjoin } = await import('node:path')
  const dir = mkdtemp(join(tmpdir(), 'aurabot-panel-outbound-'))
  const oldDir = process.env.AURABOT_DATA_DIR
  const oldWs = process.env.AURABOT_WORKSPACE
  process.env.AURABOT_DATA_DIR = dir
  process.env.AURABOT_WORKSPACE = pjoin(dir, 'ws')
  writeF(
    pjoin(dir, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      owners: [{ platform: 'qq', userId: '10001' }],
      allow: { private: ['10001'], groups: [] },
      onebot: {},
      voice: { enabled: false },
      stickers: { enabled: false, autoChance: 0 },
    }),
  )
  const fake = createFakeDsh({ brain: async () => '嗯' })
  t.after(() => {
    fake.dispose()
    if (oldDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = oldDir
    if (oldWs === undefined) delete process.env.AURABOT_WORKSPACE
    else process.env.AURABOT_WORKSPACE = oldWs
  })
  const host = await import('../../../packages/app/index.ts')
  const api = host.apply(fake.ctx)
  await api.ready.catch(() => {})

  const call = async (path, body) => (await fake.call(path, body)).json()

  const st = await call('/panel/outbound-policy')
  assert.equal(st.ok, true)
  assert.ok(st.outbound, 'GET 应返回 status()')
  assert.equal(st.outbound.tier, 'pass', '默认档位是 pass')
  assert.equal(st.outbound.managed, false, '默认未纳管')
  assert.ok(st.outbound.ledger && typeof st.outbound.ledger.pending === 'number')
  assert.ok(st.outbound.sources && typeof st.outbound.sources === 'object')

  const gate = await call('/panel/outbound-policy', { tier: 'gate' })
  assert.equal(gate.ok, true)
  assert.equal(gate.outbound.tier, 'gate')
  assert.equal((await call('/panel/outbound-policy')).outbound.tier, 'gate', '写入要真的落到配置里')

  const bad = await call('/panel/outbound-policy', { tier: 'wechat' })
  assert.equal(bad.ok, false)
  assert.equal((await call('/panel/outbound-policy')).outbound.tier, 'gate', '非法值不能改配置')

  const back = await call('/panel/outbound-policy', { tier: 'pass' })
  assert.equal(back.ok, true)
  assert.equal(back.outbound.tier, 'pass')
})
