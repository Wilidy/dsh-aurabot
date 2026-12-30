import { test } from 'node:test'
import { getEventListeners } from 'node:events'
import assert from 'node:assert/strict'
import { createPersonaAttention } from '../../src/chat/persona-attention.ts'
import { interestWeight } from '../../src/chat/interest.ts'

const tick = () => new Promise((r) => setImmediate(r))

test('释放人格调度时，排队与刚获准的请求都不启动，移除中止监听', async () => {
  const a = createPersonaAttention()
  const ctl = new AbortController()
  let invoked = 0
  const requests = Array.from({ length: 8 }, (_, i) =>
    a.think('fish', 'group:' + i, 'one', ctl.signal, async () => invoked++),
  )
  assert.ok(a.pending() > 0)
  assert.ok(getEventListeners(ctl.signal, 'abort').length > 0)
  a.dispose()
  const done = await Promise.allSettled(requests)
  assert.ok(done.every((x) => x.status === 'rejected'))
  assert.equal(invoked, 0)
  assert.equal(getEventListeners(ctl.signal, 'abort').length, 0)
  assert.equal(a.sizes().lanes, 0)
})

test('同人格 100 个闲置群、十群并发准备、顺序发言，异常后不会锁死', async () => {
  const a = createPersonaAttention()
  let n = 0,
    max = 0,
    saying = 0,
    spoken = 0
  const rooms = Array.from({ length: 100 }, (_, i) => 'group:' + i + '#qq/adapter')
  for (const room of rooms) a.observe('cat', room, 'one', 'uid', '1')
  assert.equal(a.pending(), 0)
  async function* generate() {
    max = Math.max(max, ++n)
    await tick()
    n--
    yield 1
  }
  await Promise.all(
    rooms.slice(0, 10).map(async (room) => {
      for await (const x of a.prepare('cat', room, 'one', undefined, generate)) {
        await a.speak('cat', room, 'one', async () => {
          assert.equal(++saying, 1)
          await tick()
          saying--
          spoken += x
          return { sent: 'ok' }
        })
      }
    }),
  )
  assert.equal(max, 4)
  assert.equal(spoken, 10)
  assert.equal(a.pending(), 0)
  await assert.rejects(
    a.speak('cat', rooms[0], 'one', async () => {
      throw Error('cancel')
    }),
  )
  assert.ok(await a.speak('cat', rooms[0], 'one', async () => true))
  a.dispose()
})

test('真实调度器虚拟时钟：百群，连续六轮十群点名，每轮另有一次主动插话', async (t) => {
  const base = 1_800_000_000_000
  let now = base
  const a = createPersonaAttention(() => now)
  const rooms = Array.from({ length: 100 }, (_, i) => 'group:room-' + i + '#satori/adapter')
  for (const room of rooms) a.observe('cat', room, 'one', 'idle', '1')
  const events = [],
    jobs = [],
    latencies = []
  const wait = (ms) => new Promise((done) => events.push({ at: now + ms, done }))
  let active = 0,
    max = 0,
    sending = 0,
    invocations = 0,
    chatter = 0
  async function advance(until) {
    await tick()
    while (events.length) {
      events.sort((a, b) => a.at - b.at)
      if (events[0].at > until) break
      const item = events.shift()
      now = item.at
      item.done()
      await tick()
    }
    now = until
  }
  function offer(room, index, voluntary) {
    const start = now
    a.observe('cat', room, 'one', 'uid', 'request-' + index)
    a.focus('cat', room, 'one', 'topic', voluntary ? 1 : 6, true)
    jobs.push(
      a
        .think('cat', room, 'one', undefined, async () => {
          invocations++
          max = Math.max(max, ++active)
          await wait(2000)
          active--
        })
        .then(() =>
          a.speak('cat', room, 'one', async () => {
            assert.equal(++sending, 1)
            await wait(400)
            if (voluntary) chatter++
            latencies.push(now - start)
            sending--
            return { sent: true }
          }),
        ),
    )
  }
  for (let i = 0; i < 6; i++) {
    // One hot group does not get to starve a volunteer waiting behind mentions.
    for (let j = 0; j <= 10; j++) offer(rooms[(i * 10 + j) % 100], i * 11 + j, j === 10)
    await advance(base + (i + 1) * 10000)
    assert.equal(latencies.length, 11 * (i + 1))
    assert.equal(a.pending(), 0)
  }
  await Promise.all(jobs)
  assert.equal(invocations, 66)
  assert.equal(chatter, 6)
  assert.ok(max > 4 && max <= 6)
  assert.ok(Math.max(...latencies) < 10000)
  assert.equal(a.sizes().lanes, 0)
  assert.equal(a.sizes().speaking, 0)
  t.diagnostic(
    JSON.stringify({
      max,
      chatter,
      invocations,
      mean: Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length),
      last: Math.max(...latencies),
      pending: a.pending(),
    }),
  )
  a.dispose()
})

test('有限关注缓存，跨日不复用旧话题，独立人格可发言，停止后丢弃等待中的发送', async () => {
  let now = 1700000000000
  const a = createPersonaAttention(() => now)
  for (let i = 0; i < 25000; i++) {
    const chat = 'group:room-' + (i % 1200) + '#discord/bot'
    a.observe('cat', chat, 'self', 'u' + i, 'm' + i, now)
    now += 120000
  }
  assert.deepEqual(a.sizes(), { rooms: 1024, visitors: 8192, seen: 8192, lanes: 0, speaking: 0 })
  const room = 'channel:ABC#telegram/t'
  a.observe('cat', room, 'self', 'alice', '1')
  now += 8 * 3600_000
  a.observe('cat', room, 'self', 'bob', '2')
  now += 60_000
  a.observe('cat', room, 'self', 'alice', '3')
  assert.match(a.timeNote('cat', room, 'self', now, 'alice'), /该用户上次来信8小时1分钟前/)
  let done
  const hold = a.speak(
    'cat',
    room,
    'self',
    () =>
      new Promise((resolve) => {
        done = resolve
      }),
  )
  const delayed = a.speak('cat', room, 'self', () => assert.fail('已停止，不能再发言'))
  await a.speak('dog', room, 'other', async () => true)
  a.dispose()
  done(true)
  await hold
  await assert.rejects(delayed, /已关闭/)
  assert.deepEqual(a.sizes(), { rooms: 0, visitors: 0, seen: 0, lanes: 0, speaking: 0 })
})

test('同一平台同一账号不同连接去重，其他账号和人格独立，跨时段保留时间断点', () => {
  let t = 1700000000000
  const a = createPersonaAttention(() => t)
  const chat = 'group:room#qq/one'
  const record = (id = '1', bot = 'one', login = 'self', p = 'cat') =>
    a.observe(p, 'group:room#qq/' + bot, login, 'user', id)
  assert.ok(record())
  assert.equal(record('1', 'two'), false)
  assert.ok(record('1', 'two', 'new'))
  assert.ok(record('1', 'two', 'self', 'dog'))
  a.focus('cat', chat, 'self', 'weather', 6, true)
  t += 10 * 3600000
  record('2')
  t += 1500
  record('3')
  assert.equal(a.room('cat', chat, 'self').scene, undefined)
  assert.match(a.timeNote('cat', chat, 'self'), /10小时前.*最新发言/)
  assert.doesNotMatch(a.timeNote('cat', chat, 'self'), /上轮对话/)
})

test('等待中的关注请求可主动取消或随服务销毁，背景热度与关系正向参与权重', async () => {
  const a = createPersonaAttention()
  let ready
  const held = new Promise((r) => {
    ready = r
  })
  const ask = async (signal) => {
    for await (const _ of a.prepare('x', 'channel', 'bot', signal, async function* () {
      await held
      yield 1
    })) {
    }
  }
  const busy = [ask(), ask()]
  const ctrl = new AbortController()
  const wait = ask(ctrl.signal)
  ctrl.abort()
  await assert.rejects(wait)
  const next = ask()
  a.dispose()
  await assert.rejects(next)
  ready()
  await Promise.all(busy)
  const base = interestWeight({}, '天气', [], [], 5000)
  const hot = Array.from({ length: 6 }, (_, uid) => ({ uid, t: 3000, text: '嗨' }))
  assert.ok(interestWeight({}, '天气', [], hot, 5000) > base)
  assert.ok(interestWeight({ group: 55, tags: ['特别关心'] }, '天气', [], [], 5000) > base)
  assert.ok(interestWeight({}, '嗨', [], hot, 5000) < base)
})
