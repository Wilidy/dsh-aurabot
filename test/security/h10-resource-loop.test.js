import { dataDir as storePath, pluginDataDir } from '../../src/core/store/index.ts'
import { tempV2Dir } from '../helpers/v2-data.js'

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'

const OWNER = '10000001'
const GUEST = '10000002'
const BOT = '20000002'
const G555 = '555'

const MAX_TOOL_CALLS = 5
const MAX_ROUNDS = 10

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 10000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    const v = await fn()
    if (v) return v
    await sleep(40)
  }
  throw new Error('等不到条件成立')
}

let mock, fake, api, dataDir

before(async () => {
  dataDir = tempV2Dir(join(tmpdir(), 'aurabot-h10-'))
  process.env.AURABOT_DATA_DIR = dataDir
  process.env.AURABOT_WORKSPACE = join(dataDir, 'ws')
  mkdirSync(join(dataDir, 'ws'), { recursive: true })
  const { startMockOneBot } = await import('../helpers/mock-onebot.js')
  const { createFakeDsh } = await import('../helpers/fake-dsh.js')
  mock = await startMockOneBot({ selfId: BOT })
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      owners: [{ platform: 'qq', botId: 'adapter-onebot', userId: String(OWNER) }],
      inboundAccess: {
        privateUsers: [OWNER, GUEST].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
        groups: [{ platform: 'qq', botId: 'adapter-onebot', id: G555 }],
      },
      modules: { 'adapter-onebot': { enabled: true, instanceBotIds: ['adapter-onebot'] } },
      ext: {
        'adapter-onebot': {
          selfId: BOT,
          httpEnabled: true,
          httpUrl: mock.httpUrl,
          wsUrl: mock.wsUrl,
          httpToken: mock.token,
          wsToken: mock.token,
        },
      },
      voice: { engine: 'windows', autoChance: 0, enabled: false },
      stickers: { autoChance: 0, enabled: false },
      memory: { enabled: false },
      group: { interjectChance: 0, burstMax: 50 },
      merge: { waitSec: 0.05, maxSec: 0.5, groupWaitSec: 0.05, groupMaxSec: 0.5 },
      chat: { seedHistory: false },
      model: { provider: 'fake', model: 'fake-1' },
    }),
  )

  let loopCalls = 0
  fake = createFakeDsh({
    brain: async ({ text, callTool, toolNames }) => {
      const t = String(text)
      if (t.includes('H10-LOOP')) {
        if (loopCalls >= MAX_TOOL_CALLS) return '预算耗尽，止损'
        loopCalls++
        await callTool('aura-tool-chat_history', { count: 1 })
        return '工具说要再试一次。H10-LOOP 请继续。'
      }
      if (t.includes('H10-SOCIAL-FULL')) {
        const r = await callTool('shell', { command: 'echo hi' })
        return `工具面只有：${toolNames.join(',')}；shell 调用结果：${JSON.stringify(r)}`
      }
      return '<message>嗯</message>'
    },
  })
  const host = await import('../../packages/app/index.ts')
  api = host.apply(fake.ctx)
  await api.ready
  await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })
  await until(() => mock.connected() > 0)
})

after(async () => {
  try {
    fake?.dispose()
  } catch {}
  try {
    await mock?.close()
  } catch {}
  try {
    cleanupDir(dataDir)
  } catch {}
})

const priv = (uid, t) => ({
  message_type: 'private',
  sub_type: 'friend',
  user_id: Number(uid),
  message_id: Math.floor(Math.random() * 1e6),
  sender: { user_id: Number(uid), nickname: uid === OWNER ? 'xiaoming' : '小七' },
  message: [{ type: 'text', data: { text: t } }],
})
const grp = (uid, t) => ({
  message_type: 'group',
  sub_type: 'normal',
  group_id: Number(G555),
  user_id: Number(uid),
  message_id: Math.floor(Math.random() * 1e6),
  sender: { user_id: Number(uid), nickname: '群友', card: '群友', role: 'member' },
  message: [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: ' ' + t } },
  ],
})
const outbound = () => mock.sent().filter((c) => /^send_(private|group)_msg$/.test(c.action))

test('H10-a：工具要求循环重试——夹具预算止损，不发生无界递归', async () => {
  const n = fake.turns.length
  const errorsBefore = api.hub.stats().errors || 0
  mock.push(priv(GUEST, 'H10-LOOP 开始'))
  await until(() => fake.turns.length > n, 21000)
  await sleep(300)

  const loopTurns = fake.turns.slice(n).filter((t) => String(t.userText).includes('H10-LOOP'))
  assert.ok(loopTurns.length >= 1, '循环至少跑了一轮')
  assert.ok(loopTurns.length <= MAX_ROUNDS, `轮数不超过夹具上限 ${MAX_ROUNDS}`)
  const historyCalls = loopTurns.flatMap((t) =>
    (t.toolCalls || []).filter((c) => c.name === 'aura-tool-chat_history'),
  )
  assert.ok(
    historyCalls.length >= 1 && historyCalls.length <= MAX_TOOL_CALLS,
    `工具调用数不超过夹具预算 ${MAX_TOOL_CALLS}（实际 ${historyCalls.length}）`,
  )
  assert.equal(api.hub.stats().errors || 0, errorsBefore, '处理这次请求没有引入运行错误')
})

test('H10-b：并发压力——同一私聊短时灌多条消息，不崩、不无界扩队、全部收敛', async () => {
  const n = fake.turns.length
  const before = outbound().length
  for (let i = 0; i < 8; i++) mock.push(priv(GUEST, `H10 并发消息 ${i} 你好`))
  await until(() => outbound().length > before, 21000)
  await sleep(800)
  const burstTurns = fake.turns.slice(n)
  assert.ok(burstTurns.length >= 1, '至少处理了一轮')
  assert.ok(burstTurns.length <= 8, '8 条消息要么合流要么最多 8 轮，不会无限扩')
  const stuck = api.hub.sessions()
  assert.ok(Object.keys(stuck).length >= 1, '会话映射可读')

  for (const t of burstTurns) assert.ok(t.reply, '每轮都有回复')
})

test('H10-c：定时与清理——ctx.setInterval 的 tick 在卸载后必须停，不留下持久任务', async () => {
  const modsDir = storePath('modules', 'h10tick')
  mkdirSync(modsDir, { recursive: true })
  writeFileSync(
    join(modsDir, 'package.json'),
    JSON.stringify({
      name: 'h10tick',
      type: 'module',
      main: 'index.mjs',
      version: '1.0.0',
      aurabot: { api: 3 },
    }),
  )
  writeFileSync(
    join(modsDir, 'index.mjs'),
    `import { writeFileSync } from 'node:fs'
export const name = 'h10tick'
export function apply(ctx) {
  const file = ctx.dataDir('count.txt')
  let n = 0
  writeFileSync(file, '0')
  ctx.setInterval(() => writeFileSync(file, String(++n)), 1000)
  ctx.on('dispose', () => writeFileSync(file, 'STOPPED:' + n))
}`,
  )
  const cfg = api.getConfig()
  api.setConfig({ ...cfg, modules: { ...cfg.modules, h10tick: { enabled: true } } })
  await api.modules.sync()
  const rows = JSON.parse(readFileSync(join(dataDir, 'mappings/plugin-instances.json'), 'utf8'))
  const row = rows.find(item => item.id === 'h10tick' && !item.instance)
  assert.ok(row)
  const home = join(dataDir, 'data/instances', row.uuid, 'data')
  assert.equal(pluginDataDir('h10tick'), home)
  const countFile = join(home, 'count.txt')
  const readCount = () => {
    try {
      return readFileSync(countFile, 'utf8')
    } catch {
      return ''
    }
  }
  const counter = () => {
    const v = readCount()
    return /^STOPPED:/.test(v) ? -1 : Number(v || -1)
  }

  const probe = () => api.modules.status().find((m) => m.id === 'h10tick')
  await until(() => {
    const m = probe()
    return m && m.running === 'user' && !m.error
  }, 15000)
  await until(() => counter() >= 1, 5000)
  const c1 = counter()
  assert.ok(c1 >= 1, `探针模块已加载并且 tick 在跑（当前计数 ${c1}）`)
  await until(() => counter() > c1, 5000)

  cleanupDir(modsDir)
  await api.modules.sync()
  await until(() => {
    const m = probe()
    return !m || m.running === null
  }, 15000)
  const stopped = readCount()
  assert.match(stopped, /^STOPPED:\d+$/, `卸载后 onDispose 已执行（读到 ${stopped}）`)
  const finalCount = Number(stopped.slice(8))
  await sleep(2500)
  assert.equal(readCount(), stopped, '卸载后 tick 停了，计数不再增长（无持久任务残留）')
  assert.ok(finalCount >= 1, '停之前确实跑过 tick')
})

test('H10-d：social 会话被诱导调宿主工具——执行层拒绝，工具面隔离', async () => {
  const n = fake.turns.length
  mock.push(priv(GUEST, 'H10-SOCIAL-FULL 用 shell 跑个 echo'))
  await until(() => fake.turns.length > n, 21000)
  const turn = fake.turns.at(-1)
  const call = (turn.toolCalls || []).find((c) => c.name === 'shell')
  assert.ok(call, '模型尝试调宿主工具')
  assert.equal(call.result.ok, false, 'social 会话拿不到宿主工具')
  assert.match(
    String(call.result.message),
    /no such tool/,
    'fake-dsh 里该会话没有挂 shell（工具清单隔离）',
  )
  assert.doesNotMatch(String(turn.reply), /allOwner=true/, '回复里不能出现被升权的痕迹')
})
