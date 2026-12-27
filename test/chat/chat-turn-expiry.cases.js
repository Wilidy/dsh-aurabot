import test from 'node:test'
import assert from 'node:assert/strict'

export function registerExpiryTests({ deferred, setup, event, at, until, watchTurn, settle, recallEvent }) {
  test('无排队消息时超时也清理运行状态，取消出错不影响下次发言', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const hold = deferred()
    t.after(hold.resolve)
    let calls = 0
    const s = setup(t, {
      patch: { chat: { turnTimeoutMinutes: 1, inputWait: { mode: 'off' } } },
      brain: async () => {
        if (++calls === 1) {
          await hold.promise
          return '<message>不该发出</message>'
        }
        return '<message>正常答复</message>'
      },
    })
    const original = event('private', '第一条问题？')
    const room = 'private:' + original.user_id + '#qq/adapter-onebot'
    await s.hub.onMessage(original)
    t.mock.timers.tick(1)
    await until(() => calls === 1)
    const { agent } = watchTurn(s)
    agent.cancel = () => { throw Error('模拟取消失败') }
    t.mock.timers.tick(60000)
    assert.equal(s.hub.busy(), false)
    assert.equal(s.hub.turnRunning(room), false)
    await s.hub.onMessage(event('private', '新的问题？'))
    t.mock.timers.tick(1)
    await until(() => s.sent().length === 1)
    hold.resolve()
    await until(() => s.fake.turns.length === 2)
    await settle()
    assert.equal(s.sent().length, 1)
    assert.match(JSON.stringify(s.sent()), /正常答复/)
  })

  for (const kind of ['private', 'group']) {
    const say = (text, extra = []) => event(kind, text, kind === 'group' ? [at, ...extra] : extra)
    test(kind + ' 超时自动唤醒排队消息，旧会话迟到不发、不释放下一轮', async t => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
      const first = deferred()
      const next = deferred()
      t.after(first.resolve)
      t.after(next.resolve)
      const inputs = []
      const minutes = kind === 'private' ? 1 : 30
      const s = setup(t, {
        patch: { chat: { turnTimeoutMinutes: minutes, inputWait: { mode: 'off' } } },
        brain: async ({ inputText }) => {
          inputs.push(inputText)
          if (inputs.length === 1) {
            await first.promise
            return '<message>超时旧结果</message>'
          }
          await next.promise
          return '<message>最新结果</message>'
        },
      })
      await s.hub.onMessage(say('第一条问题？'))
      t.mock.timers.tick(20001)
      await until(() => inputs.length === 1)
      const { agent, cancelled } = watchTurn(s)
      t.mock.timers.tick(12000)
      await s.hub.onMessage(say('第二条问题？'))
      t.mock.timers.tick(20001)
      await settle()
      assert.equal(inputs.length, 1)
      t.mock.timers.tick(minutes * 60000 - 32001)
      await until(() => inputs.length === 2)
      assert.match(inputs[1], /第二条问题/)
      assert.equal(cancelled(), 1)
      assert.equal(agent.contexts.size, 0)
      assert.equal(agent.tools.size, 0)
      assert.equal(s.fake.agents.size, 2)
      first.resolve()
      await until(() => s.fake.turns.length === 1)
      await settle()
      assert.equal(s.sent().length, 0)
      assert.equal(s.hub.busy(), true)
      next.resolve()
      await until(() => s.sent().length === 1)
      await settle()
      assert.equal(s.hub.busy(), false)
      assert.equal(inputs.length, 2)
      assert.match(JSON.stringify(s.sent()), /最新结果/)
      assert.doesNotMatch(JSON.stringify(s.sent()), /超时旧结果/)
    })
    test(kind + ' 合批撤回保留原文和图片，提示指向原作者、撤回人和消息 ID', async t => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
      const s = setup(t, { brain: async () => '/' })
      const picture = { type: 'image', data: {
        file: 'base64://iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5S8AAAAASUVORK5CYII=',
      } }
      const original = say('刚才那张图', [picture])
      const notice = recallEvent(original)
      if (kind === 'group') notice.operatorId = '30000444'
      await s.hub.onMessage(original)
      await s.hub.onNotice(notice)
      await s.hub.onNotice(notice)
      await s.hub.onMessage(say('更正，请等一下'))
      t.mock.timers.tick(20001)
      await until(() => s.fake.turns.length === 1)
      const { userText, images } = s.fake.turns[0]
      assert.equal(images, 1)
      assert.ok(userText.includes('id="' + original.message_id + '"'))
      assert.match(userText, /刚才那张图[\s\S]*message-deleted/)
      assert.equal(userText.match(/message-deleted/g)?.length, 1)
      assert.ok(userText.includes('"userId":"' + original.user_id + '"'))
      assert.ok(userText.includes('"operatorId":"' + (notice.operatorId || original.user_id) + '"'))
      assert.ok(userText.includes('"messageId":"' + original.message_id + '"'))
      assert.match(userText, /默认不提及撤回或原内容/)
      assert.match(userText, /更正，请等一下/)
      assert.equal(s.sent().length, 0)
    })
  }
}
