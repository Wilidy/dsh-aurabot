import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Pipeline } from '../../src/core/pipeline/index.ts'
import { normalizeCommandOverrides } from '../../src/core/pipeline/overrides.ts'

test('指令覆盖：自定义别名、禁用主指令名、冷却时间与 0-5 权限等级静默拦截', async () => {
  let overrides = normalizeCommandOverrides({
    ping: {
      aliases: ['测速', 'p'],
      disabledNames: ['ping'],
      cooldownSec: 60,
      authorities: [4, 5],
    },
  })
  const pipe = new Pipeline({ getCommandOverrides: () => overrides })
  const hits = []
  pipe.command('ping', (s, args, trigger) => hits.push([s.userId, trigger, args]), {
    authority: 1,
    module: 'demo',
  })
  pipe.onLlm(() => hits.push(['llm']))

  await pipe.dispatch({
    content: '/ping',
    authority: 5,
    userId: 'u5',
    channelId: 'g1',
  })
  assert.deepEqual(hits, [['llm']])

  const denied = await pipe.dispatch({
    content: '测速',
    authority: 1,
    userId: 'u1',
    channelId: 'g1',
  })
  assert.deepEqual(denied, { handled: true, by: 'command' })
  assert.equal(hits.length, 1)

  await pipe.dispatch({
    content: '/测速 hi',
    authority: 4,
    userId: 'u4',
    channelId: 'g1',
  })
  assert.deepEqual(hits.at(-1), ['u4', '测速', 'hi'])

  await pipe.dispatch({
    content: '/测速 again',
    authority: 4,
    userId: 'u4',
    channelId: 'g1',
  })
  assert.deepEqual(hits.at(-1), ['u4', '测速', 'again'])

  await pipe.dispatch({
    content: '/p other',
    authority: 5,
    userId: 'u5',
    channelId: 'g1',
  })
  assert.deepEqual(hits.at(-1), ['u5', 'p', 'other'])

  overrides = normalizeCommandOverrides({
    ping: { disabledNames: ['ping'] },
  })
  assert.equal(pipe.list().length, 1)
  assert.equal(pipe.list({ content: '', authority: 5 }).length, 0)
})

test('保留字面量指令名（含刻意带 / 的名称），并统一支持群内 @机器人 与全局前缀配置', async () => {
  const pipe = new Pipeline({ commandPrefixes: [null, '/'] })
  const hits = []
  pipe.command('ping', (s, args, trigger) => hits.push([trigger, args]), {
    authority: 1,
    module: 'demo',
  })
  pipe.command('/commandname', (s, args, trigger) => hits.push([trigger, args]), {
    authority: 1,
    module: 'demo',
  })
  assert.equal(pipe.list()[0].name, 'ping')
  assert.equal(pipe.list()[1].name, '/commandname')

  await pipe.dispatch({
    content: '@bot /ping a',
    selfId: 'bot-1',
    elements: [
      { type: 'at', attrs: { id: 'bot-1' } },
      { type: 'text', attrs: { content: ' /ping a' } },
    ],
  })
  await pipe.dispatch({
    content: '<at id="bot-1"/> ping b',
    selfId: 'bot-1',
  })
  await pipe.dispatch({ content: 'ping c' })
  await pipe.dispatch({ content: '/ping d' })
  await pipe.dispatch({ content: '/commandname e' })
  await pipe.dispatch({ content: '//commandname f' })
  assert.deepEqual(hits, [
    ['ping', 'a'],
    ['ping', 'b'],
    ['ping', 'c'],
    ['ping', 'd'],
    ['/commandname', 'e'],
    ['/commandname', 'f'],
  ])

  pipe.config = { commandPrefixes: ['/'], middlewareAfterCommand: false }
  hits.length = 0
  await pipe.dispatch({ content: '/commandname no' })
  await pipe.dispatch({ content: '//commandname yes' })
  await pipe.dispatch({ content: 'ping no' })
  await pipe.dispatch({
    content: '@bot /ping yes',
    selfId: 'bot-1',
    elements: [
      { type: 'at', attrs: { id: 'bot-1' } },
      { type: 'text', attrs: { content: ' /ping yes' } },
    ],
  })
  assert.deepEqual(hits, [
    ['/commandname', 'yes'],
    ['ping', 'yes'],
  ])
})

test('同一条消息仅被开头点名的机器人匹配，其他账号仍收到普通消息', async () => {
  const pipe = new Pipeline({ commandPrefixes: [null, '/'] })
  const hits = [],
    heard = []
  pipe.command('将此群添加至白名单', (s) => hits.push(s.selfId), { authority: 5, module: 'demo' })
  pipe.use((s, next) => {
    heard.push(s.selfId)
    return next()
  })
  for (const prefix of ['', '/']) {
    const content = prefix + '将此群添加至白名单'
    for (const selfId of ['a', 'b']) {
      const msg = {
        authority: 5,
        selfId,
        content,
        elements: [
          { type: 'text', attrs: { content: ' ' } },
          { type: 'at', attrs: { id: 'a' } },
          { type: 'text', attrs: { content: ' ' + content } },
        ],
      }
      assert.equal(!!pipe.resolveSession(msg), selfId === 'a')
      await pipe.dispatch(msg)
    }
  }
  assert.deepEqual(hits, ['a', 'a'])
  assert.deepEqual(heard, ['b', 'b'])
})
