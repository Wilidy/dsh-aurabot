import { test } from 'node:test'
import assert from 'node:assert/strict'

export function registerPokesTests({ setup, poke, until, settle, event, OWNER, deferred, at, GROUP }) {
  test('群聊戳完后紧接着追问，无需 @ 也能越过刹车和关闭插话的设置', async (t) => {
    t.mock.timers.enable({
      apis: ['Date', 'setTimeout'],
      now: new Date(2026, 10, 4, 14, 5).getTime(),
    })
    const s = setup(t, {
      patch: { group: { interjectChance: 0, burstMax: 1, quietHours: [0, 0] } },
      brain: async () => {
        t.mock.timers.setTime(Date.now() + 1)
        return '<message>继续聊呀</message>'
      },
    })
    await s.hub.onPoke(poke('group'))
    t.mock.timers.tick(15001)
    await until(() => s.fake.turns.length === 1 && s.sent().length === 1)
    await settle()
    await s.hub.onMessage(event('group', '人呢'))
    t.mock.timers.tick(15001)
    await until(() => s.fake.turns.length === 2 && s.sent().length === 2)
    assert.match(s.fake.turns[1].userText, /人呢/)
    await settle()
    const other = '40000004'
    const toOther = { type: 'at', data: { qq: other } }
    await s.hub.onMessage(event('group', '普通无关群消息', [toOther]))
    const answer = event('group', '在吗', [{ type: 'at', data: { qq: OWNER } }])
    answer.user_id = Number(other)
    answer.sender = { user_id: Number(other), nickname: '群友' }
    await s.hub.onMessage(answer)
    t.mock.timers.tick(15001)
    await settle()
    assert.equal(s.fake.turns.length, 2, '群友互相追问不能误判成在叫她')
  })

  test('私聊第四条之后撤回第一条，保持输入顺序并拦下未送出的旧回答', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const hold = deferred()
    const inputs = []
    const s = setup(t, { brain: async ({ inputText }) => {
      inputs.push(inputText)
      if (inputs.length === 1) {
        await hold.promise
        return '<message>过期的回答</message>'
      }
      return '<message>已调整</message>'
    } })
    const first = event('private', '第一条')
    for (const ev of [first, event('private', '第二条'), event('private', '第三条')])
      await s.hub.onMessage(ev)
    t.mock.timers.tick(20001)
    await until(() => inputs.length === 1)
    await s.hub.onMessage(event('private', '第四条'))
    const deletion = { action: 'recall', type: 'private', userId: OWNER, channelId: OWNER,
      messageId: String(first.message_id), timestamp: Date.now() }
    await s.hub.onNotice(deletion)
    await s.hub.onNotice(deletion)
    hold.resolve()
    await settle()
    t.mock.timers.tick(20001)
    await until(() => inputs.length === 2 && s.sent().length > 0)
    assert.match(inputs[0], /第一条[\s\S]*第二条[\s\S]*第三条/)
    assert.match(inputs[1], /第四条[\s\S]*message-deleted/)
    assert.equal(inputs[1].match(/message-deleted/g).length, 1)
    assert.ok(inputs[1].includes('"messageId":"' + first.message_id + '"'))
    assert.doesNotMatch(JSON.stringify(s.sent()), /过期的回答/)
    assert.match(JSON.stringify(s.sent()), /已调整/)
  })

  test('群友互戳和撤回留到下轮，直接戳机器人打断尚未发送的回复', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const hold = deferred()
    const frames = []
    const s = setup(t, { brain: async (frame) => {
      frames.push(frame)
      if (frames.length === 1) {
        await hold.promise
        return '<message>原回答</message>'
      }
      return '<message>戳到啦</message>'
    } })
    await s.hub.onMessage(event('group', '你在吗', [at]))
    t.mock.timers.tick(20001)
    await until(() => frames.length === 1)
    const base = { type: 'group', userId: OWNER, channelId: GROUP }
    await s.hub.onNotice({ ...base, action: 'poke', targetId: '900009' })
    await s.hub.onNotice({ ...base, action: 'recall', messageId: 'earlier-1' })
    assert.equal(frames.length, 1)
    await s.hub.onPoke(poke('group'))
    hold.resolve()
    await settle()
    t.mock.timers.tick(20001)
    await until(() => frames.length === 2 && s.sent().length > 0)
    assert.doesNotMatch(JSON.stringify(s.sent()), /原回答/)
    assert.match(JSON.stringify(s.sent()), /戳到啦/)
    const input = frames[1].text + frames[1].ctxText
    assert.match(input, /戳/)
    assert.match(input, /earlier-1/)
    assert.match(input, /900009/)
  })

  test('仅群友撤回或互戳时，正在思考的回答仍能发出', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const hold = deferred(), started = deferred()
    const s = setup(t, { brain: async () => {
      started.resolve()
      await hold.promise
      return '<message>原回答仍然有效</message>'
    } })
    await s.hub.onMessage(event('group', '你怎么看', [at]))
    t.mock.timers.tick(20001)
    await started.promise
    const base = { type: 'group', userId: OWNER, channelId: GROUP }
    await s.hub.onNotice({ ...base, action: 'poke', targetId: '900009' })
    await s.hub.onNotice({ ...base, action: 'recall', messageId: 'unrelated' })
    hold.resolve()
    await until(() => s.sent().length === 1)
    assert.match(JSON.stringify(s.sent()), /原回答仍然有效/)
    t.mock.timers.tick(20001)
    await settle()
    assert.equal(s.fake.turns.length, 1)
  })
}
