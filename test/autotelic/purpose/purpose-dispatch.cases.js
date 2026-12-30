import { tempV2Dir } from '../../helpers/v2-data.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function registerDispatchTests({ nudgeScene, makePurpose, NUDGE_FILE, stubRandom, MIN, stateFile, OWNER }, fixture) {
  test('追问：speakUp.enabled=false 时一步都不做（用户关掉主动搭话仍被追问的那个 bug）', async () => {
    const { hub, cfg } = nudgeScene()
    cfg.speakUp.enabled = false
    const { p } = makePurpose(hub, { speakUp: cfg.speakUp })

    await p.tick()
    assert.equal(hub.chatTurns.length, 0, '总开关关掉时不能在私聊里生成追问')
    assert.equal(hub.delivered.length, 0, '也不能退回系统会话另发一条')
    assert.equal(existsSync(NUDGE_FILE()), false, '连追问标记文件都不该写')
  })

  test('追问：陈述句带「嘛」不触发，句尾「嘛？」才触发（正则要锚句尾）', async () => {
    const restore = stubRandom([0, 0.1])
    try {
      const a = nudgeScene({
        lastBot: { at: Date.now() - 20 * MIN, text: '这算什么嘛 反正我也不着急 你先忙' },
      })
      await a.p.tick()
      assert.equal(a.hub.chatTurns.length, 0, '陈述句里的「嘛」不算提问，不该追问')

      const b = nudgeScene({ lastBot: { at: Date.now() - 20 * MIN, text: '你真的不想去嘛？' } })
      await b.p.tick()
      assert.equal(b.hub.chatTurns.length, 1, '句尾「嘛？」是提问，要追问')
    } finally {
      restore()
    }
  })

  test('追问：句尾「吗」「呢」「没」都算提问，句中的不算', async () => {
    const restore = stubRandom([0, 0.1])
    try {
      for (const [text, want] of [
        ['你吃了吗', 1],
        ['在干嘛呢', 1],
        ['你睡了没', 1],
        ['你说呢 我先去忙', 0],
        ['去哪了吗我说', 0],
      ]) {
        process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'aurabot-nudge-'))
        const s = nudgeScene({ lastBot: { at: Date.now() - 20 * MIN, text } })
        await s.p.tick()
        assert.equal(s.hub.chatTurns.length, want, `「${text}」应当 ${want ? '追问' : '不追问'}`)
      }
    } finally {
      restore()
    }
  })

  test('追问：符合条件必经模型，模型选择沉默后不重复决定', async () => {
    const restore = stubRandom([0.9, 0.9, 0.9])
    try {
      const { hub, p } = nudgeScene({ reply: '' })
      await p.tick()
      assert.equal(hub.chatTurns.length, 1)
      assert.match(hub.chatTurns[0].prompt, /值得打扰/)
      const flag = existsSync(NUDGE_FILE()) ? JSON.parse(readFileSync(NUDGE_FILE(), 'utf8')) : {}
      assert.equal(
        flag.nudgedFor,
        hub.lastBotToOwner.at,
        '本轮决定不追问应保存',
      )
      Math.random = () => 0
      await p.tick()
      assert.equal(hub.chatTurns.length, 1)
    } finally {
      restore()
    }
  })

  test('追问：真发了才写 nudgedFor，且同一条消息只追一次', async () => {
    const restore = stubRandom([0, 0.1, 0.1])
    try {
      const s = nudgeScene()
      await s.p.tick()
      assert.equal(s.hub.chatTurns.length, 1, '决定要发就生成一轮')
      const flag = JSON.parse(readFileSync(NUDGE_FILE(), 'utf8'))
      assert.equal(flag.nudgedFor, s.hub.lastBotToOwner.at, '真决定发了才落标记')

      await s.p.tick()
      assert.equal(s.hub.chatTurns.length, 1, '同一条消息只追一次')
    } finally {
      restore()
    }
  })

  test('追问：安静时段闸门（把安静时段设成覆盖当前时刻，断言不追问）', async () => {
    const restore = stubRandom([0, 0.1])
    try {
      const h = new Date().getHours()
      const s = nudgeScene({ speakUp: { awakeFrom: (h + 1) % 24, awakeTo: h } })
      const cfg = fixture.purposeConfig(s.cfg)
      assert.ok(fixture.engine.inQuietHours(Date.now(), cfg), '构造前提：当前时刻在安静时段内')
      await s.p.tick()
      assert.equal(
        s.hub.chatTurns.length,
        0,
        '安静时段内不能追问（以前走 normalize 前的老路径，这条闸门没吃到）',
      )
    } finally {
      restore()
    }
  })

  test('追问：达到每日上限时不发（追问也要吃 dailyMax）', async () => {
    const restore = stubRandom([0.1])
    try {
      const s = nudgeScene({ speakUp: { maxPerDay: 3 } })

      const d = new Date()
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      mkdirSync(join(process.env.AURABOT_DATA_DIR, 'purpose'), { recursive: true })
      writeFileSync(
        stateFile(),
        JSON.stringify({ day, countToday: 3, nextFireAt: Date.now() + 60 * MIN }),
      )
      await s.p.tick()
      assert.equal(s.hub.chatTurns.length, 0, '到每日上限后不能再追问')
    } finally {
      restore()
    }
  })

  test('追问：走目标私聊会话，不走 system:purpose-nudge（#446 / #298 第 5 点）', async () => {
    const restore = stubRandom([0, 0.1])
    try {
      const s = nudgeScene()
      await s.p.tick()
      assert.equal(s.hub.chatTurns.length, 1, '要在私聊里生成一轮')
      assert.equal(
        s.hub.chatTurns[0].chatId,
        `private:${OWNER}#qq/adapter-onebot`,
        '必须是目标私聊的真实会话',
      )
      assert.equal(s.hub.chatTurns[0].opts.noTools, true, '主动回合不能借机拿工具')

      assert.equal(
        s.hub.turns.filter((t) => t.name === 'purpose-nudge').length,
        0,
        '不许再用 system:purpose-nudge',
      )

      assert.equal(s.hub.delivered.length, 0, '私聊内生成时不要再 deliver，避免双发')
    } finally {
      restore()
    }
  })

  test('追问：busy 让位时不消耗追问机会，也不吃掉这一分钟 tick', async () => {
    const restore = stubRandom([0, 0.1, 0.1])
    try {
      const s = nudgeScene()
      s.hub.turnInChatResult = { ok: false, reason: 'busy' }
      await s.p.tick()
      assert.equal(s.hub.chatTurns.length, 1, '尝试过一次')
      const flag = existsSync(NUDGE_FILE()) ? JSON.parse(readFileSync(NUDGE_FILE(), 'utf8')) : {}
      assert.notEqual(flag.nudgedFor, s.hub.lastBotToOwner.at, '让位不算追过，标记必须回滚')

      s.hub.turnInChatResult = null
      await s.p.tick()
      assert.equal(s.hub.chatTurns.length, 2, '让位之后还能再追')
    } finally {
      restore()
    }
  })

  test('追问：prompt 带上主人最近 1-2 条真实消息 + 真实静默分钟数', async () => {
    const restore = stubRandom([0, 0.1])
    try {
      const rows = [
        {
          chatId: `private:${OWNER}#qq/adapter-onebot`,
          who: 'owner',
          text: '今天加班到九点',
          t: Date.now() - 60 * MIN,
        },
        {
          chatId: `private:${OWNER}#qq/adapter-onebot`,
          who: 'owner',
          text: '回头再聊',
          t: Date.now() - 55 * MIN,
        },
        {
          chatId: `private:${OWNER}#qq/adapter-onebot`,
          who: 'bot',
          text: '你今天几点下班呀？',
          t: Date.now() - 20 * MIN,
        },
      ]
      const s = nudgeScene({ chatRows: rows })
      await s.p.tick()
      const prompt = s.hub.chatTurns[0].prompt
      assert.match(prompt, /回头再聊/, '主人最近说的话要进提示词')
      assert.match(prompt, /今天加班到九点/, '要带 1-2 条，不是只带最后一条')
      assert.match(prompt, /20 分钟|20分钟/, '真实静默分钟数要进提示词')
      assert.match(prompt, /真实/, '要明确告诉她这个静默时长才是真的（防 time-context 串台）')
      assert.doesNotMatch(
        prompt,
        /你今天几点下班呀？\s*\n.*你今天几点下班呀？/,
        '她自己那句不要重复列',
      )
    } finally {
      restore()
    }
  })

  test('追问：追出来的新话不会变成下一条追问的由头（不连环催）', async () => {
    const restore = stubRandom([0, 0.1, 0.1, 0.1])
    try {
      const s = nudgeScene({ reply: '人呢？' })
      const realTurn = s.hub.runTurnInChat
      s.hub.runTurnInChat = async (chatId, prompt, opts) => {
        const r = await realTurn(chatId, prompt, opts)
        if (r && r.ok) s.hub.lastBotToOwner = { at: Date.now(), text: '人呢？' }
        return r
      }
      await s.p.tick()
      assert.equal(s.hub.chatTurns.length, 1, '第一轮追问发出去了')

      const flag = JSON.parse(readFileSync(NUDGE_FILE(), 'utf8'))
      assert.equal(
        flag.nudgedFor,
        s.hub.lastBotToOwner.at,
        'nudgedFor 要推进到她这次追问本身，否则「人呢？」几十分钟后会被当成新由头再追一次（连环催）',
      )

      s.hub.lastOwnerChatAt = 0
      s.hub.lastBotToOwner = { at: Date.now() - 20 * MIN, text: '那你今晚还来不来呢？' }
      await s.p.tick()
      assert.equal(s.hub.chatTurns.length, 1, '对方没回复，换个问句也不能继续追问')
    } finally {
      restore()
    }
  })
}
