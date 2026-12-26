import { test } from 'node:test'
import assert from 'node:assert/strict'

export function registerClockTests({ setup, timeInTurn, deferred, poke, until, CHAT, sessionOf, event, settle }) {
  test('主动搭话与目的引擎后台轮次都带当前时间（P5：speakup 侧已删，purpose 侧保留）', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 10, 4, 9, 8).getTime() })
    const s = setup(t, {
      patch: {
        ext: { purpose: { enabled: true, initialDelayMinutes: 1, minMaterials: 0 } },
      },
    })
    await s.hub.runSystemTurn('purpose', '主动搭话', '想主动说一句', { noTools: true })
    timeInTurn(s.fake.turns[0])
  })

  test('戳一戳轮次结束于插话准备期间，后续私聊改为 followup，不留在空闲 steer 队列', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const reply = deferred(),
      preparing = deferred(),
      prepared = deferred()
    t.after(() => {
      reply.resolve()
      preparing.resolve()
    })
    let inPoke = false
    const s = setup(t, {
      brain: async ({ text }) => {
        if (text.includes('戳了戳你')) {
          inPoke = true
          await reply.promise
          return '<message>干嘛戳我</message>'
        }
        return '<message>现在也能聊</message>'
      },
      hooks: {
        prompt: async (content, info) => {
          if (info.steer) {
            prepared.resolve()
            await preparing.promise
          }
          return content
        },
      },
    })
    await s.hub.onPoke(poke('private'))
    t.mock.timers.tick(15001)
    await until(() => inPoke)
    const agent = s.fake.agents.get(s.hub.sessions()[CHAT].sessionId)

    let steers = 0
    agent.steer = async () => {
      steers++
    }
    const followup = sessionOf(s.hub.bot(), event('private', '接着聊一句'))
    await s.hub.onMessage(Object.assign(followup, { replyTo: '123' }))
    t.mock.timers.tick(15001)
    await prepared.promise
    reply.resolve()
    await until(() => s.sent().length === 1)
    await settle()
    preparing.resolve()
    await until(() => s.fake.turns.length === 2 && s.sent().length === 2)
    assert.equal(steers, 0)
    assert.match(s.fake.turns[1].userText, /接着聊一句/)
    assert.equal(s.hub.sessions()[CHAT].sessionId, agent.session.id)
    await settle()
    await s.hub.onMessage(event('private', '再说一句'))
    t.mock.timers.tick(15001)
    await until(() => s.fake.turns.length === 3 && s.sent().length === 3)
  })

  test('私聊原轮次仍在运行时保留 steer，用户正文纯净且系统提醒带时间', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const reply = deferred()
    t.after(() => reply.resolve())
    let started = false
    const s = setup(t, {
      brain: async () => {
        started = true
        await reply.promise
        return '<message>嗯嗯</message>'
      },
    })
    await s.hub.onPoke(poke('private'))
    t.mock.timers.tick(15001)
    await until(() => started)
    const agent = [...s.fake.agents.values()][0]
    const followup = sessionOf(s.hub.bot(), event('private', '继续聊'))
    await s.hub.onMessage(Object.assign(followup, { replyTo: '123' }))
    t.mock.timers.tick(15001)
    await until(() => agent.steered.length === 1)
    assert.ok(agent.steered[0].content.some((c) => c.type === 'text' && c.text.includes('继续聊')))
    const said = agent.steered[0].content.filter((c) => c.type === 'text' && c.text.includes('继续聊'))
    assert.ok(said.every((c) => !c.text.includes('【当前本机时间】')), '插话原文不带时间')
    assert.match(agent.steered[0].content[0].text, /【当前本机时间】\d{4}-/, '插话自己的本轮附注带时间')
    reply.resolve()
    await settle()
    timeInTurn(s.fake.turns[0], null)
  })
}
