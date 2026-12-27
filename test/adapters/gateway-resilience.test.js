import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startMockOneBot } from '../helpers/mock-onebot.js'

const { createOneBotClient, OneBotError, messageDedupeKey } =
  await import('../../packages/adapters/qq/onebot-v11/src/client.ts')

const silent = { info() {}, warn() {}, debug() {}, error() {} }

function client(fetchImpl, opts = {}) {
  const calls = []
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return fetchImpl(url, init)
  }
  const c = createOneBotClient({
    endpoint: () => ({ httpUrl: 'http://127.0.0.1:3000', httpToken: '', wsUrl: '', wsToken: '' }),
    onEvent: () => {},
    onState: () => {},
    log: silent,
    retryDelays: [10, 10],
    ...opts,
  })
  return {
    c,
    calls,
    restore: () => {
      globalThis.fetch = orig
    },
  }
}

test('网络层失败会重试，成功后正常返回', async () => {
  let n = 0
  const h = client(async () => {
    n++
    if (n < 3)
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    return new Response(JSON.stringify({ status: 'ok', data: { message_id: 7 } }), { status: 200 })
  })
  try {
    const data = await h.c.call('send_private_msg', { user_id: 1, message: 'hi' })
    assert.equal(data.message_id, 7)
    assert.equal(h.calls.length, 3, '失败两次后第三次成功')
  } finally {
    h.restore()
  }
})

test('重试用完还失败：报错里写清楚连不上网关（不像原来只说 fetch failed）', async () => {
  const h = client(async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
  })
  try {
    await assert.rejects(
      () => h.c.call('send_private_msg', {}),
      (err) => {
        assert.ok(err instanceof OneBotError)
        assert.match(err.message, /连不上 QQ 网关/)
        assert.match(err.message, /ECONNREFUSED/)
        assert.equal(h.calls.length, 3, '一共试 3 次（初始 + 2 次重试）')
        return true
      },
    )
  } finally {
    h.restore()
  }
})

test('stop 立即结束所有重试等待，重启后旧请求也不能继续', async () => {
  let waits = 0,
    ready
  const waiting = new Promise((resolve) => {
    ready = resolve
  })
  const h = client(
    async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    },
    {
      retryDelays: [10_000],
      log: {
        ...silent,
        warn() {
          if (++waits === 2) ready()
        },
      },
    },
  )
  try {
    const first = h.c.call('send_private_msg', {}).catch((error) => error)
    const second = h.c.call('send_group_msg', {}).catch((error) => error)
    await waiting
    h.c.stop()
    await assert.rejects(() => h.c.call('after_stop', {}), /已停止/)
    assert.equal(h.calls.length, 2)
    h.c.start()
    let timer
    const result = await Promise.race([
      Promise.all([first, second]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('重试等待没有立即结束')), 500)
      }),
    ]).finally(() => clearTimeout(timer))
    assert.ok(result.every((error) => error instanceof OneBotError && /已停止/.test(error.message)))
    assert.equal(h.calls.length, 2)
  } finally {
    h.c.stop()
    h.restore()
  }
})

test('重试日志触发 stop 时不会留下新的等待', async () => {
  let h
  h = client(
    async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    },
    {
      retryDelays: [10_000],
      log: {
        ...silent,
        warn() {
          h.c.stop()
        },
      },
    },
  )
  try {
    const error = await h.c.call('send_private_msg', {}).catch((error) => error)
    assert.match(error.message, /已停止/)
    assert.equal(h.calls.length, 1)
  } finally {
    h.c.stop()
    h.restore()
  }
})

test('请求在途时 stop，连接失败后不再重试', async () => {
  let enter, release
  const entered = new Promise((resolve) => {
    enter = resolve
  })
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const h = client(async () => {
    enter()
    await gate
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
  })
  try {
    const work = h.c.call('send_private_msg', {}).catch((error) => error)
    await entered
    h.c.stop()
    release()
    const error = await work
    assert.match(error.message, /已停止/)
    assert.equal(h.calls.length, 1)
  } finally {
    release()
    h.c.stop()
    h.restore()
  }
})

test('业务错误不重试（retcode 不为 0 直接抛）', async () => {
  const h = client(
    async () =>
      new Response(JSON.stringify({ status: 'failed', retcode: 1404, message: '没权限' }), {
        status: 200,
      }),
  )
  try {
    await assert.rejects(() => h.c.call('send_private_msg', {}), /没权限/)
    assert.equal(h.calls.length, 1, '业务错误只调一次')
  } finally {
    h.restore()
  }
})

test('OneBot HTTP 默认等待五分钟，显式超时仍优先，回执不明时不重发', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = client(
    async (_, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
  )
  try {
    const first = h.c.call('send_group_msg', {})
    const second = h.c.call('get_login_info', {}, { timeoutMs: 4000 })
    t.mock.timers.tick(4000)
    await assert.rejects(second, /超时/)
    t.mock.timers.tick(295999)
    assert.equal(h.calls[0].init.signal.aborted, false)
    t.mock.timers.tick(1)
    await assert.rejects(first, { outcome: 'unknown', message: 'send_group_msg 失败：超时' })
    assert.equal(h.calls.length, 2)
  } finally {
    h.restore()
  }
})

test('OneBot WebSocket 私聊发送同样默认等待五分钟', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests = []
  const original = globalThis.WebSocket
  let socket
  globalThis.WebSocket = class {
    constructor() { socket = this }
    readyState = 1
    send(request) {
      requests.push(JSON.parse(request))
    }
    close() {}
  }
  const c = createOneBotClient({ endpoint: () => ({ wsUrl: 'ws://localhost' }), log: silent })
  try {
    c.start()
    socket.onopen()
    const result = c.call('send_private_msg', {})
    let expired = false
    result.catch(() => {
      expired = true
    })
    t.mock.timers.tick(299999)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(expired, false)
    t.mock.timers.tick(1)
    await assert.rejects(result, { outcome: 'unknown', message: 'send_private_msg 失败：超时' })
    assert.equal(requests.length, 1)
  } finally {
    c.stop()
    globalThis.WebSocket = original
  }
})

test('OneBot 握手卡住、只有 error 或登录未就绪时重连，迟到的连接不能重新上线', async (t) => {
  const { createOneBotConnection } = await import('../../packages/adapters/qq/onebot-v11/src/connection.ts')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const original = globalThis.WebSocket
  const sockets = []
  globalThis.WebSocket = class {
    readyState = 0
    constructor() { sockets.push(this) }
    close() { this.readyState = 3 }
    send(body) { this.request = JSON.parse(body) }
    async login(user_id) {
      this.readyState = 1
      this.onopen()
      assert.equal(this.request.action, 'get_login_info')
      this.onmessage({ data: JSON.stringify({ echo: this.request.echo, status: 'ok', data: { user_id } }) })
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  const online = []
  const conn = createOneBotConnection({
    endpoint: () => ({ wsUrl: 'ws://localhost' }), log: silent,
    enabled: () => true, expectedAccount: () => '12345',
    onOnline: (bot) => online.push(bot.selfId), onState() {}, onOffline() {}, onEvent() {},
  })
  t.after(() => {
    conn.client.stop()
    globalThis.WebSocket = original
  })
  conn.client.start()
  t.mock.timers.tick(15000)
  assert.equal(sockets[0].readyState, 3)
  t.mock.timers.tick(5000)
  sockets[0].onopen()
  assert.equal(sockets[0].request, undefined)
  sockets[1].onerror()
  t.mock.timers.tick(5000)
  await sockets[2].login(0)
  assert.equal(conn.verified, false)
  t.mock.timers.tick(5000)
  await sockets[3].login(12345)
  assert.deepEqual(online, ['12345'])
  sockets[3].onclose({ code: 1006 })
  t.mock.timers.tick(5000)
  await sockets[4].login(45678)
  assert.equal(conn.wrongAccount, '45678')
  assert.equal(conn.verified, false)
  t.mock.timers.tick(60000)
  assert.equal(sockets.length, 5)
  assert.equal(online.length, 1)
})

test('超时不重试（可能已经发出去了，重试会重复）', async () => {
  const h = client(async () => {
    throw Object.assign(new Error('aborted'), { name: 'AbortError' })
  })
  try {
    await assert.rejects(() => h.c.call('send_private_msg', {}), /超时/)
    assert.equal(h.calls.length, 1, '超时只调一次')
  } finally {
    h.restore()
  }
})

test('读取 HTTP 回执时超时仍然报告超时，不按业务失败处理', async () => {
  const h = client(async () => ({
    status: 200,
    json: async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    },
  }))
  try {
    await assert.rejects(
      () => h.c.call('send_private_msg', {}),
      (err) => {
        assert.equal(err.uncertain, true)
        assert.match(err.message, /超时/)
        return true
      },
    )
    assert.equal(h.calls.length, 1)
  } finally {
    h.restore()
  }
})

test('连接建立后断开或回执无法解析：结果不确定，不自动重试', async () => {
  for (const fetchImpl of [
    async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
    },
    async () => new Response('不是 JSON', { status: 200 }),
  ]) {
    const h = client(fetchImpl)
    try {
      await assert.rejects(
        () => h.c.call('send_private_msg', {}),
        (err) => {
          assert.equal(err.uncertain, true)
          assert.equal(err.transport, false)
          return true
        },
      )
      assert.equal(h.calls.length, 1)
    } finally {
      h.restore()
    }
  }
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (fn, ms = 5000) => {
  const t = Date.now()
  while (Date.now() - t < ms) {
    if (await fn()) return true
    await sleep(20)
  }
  return false
}
const wsClient = (mock, events) =>
  createOneBotClient({
    endpoint: () => ({
      httpUrl: mock.httpUrl,
      wsUrl: mock.wsUrl,
      httpToken: mock.token,
      wsToken: mock.token,
    }),
    onEvent: (ev) => events.push(ev),
    onState: () => {},
    log: silent,
  })

test('messageDedupeKey：只在有真实 message_id 时按聊天去重', () => {
  const priv = { post_type: 'message', message_type: 'private', user_id: 10001, message_id: 42 }
  assert.equal(messageDedupeKey(priv), 'private:10001|42')
  assert.equal(messageDedupeKey({ ...priv, message_id: '42' }), 'private:10001|42')
  assert.equal(messageDedupeKey({ ...priv, message_type: 'group', group_id: 555 }), 'group:555|42')
  assert.equal(messageDedupeKey({ ...priv, message_id: 0 }), '')
  assert.equal(messageDedupeKey({ ...priv, message_id: '' }), '')
  assert.equal(messageDedupeKey({ post_type: 'notice', message_id: 42 }), '')
})

test('restart 后只保留一条 WS 连接：同一事件不会投递两遍', { timeout: 15000 }, async () => {
  const mock = await startMockOneBot({ selfId: '20000002' })
  const events = []
  const c = wsClient(mock, events)
  try {
    c.start()
    assert.equal(await until(() => mock.connected() === 1), true, '第一次应该连上一条 WS')
    c.restart()

    await sleep(2600)
    assert.equal(mock.connected(), 1, 'restart 后只能有一条 WS 连接')
    mock.push({
      message_type: 'private',
      user_id: 10001,
      message_id: 101,
      message: [{ type: 'text', data: { text: '/help' } }],
      sender: { user_id: 10001, nickname: '主人' },
    })
    await sleep(300)
    assert.equal(
      events.filter((e) => e.message_id === 101).length,
      1,
      '同一条命令只应该交给上层一次',
    )
  } finally {
    c.stop()
    await mock.close()
  }
})

test(
  '同一 message_id 重复投递只处理一次；不同聊天的同号消息互不影响',
  { timeout: 10000 },
  async () => {
    const mock = await startMockOneBot({ selfId: '20000002' })
    const events = []
    const c = wsClient(mock, events)
    try {
      c.start()
      assert.equal(await until(() => mock.connected() === 1), true)
      const priv = {
        message_type: 'private',
        user_id: 10001,
        message_id: 202,
        message: [{ type: 'text', data: { text: '/help' } }],
        sender: { user_id: 10001, nickname: '主人' },
      }
      mock.push(priv)
      mock.push(priv)
      await sleep(300)
      assert.equal(
        events.filter((e) => e.message_id === 202).length,
        1,
        '重复投递的 message_id 只算一次',
      )
      mock.push({ ...priv, message_type: 'group', group_id: 555, user_id: 10002 })
      await sleep(300)
      assert.equal(
        events.filter((e) => e.message_id === 202).length,
        2,
        '不同聊天同号消息不能被误去重',
      )
    } finally {
      c.stop()
      await mock.close()
    }
  },
)
