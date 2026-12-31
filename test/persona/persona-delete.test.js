import { dataDir as dataPath } from '../../src/core/store/index.ts'
import { tempV2Dir } from '../helpers/v2-data.js'

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

const OWNER = '10000001'
const BOT = '20000002'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 25000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    const v = await fn()
    if (v) return v
    await sleep(50)
  }
  throw new Error('等不到条件成立')
}

let mock
let fake
let api
let dataDir
before(async () => {
  dataDir = tempV2Dir(join(tmpdir(), 'aurabot-claim-'))
  process.env.AURABOT_DATA_DIR = dataDir
  process.env.AURABOT_WORKSPACE = join(dataDir, 'ws')
  mkdirSync(join(dataDir, 'ws'), { recursive: true })
  mkdirSync(join(dataDir, 'personas'), { recursive: true })
  mkdirSync(join(dataDir, 'chatlog'), { recursive: true })

  mkdirSync(join(dataDir, 'personas', 'xiaoxing'), { recursive: true })
  writeFileSync(
    join(dataDir, 'personas', 'xiaoxing', 'xiaoxing.md'),
    '---\nname: 小星\ntags: []\n---\n\n你是小星。\n',
  )
  writeFileSync(
    join(dataDir, 'memories.json'),
    JSON.stringify({
      items: [
        {
          id: 'old1',
          text: '主人喜欢吃辣',
          about: '',
          aboutName: '',
          importance: 0.6,
          source: 'panel',
          at: Date.now(),
        },
      ],
    }),
  )
  writeFileSync(join(dataDir, 'sessions.json'), JSON.stringify({ chats: {} }))
  writeFileSync(
    join(dataDir, 'chatlog', '2026-01-01.jsonl'),
    JSON.stringify({
      t: 1,
      chatId: `private:${OWNER}#qq/adapter-onebot`,
      who: '主人',
      text: '老聊天',
    }),
  )
  mock = await startMockOneBot({ selfId: BOT })
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      conversationContext: { enabled: true },
      owners: [{ platform: 'qq', botId: 'adapter-onebot', userId: String(OWNER) }],
      inboundAccess: {
        privateUsers: [OWNER].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
      },
      persona: { current: 'xiaoxing' },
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
      voice: { engine: 'windows', autoChance: 0 },
      stickers: { autoChance: 0 },
      merge: { waitSec: 0.2, maxSec: 1 },
    }),
  )
  fake = createFakeDsh({ brain: async () => '<message>嗯</message>' })
  const host = await import('../../packages/app/index.ts')
  api = host.apply(fake.ctx)
  await api.ready
  await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })
  await until(() => mock.connected() > 0)
})

after(async () => {
  fake?.dispose()
  await mock?.close()
  setTimeout(() => process.exit(0), 200).unref()
})

const priv = (t) => ({
  message_type: 'private',
  sub_type: 'friend',
  user_id: Number(OWNER),
  message_id: Math.floor(Math.random() * 1e6),
  sender: { user_id: Number(OWNER), nickname: 'xiaoming' },
  message: [{ type: 'text', data: { text: t } }],
})
const replies = () => mock.calls.filter((c) => c.action === 'send_private_msg').length

async function say(t) {
  const before = replies()
  mock.push(priv(t))
  await until(() => replies() > before && !api.hub.busy())
}
const room = `private:${OWNER}#qq/adapter-onebot`
const session = () => JSON.parse(readFileSync(dataPath('sessions.json'), 'utf8')).chats[room]
const memories = async () => (await fake.call('/memories')).json().items

test('旧数据无需认领，删除人格不删除记忆、会话和当时的人格快照', async () => {
  const panel = (await fake.call('/personas')).json()
  assert.equal('claimPending' in panel, false)
  assert.equal((await fake.call('/persona/delete', { id: 'xiaoxing' })).json().ok, false)
  await say('老聊天还记得吗')
  const old = session()
  assert.ok(old.sessionId)
  assert.equal(old.personas.live.name, '小星')
  assert.ok((await memories()).some(m => m.text === '主人喜欢吃辣'))
  assert.equal((await fake.call('/persona/use', { id: 'dafeiyu' })).json().ok, true)
  assert.equal((await fake.call('/persona/delete', { id: 'dafeiyu!' })).json().ok, false)
  const legacy = dataPath('persona-data', 'xiaoxing', 'sessions.json')
  mkdirSync(join(legacy, '..'), { recursive: true })
  writeFileSync(legacy, '{"chats":{}}')
  const r = (await fake.call('/persona/delete', { id: 'xiaoxing', withData: true })).json()
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(existsSync(dataPath('personas', 'xiaoxing', 'xiaoxing.md')), false)
  assert.ok(existsSync(legacy))
  assert.deepEqual(session(), old)
  assert.ok(!(await memories()).some((m) => m.text === '主人喜欢吃辣'))
  const folder = dataPath('personas', 'xiaoxing')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'xiaoxing.md'), '---\nname: 小星\n---\n\n你是小星。\n')
  assert.equal((await fake.call('/persona/use', { id: 'xiaoxing' })).json().ok, true)
  assert.ok((await memories()).some((m) => m.text === '主人喜欢吃辣'))
  await say('刚才你是谁')
  assert.equal(session().sessionId, old.sessionId)
  assert.equal(session().personas.live.name, '小星')
  assert.match(fake.turns.at(-1).userText, /刚才你是谁/)
  const messages = await api.hub.recentMessagesOf(room)
  assert.ok(messages.some((m) => m.text.includes('老聊天还记得吗') && m.personaId === 'xiaoxing'))
  assert.ok(messages.some((m) => m.role === 'assistant' && m.personaName === '小星'))
  const refused = (await fake.call('/persona/delete', { id: 'xiaoxing', successor: 'dafeiyu' })).json()
  assert.equal(refused.code, 'CONFIRM_DEFAULT_DELETE')
  assert.equal(api.getConfig().persona.current, 'xiaoxing')
  assert.equal((await fake.call('/persona/delete', { id: 'xiaoxing', confirmDefault: 'stale' })).json().ok, false)
  const replacement = (await fake.call('/persona/delete', { id: 'xiaoxing', confirmDefault: refused.digest })).json()
  assert.ok(replacement.ok, replacement.message)
  assert.equal(api.getConfig().persona.current, 'dafeiyu')
  assert.ok(existsSync(legacy))
  assert.equal(replacement.current, 'dafeiyu')
  assert.equal(replacement.list.some(card => card.id === 'xiaoxing'), false)
  for (const id of ['dafeiyu-qq', 'dafeiyu-blue', 'dafeiyu-proplus']) {
    const removed = (await fake.call('/persona/delete', { id })).json()
    assert.equal(removed.ok, true, JSON.stringify(removed))
  }
  const last = (await fake.call('/persona/delete', { id: 'dafeiyu' })).json()
  assert.equal(last.code, 'CONFIRM_DEFAULT_DELETE')
  assert.equal(last.reset, true)
  const restored = (await fake.call('/persona/delete', { id: 'dafeiyu', confirmDefault: last.digest })).json()
  assert.ok(restored.ok, restored.message)
  assert.equal(restored.current, 'dafeiyu')
  assert.deepEqual(restored.list.map(card => card.id), ['dafeiyu'])
  assert.equal(readFileSync(dataPath('personas', 'dafeiyu', 'dafeiyu.md'), 'utf8'),
    readFileSync(new URL('../../data/personas/dafeiyu/dafeiyu.md', import.meta.url), 'utf8'))
  await say('现在呢')
  assert.notEqual(session().sessionId, old.sessionId)
})
