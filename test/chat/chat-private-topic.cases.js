import test from 'node:test'
import assert from 'node:assert/strict'

const file = 'base64://iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5S8AAAAASUVORK5CYII='
const image = { type: 'image', data: { file } }
const sticker = { type: 'image', data: { file, sub_type: 1, summary: '[动画表情]' } }
const reply = id => ({ type: 'reply', data: { id: String(id) } })
const original = '<message>推荐阅读《三体》</message>'
const another = '<message>另一件事</message>'

export function registerPrivateTopicTests({ deferred, setup, event, sessionOf, until, watchTurn, settle, recallEvent }) {
  const say = (text, extra = []) => event('private', text, extra)
  const history = () => say('那年旅行去哪了', [reply('42')])
  const emoji = () => say('', [sticker])

  async function start(t, { authority = 5, answer = another, first = original, member = false, patch = {} } = {}) {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const hold = deferred()
    t.after(hold.resolve)
    const inputs = []
    const s = setup(t, {
      patch: member ? { inboundAccess: { privateUsers: [{ platform: 'qq', id: '10000444' }] } } : patch,
      brain: async ({ inputText, images }) => {
        inputs.push({ inputText, images: images.length })
        if (inputs.length > 1) return answer
        await hold.promise
        return first
      },
    })
    const send = async ev => {
      if (member) ev.user_id = ev.sender.user_id = 10000444
      return s.hub.onMessage(Object.assign(sessionOf(s.hub.bot(), ev), { authority }))
    }
    const question = say('推荐一本科幻小说？')
    await send(question)
    t.mock.timers.tick(20001)
    await until(() => inputs.length === 1)
    const { agent, cancelled } = watchTurn(s)
    const step = block => s.fake.emit('session/event', agent.session, {
      type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [block] } },
    })
    const recall = ev => s.hub.onNotice(recallEvent(ev))
    async function tick() {
      t.mock.timers.tick(2001)
      await settle()
    }
    async function finish() {
      hold.resolve()
      for (let i = 0; i < 4; i++) {
        await settle()
        t.mock.timers.tick(20001)
      }
      await settle()
      return s.sent().map(c => c.params.message.filter(seg => seg.type === 'text').map(seg => seg.data.text).join(''))
    }
    return { send, recall, question, agent, cancelled, tick, finish, inputs, step }
  }

  for (const [name, make] of [['独立贴纸', emoji], ['历史引用', history]]) {
    for (const answer of [another, '/']) {
      test('#828 主人私聊中' + name + (answer === '/' ? '沉默' : '单独回答') + '不覆盖正在生成的原答复', async t => {
        const p = await start(t, { answer })
        const ev = make()
        await p.send(ev)
        await p.send(ev)
        await p.tick()
        assert.equal(p.inputs.length, 1)
        const sent = await p.finish()
        assert.deepEqual(sent, answer === '/' ? ['推荐阅读《三体》'] : ['推荐阅读《三体》', '另一件事'])
        assert.equal(p.agent.steered.length, 0)
        assert.equal(p.agent.submitted, 2)
        assert.equal(p.inputs.length, 2)
        assert.equal(p.inputs[1].inputText.split('id="' + ev.message_id + '"').length, 2)
        assert.match(p.inputs[1].inputText, name === '独立贴纸' ? /动画表情/ : /<quote id="42".*那年旅行/)
      })
    }

    test('#828 单独撤回排队的' + name + '时不影响原问题', async t => {
      const p = await start(t)
      const ev = make()
      await p.send(ev)
      await p.tick()
      await p.recall(ev)
      await p.send(ev)
      assert.deepEqual(await p.finish(), ['推荐阅读《三体》'])
      assert.equal(p.agent.steered.length, 0)
      assert.equal(p.inputs.length, 1)
    })

    test('#828 首段正文已暂存再收到' + name + '，首段仍投递一次', async t => {
      const p = await start(t, { first: '' })
      p.step({ type: 'text', text: original })
      await p.send(make())
      await p.tick()
      assert.deepEqual(await p.finish(), ['推荐阅读《三体》', '另一件事'])
    })

    test('#828 普通成员私聊' + name + '原本的 steer 策略保持不变', async t => {
      const p = await start(t, { authority: 1, member: true })
      await p.send(make())
      await p.tick()
      assert.equal(p.agent.steered.length, 1)
      assert.deepEqual(await p.finish(), ['另一件事'])
    })
  }

  test('#828 配置中有主人绑定，兼容适配器尚未标注权限等级的私聊', async t => {
    const p = await start(t, { authority: 1 })
    await p.send(emoji())
    await p.tick()
    assert.deepEqual(await p.finish(), ['推荐阅读《三体》', '另一件事'])
  })

  test('#828 已调用工具的轮次仍按原逻辑合入补充', async t => {
    const p = await start(t)
    p.step({ type: 'tool-call', name: 'aura-tool-load_tools', id: 'load' })
    await p.send(emoji())
    await p.tick()
    assert.equal(p.agent.steered.length, 1)
    assert.deepEqual(await p.finish(), ['另一件事'])
  })

  test('#828 关闭输入等待时，原回答与贴纸各自的多个气泡按序完整投递', async t => {
    const p = await start(t, {
      first: original + '<message>是科幻长篇</message>',
      answer: another + '<message>这个表情真有趣</message>',
      patch: { chat: { inputWait: { mode: 'off' }, everyStep: 'auto' } },
    })
    await p.send(emoji())
    await p.tick()
    assert.deepEqual(await p.finish(), ['推荐阅读《三体》', '是科幻长篇', '另一件事', '这个表情真有趣'])
    assert.equal(p.inputs[1].images, 1)
  })

  test('#828 贴纸后的文字补充仍指向原问题，随后单独撤回贴纸不影响补充', async t => {
    const p = await start(t)
    const reaction = emoji()
    await p.send(reaction)
    await p.send(say('只要中文作品'))
    await p.recall(reaction)
    await p.tick()
    assert.equal(p.agent.steered.length, 1)
    assert.deepEqual(await p.finish(), ['另一件事'])
    assert.match(p.inputs[1].inputText, /只要中文作品/)
    assert.doesNotMatch(p.inputs[1].inputText, /动画表情|message-deleted/)
  })

  test('#828 历史话题后续文字一起排队，多个消息只删除撤回那一个及其图片', async t => {
    const p = await start(t, { authority: 4 })
    const ev = emoji()
    const second = say('撤掉中间这句')
    await p.send(history())
    await p.send(ev)
    await p.send(second)
    await p.send(say('只讲讲海边吧'))
    await p.recall(second)
    await p.recall(ev)
    await p.tick()
    assert.deepEqual(await p.finish(), ['推荐阅读《三体》', '另一件事'])
    assert.equal(p.agent.steered.length, 0)
    assert.match(p.inputs[1].inputText, /那年旅行[\s\S]*只讲讲海边吧/)
    assert.doesNotMatch(p.inputs[1].inputText, /动画表情|撤掉中间|message-deleted/)
    assert.equal(p.inputs[1].images, 0)
  })

  for (const [name, make] of [
    ['当前输入的引用', q => say('经典的', [reply(q.message_id)])],
    ['带字贴纸', () => say('适合孩子的', [sticker])],
    ['普通图片', () => say('', [image])],
    ['合并转发', () => say('', [sticker, { type: 'forward', data: { id: '123' } }])],
    ['文字补充', () => say('篇幅短一些')],
    ['含其他元素', () => say('', [sticker, { type: 'face', data: { id: '14' } }])],
  ]) {
    test('#828 ' + name + '保留同轮 steer', async t => {
      const p = await start(t)
      await p.send(make(p.question))
      await p.tick()
      assert.equal(p.agent.steered.length, 1)
      assert.deepEqual(await p.finish(), ['另一件事'])
    })
  }

  for (const action of ['撤回原问题', '更正', '取消', '引用原问题']) {
    test('#828 有历史话题排队时优先处理' + action + '，不能发送失效的原答复', async t => {
      const p = await start(t, { answer: '/' })
      await p.send(history())
      if (action === '撤回原问题') await p.recall(p.question)
      else if (action === '引用原问题') await p.send(say('要短篇', [reply(p.question.message_id)]))
      else await p.send(say(action + '，算了'))
      await p.tick()
      assert.deepEqual(await p.finish(), [])
      assert.equal(p.cancelled(), Number(action === '更正' || action === '取消'))
      assert.match(p.inputs[1].inputText, /message-deleted|更正|取消|要短篇/)
      assert.doesNotMatch(p.inputs[1].inputText, /那年旅行/)
      assert.match(p.inputs[2].inputText, /那年旅行/)
    })
  }
}
