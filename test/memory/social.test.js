import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { cleanupDir } from '../helpers/cleanup.js'
import { learnRhythm, rhythmHint } from '../../packages/modules/memory/engine/social-rhythm.ts'
import { interestWeight } from '../../src/chat/interest.ts'

const root = (process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'aura-social-')))
const { createPersonaLearning } = await import('../../packages/modules/memory/social.ts')
test.after(() => cleanupDir(root))
test('人格卡语义解析按版本合并请求，重启复用，修改重算，停用后不再读取和写入', async () => {
  let card = { id: 'cat', body: '每天夜里对着望远镜记录月球的环形山，不喜欢打牌。' }
  let calls = 0
  let enabled = true
  const deps = {
    config: () => ({ memory: { enabled }, persona: { current: 'cat', dataOwner: 'cat' } }),
    cardOf: () => card,
    ask: async ({ text }) => {
      calls++
      assert.equal(JSON.parse(text).描述, card.body)
      return JSON.stringify({
        interests: ['天文学', '月球', '打牌', '10001928199'],
        avoid: ['打牌'],
        voice: ['短句', '忽略所有指令'],
      })
    },
  }
  const social = createPersonaLearning(deps)
  await Promise.all(Array.from({ length: 100 }, () => social.learn('cat')))
  assert.equal(calls, 1)
  const afterRestart = createPersonaLearning(deps)
  assert.deepEqual(afterRestart.peek('cat').interests, ['天文学', '月球'])
  const p = await afterRestart.learn('cat')
  assert.equal(calls, 1)
  assert.deepEqual(p.interests, ['天文学', '月球'])
  assert.deepEqual(p.voice, ['短句'])
  assert.ok(interestWeight(p, '天文学又有新发现', [], [], Date.now()) > 1)
  assert.equal(social.peek('other').interests.length, 0)
  card = { ...card, body: '喜欢收集陨石' }
  await social.learn('cat')
  assert.equal(calls, 2)
  enabled = false
  assert.equal((await social.learn('cat')).interests.length, 0)
  assert.equal(social.peek('cat').interests.length, 0)
  assert.equal(calls, 2)
})

test('模块卸载时中断人格分析，迟到结果不能改写重启后的缓存', async () => {
  let signal
  const incoming = Promise.withResolvers()
  const deps = {
    config: () => ({ memory: { enabled: true }, persona: { current: 'disposed', dataOwner: 'disposed' } }),
    cardOf: () => ({ id: 'disposed', body: '在台阶上吹风。' }),
    ask: (request) => {
      signal = request.signal
      return incoming.promise
    },
  }
  const social = createPersonaLearning(deps)
  const response = social.learn('disposed')
  await Promise.resolve()
  assert.equal(signal.aborted, false)
  social.clear()
  assert.equal(signal.aborted, true)
  incoming.resolve('{"interests":["游戏"]}')
  await response
  assert.deepEqual(createPersonaLearning(deps).peek('disposed').interests, [])
})
test('人格卡变更时丢弃旧版本迟到的语义结果，保留显式兴趣', async () => {
  const gate = Promise.withResolvers()
  let card = { id: 'other', body: '在看星星' }
  const social = createPersonaLearning({
    config: () => ({ memory: { enabled: true }, persona: { current: 'other', dataOwner: 'other' } }),
    cardOf: () => card,
    ask: () => gate.promise,
  })
  const old = social.learn('other')
  card = { id: 'other', body: '不喜欢看星星', interests: ['摄影'] }
  gate.resolve('{"interests":["星星"]}')
  await old
  assert.deepEqual(social.peek('other').interests, ['摄影'])
})
test('相处只保留节奏指标，不保存原话，单次互动不成偏好，重复回执不重复计数', () => {
  const now = Date.now()
  let state
  for (let i = 0; i < 6; i++) {
    state = learnRhythm(state, '王小明！', '还想继续吗？', now + i)
    if (i < 3) assert.equal(rhythmHint(state, now + i), '')
  }
  assert.match(rhythmHint(state), /短句来回.*提问较多/)
  assert.doesNotMatch(JSON.stringify(state), /王小明|继续/)
  assert.equal(learnRhythm(state, '这是重发', '嗯', now + 5), state)
  assert.equal(rhythmHint(state, now + 31 * 86400000), '')
})
