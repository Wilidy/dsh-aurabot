import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseInbound } from '../../packages/modules/chat/events/parse.ts'
import { workControl, waitForControl, workHeld } from '../../packages/modules/chat/subagent/work-control.ts'

const alice = { room: 'group:g#qq/one', login: 'bot', persona: 'fish', user: 'alice', valid: () => true }
function setup(ask) {
  const stopped = [],
    changed = []
  const job = {
    ...alice,
    id: 'job1',
    session: 'agent-1',
    title: '整理价格',
    phase: '执行中',
    current: () => !stopped.length,
    stop: (...p) => stopped.push(p),
    change: (t) => changed.push(t),
  }
  let rules = []
  const life = new AbortController()
  const handle = workControl({
    candidates: () => [job],
    ask,
    agreements: () => rules,
    recent: () => [],
    log: { warn() {} },
    model: () => ({ model: 'main' }),
    signal: life.signal,
  })
  return {
    handle,
    stopped,
    changed,
    job,
    life,
    set: (r) => {
      rules = r
    },
  }
}
test('打招呼暗号优先判断且阻止新工具，普通问候、转述和无权限用户不会控制他人工作', async () => {
  let count = 0
  const gate = Promise.withResolvers()
  const fixture = setup(async (input) => {
    count++
    assert.equal(input.model.model, 'main')
    assert.ok(input.noTools)
    const payload = JSON.parse(input.text)
    if (!payload.已验证约定?.length) return '{"action":"chat"}'
    if (payload.当前发言.includes('他说')) return '{"action":"chat"}'
    await gate.promise
    return '{"action":"stop","ids":["job1"]}'
  })
  const hi = (extra = {}) => fixture.handle({ ...alice, text: '嗨，下午好呀', ...extra })
  await hi()
  fixture.set([{ rule: '我打招呼就停手上的工作' }])
  await hi({ text: '他说要我停下来' })
  await hi({ user: 'other' })
  await hi({ login: 'other' })
  await hi({ persona: 'other' })
  await hi({ room: 'group:g#discord/one' })
  assert.equal(count, 2)
  assert.equal(fixture.stopped.length, 0)
  const response = hi({ room: 'group:other#qq/one' })
  assert.equal(workHeld('agent-1'), true)
  let finished = false
  const check = waitForControl('agent-1').then(() => {
    finished = true
  })
  await new Promise((r) => setImmediate(r))
  assert.equal(finished, false)
  gate.resolve()
  assert.equal((await response).handled, true)
  await check
  assert.equal(workHeld('agent-1'), false)
  assert.deepEqual(fixture.stopped, [[false, '发起人要求停止', false]])
})

test('正在判断时撤销约定，迟到的判断和失败都不能暂停或停止工作', async () => {
  for (const response of ['{"action":"stop","ids":["job1"]}', 'invalid']) {
    const gate = Promise.withResolvers()
    const f = setup(() => gate.promise)
    f.set([{ rule: '问好就停手' }])
    const query = f.handle({ ...alice, text: '你好' })
    assert.ok(workHeld('agent-1'))
    const pending = waitForControl('agent-1')
    f.set([])
    gate.resolve(response)
    assert.equal(await query, undefined)
    assert.equal(await pending, true)
    assert.deepEqual(f.stopped, [])
    assert.equal(workHeld('agent-1'), false)
  }
})

test('只转写本人语音，判断期间锁住新工具并把本人原话交给工作会话', async () => {
  let transcripts = 0,
    requests = 0
  const f = setup(async ({ text }) => {
    requests++
    assert.equal(JSON.parse(text).当前发言, '还要记下单价')
    return '{"action":"change","ids":["job1"]}'
  })
  const voice = async () => {
    transcripts++
    assert.equal(workHeld('agent-1'), true)
    return '还要记下单价'
  }
  await f.handle({ ...alice, user: 'other', text: '', voice })
  await f.handle({ ...alice, addressedElsewhere: true, text: '', voice })
  await f.handle({ ...alice, text: '', voice: async () => '' })
  assert.equal(transcripts, 0)
  assert.equal(requests, 0)
  await f.handle({ ...alice, text: '', voice })
  assert.equal(transcripts, 1)
  assert.equal(requests, 1)
  assert.deepEqual(f.changed, ['还要记下单价'])
  assert.equal(workHeld('agent-1'), false)
})

test('指令按模型判定执行，控制失败时挂起，不把未核验的修改交给工作会话', async () => {
  for (const action of ['pause', 'change', 'status', 'chat', 'clarify', 'stop', 'bad']) {
    const f = setup(async () => JSON.stringify({ action, ids: [action === 'bad' ? 'other' : 'job1'] }))
    const result = await f.handle({ ...alice, text: '修改第三项' })
    if (action === 'chat') assert.equal(result, undefined)
    if (action === 'status') assert.match(result.message, /执行中/)
    if (action === 'change') assert.deepEqual(f.changed, ['修改第三项'])
    if (['pause', 'clarify', 'bad'].includes(action)) assert.equal(f.stopped[0][0], true)
    if (action === 'stop') assert.equal(f.stopped[0][0], false)
    if (['chat', 'status', 'change'].includes(action)) assert.deepEqual(f.stopped, [])
  }
})

test('会话结束时立刻解除控制锁，已撤回的指令不接受迟到判断', async () => {
  const gate = Promise.withResolvers()
  const f = setup(() => gate.promise)
  const query = f.handle({ ...alice, text: '等一下' })
  const waiting = waitForControl('agent-1', f.life.signal)
  f.life.abort()
  await query
  assert.equal(await waiting, false)
  gate.resolve('{"action":"stop","ids":["job1"]}')
  assert.deepEqual(f.stopped, [])
  assert.equal(workHeld('agent-1'), false)
})

test('控制消息只保留本人文字和已转写的话，剔除文件名、卡片、代转语音和回复引用', () => {
  const words = (content) => ({ type: 'text', attrs: { content } })
  const heard = (content) => ({
    type: 'voice',
    children: [{ type: 'translateVoice', children: [words(content)] }],
  })
  const parsed = parseInbound(
    {
      bot: { platform: 'qq', id: 'one', selfId: '1' },
      userId: 'alice',
      type: 'group',
      channelId: 'g',
      elements: [
        words('我说'),
        heard('下午好'),
        { type: 'quote', attrs: { id: 'q' }, children: [words('停')] },
        { type: 'file', attrs: { name: '都停下来.txt' } },
        { type: 'image', attrs: { alt: '停' } },
        { type: 'forward', children: [{ type: 'message', children: [heard('全部停下'), words('停')] }] },
      ],
    },
    () => '',
  )
  assert.equal(parsed.authoredText, '我说下午好')
  assert.match(parsed.text, /全部停下/)
})
