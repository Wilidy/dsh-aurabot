import { test } from 'node:test'
import assert from 'node:assert/strict'

export function registerQueueTests({ deferred, setup, event, at, until, watchTurn, settle }) {
  test('多人同时 @，其他人的独立提问排队，不抢占或重复回答', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const first = deferred()
    t.after(first.resolve)
    const inputs = []
    const s = setup(t, {
      brain: async ({ inputText }) => {
        inputs.push(inputText)
        const n = inputs.length
        if (n === 1) await first.promise
        return '<message>回答第' + n + '批</message>'
      },
    })
    await s.hub.onMessage(event('group', '推荐小说', [at]))
    t.mock.timers.tick(20001)
    await until(() => inputs.length === 1)
    const { agent, cancelled } = watchTurn(s)
    const incoming = ['推荐电影', '明天天气', '附近美食'].map((text, i) => {
      const ev = event('group', text, [at])
      ev.user_id = ev.sender.user_id = 90001 + i
      ev.sender.nickname = '同学' + i
      return ev
    })
    await Promise.all(incoming.map((ev) => s.hub.onMessage(ev)))
    await s.hub.onMessage(incoming[0])
    t.mock.timers.tick(20001)
    await settle()
    assert.equal(inputs.length, 1)
    first.resolve()
    for (let n = 0; n < 6; n++) {
      await settle()
      t.mock.timers.tick(20001)
    }
    assert.equal(cancelled(), 0)
    assert.equal(agent.steered.length, 0)
    assert.ok(inputs.length >= 2 && inputs.length <= 4)
    for (const text of ['推荐电影', '明天天气', '附近美食'])
      assert.equal(inputs.slice(1).join('').split(text).length - 1, 1, text)
    assert.equal(s.sent().length, inputs.length)
    assert.match(JSON.stringify(s.sent()[0]), /回答第1批/)
  })
}
