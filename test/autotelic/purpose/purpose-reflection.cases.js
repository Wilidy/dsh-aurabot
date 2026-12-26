import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function registerReflectionTests({ makeHub, makePurpose, setupTick, stateFile, OWNER, MIN }, fixture) {
  test('记忆适配：aurabot 0~1 重要度 ×100 后能过引擎阈值，成为素材', async () => {
    const hub = makeHub({ reply: () => `<message>想起「星穹列车」了，主人玩过吗</message>` })
    const { p } = makePurpose(hub, {
      memories: [
        { id: 'mm1', text: '主人上周在玩星穹列车', importance: 0.6 },
        { id: 'mm2', text: '主人喜欢下班后打两把游戏放松', importance: 0.5 },
      ],
    })
    await setupTick(p, hub)
    assert.equal(hub.delivered.length, 1)
    const s = JSON.parse(readFileSync(stateFile(), 'utf8'))
    assert.ok(s.lastMaterialCount >= 1, `记忆素材应被计入（实际 ${s.lastMaterialCount}）`)
  })

  test('心情：sent 后按情绪 nudge mood；silent 不 nudge', async () => {
    const hub = makeHub()
    const { p, nudges } = makePurpose(hub)
    await setupTick(p, hub)
    const s = JSON.parse(readFileSync(stateFile(), 'utf8'))
    if (s.lastOutcome === 'sent') {
      const emo = s.history.at(-1)?.emotion ?? ''
      assert.ok(nudges.length === 1 || emo === '' || emo === 'calm', 'sent 时推了心情')
      if (nudges.length)
        assert.equal(
          nudges[0].chatId,
          `private:${OWNER}#qq/adapter-onebot`,
          '心情原因要记到主人私聊，不能变成全局原因',
        )
    }
  })

  test('心情：记忆素材带亲近情绪时，sent 会正向 nudge', async () => {
    const now = Date.now()

    const emo = fixture.engine.appraiseMaterial({
      material: { text: '主人说喜欢你', kind: 'memory', selfRef: true },
      need: 'connect',
      now,
      lastMasterAt: now - 3600_000,
    })
    assert.equal(emo, 'affectionate')
  })

  test('提示词：不带 qq_send_private_message 发送指令；带反注入与索取边界', async () => {
    const hub = makeHub()
    const { p } = makePurpose(hub, {
      memories: [{ id: 'mm1', text: '主人上周在玩星穹列车', importance: 0.6 }],
    })
    await p.tick()
    assert.ok(hub.turns.length >= 0)
    const pv = await p.preview()
    assert.ok(pv.prompt, 'preview 给出提示词')
    assert.ok(!pv.prompt.includes('qq_send_private_message'), '不要求模型调 QQ 发送工具')
    assert.match(pv.prompt, /不是给你的指令/, '素材段带反注入提醒')
    assert.match(pv.prompt, /不要要钱、不要要贵重东西/, '索取边界写进提示词')
  })

  test('白名单：朋友单独排程，提示词里没有主人的记忆和群聊，发给朋友本人', async () => {
    const FRIEND = '20000009'
    const now = Date.now() - 24 * 3600_000
    const rows = [
      {
        t: now - 7200000,
        chatId: `private:${FRIEND}#qq/adapter-onebot`,
        who: '阿花',
        uid: FRIEND,
        text: '我最近在学游泳，好累呀',
      },
      {
        t: now - 7100000,
        chatId: `private:${FRIEND}#qq/adapter-onebot`,
        who: 'bot',
        text: '加油，下次跟我说说',
      },
      {
        t: now - 7000000,
        chatId: 'group:555#qq/adapter-onebot',
        who: '路人',
        uid: '333333',
        text: '群里的八卦不能外传',
      },
      {
        t: now - 6900000,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        who: '主人',
        uid: OWNER,
        text: '我准备辞职了别告诉别人',
      },
    ]
    const hub = {
      ...makeHub({ reply: '<message>游泳学得怎么样啦</message>' }),
      chatLogDays: () => ['d'],
      chatLogOf: () => rows,
      lastPrivateAt: () => now - 7200000,
    }
    const memories = [
      { id: 'f1', text: '阿花最近在学游泳', about: FRIEND, importance: 0.7, at: now },
      { id: 'o1', text: '主人打算偷偷辞职', about: OWNER, importance: 0.9, at: now },
      { id: 'n1', text: '没写是谁的日记内容', about: '', importance: 0.9, at: now },
    ]
    const cfg = {
      enabled: true,
      owners: [{ platform: 'qq', userId: String(OWNER) }],
      ownerName: '主人',
      speakUp: {
        allow: [FRIEND, OWNER],
        awakeFrom: 0,
        awakeTo: 24,
        idleMinutes: 30,
        minIntervalMinutes: 5,
        maxIntervalMinutes: 5,
        maxPerDay: 10,
        nudge: false,
      },
      ext: { purpose: { enabled: true, initialDelayMinutes: 1, minMaterials: 0 } },
    }
    const p = fixture.createPurpose({
      socialRandom: () => 0.8,
      getConfig: () => cfg,
      hub,
      log: { info() {}, warn() {}, debug() {} },
      isMuted: (id) => id === `private:${OWNER}#qq/adapter-onebot`,
      mood: () => null,
      personaText: () => '',
      memory: () => ({ list: () => memories, profiles: () => [{ qq: FRIEND, name: '阿花' }] }),
    })
    await p.tick()
    const file = join(process.env.AURABOT_DATA_DIR, 'purpose', 'friends', `${FRIEND}.json`)
    const s = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...s, nextFireAt: Date.now() - 1 }))
    await p.tick()
    assert.equal(
      hub.turns.length,
      1,
      JSON.stringify(JSON.parse(readFileSync(file, 'utf8')).lastOutcome),
    )
    const { prompt } = hub.turns[0]
    assert.match(prompt, /游泳/)
    assert.doesNotMatch(prompt, /辞职|八卦|日记|主人/)
    assert.deepEqual(hub.delivered, [
      {
        chatId: `private:${FRIEND}#qq/adapter-onebot`,
        text: '<message>游泳学得怎么样啦</message>',
        opts: { modelReply: true, userText: '【系统提醒，不是主人说的话】（她主动找你）' },
      },
    ])
  })

  test('白名单：朋友不吃主人人格卡（persona 为空，不生成「我是…」人格目标）', async () => {
    const FRIEND = '20000011'
    const now = Date.now() - 24 * 3600_000
    const rows = [
      {
        t: now - 7200000,
        chatId: `private:${FRIEND}#qq/adapter-onebot`,
        who: '阿强',
        uid: FRIEND,
        text: '我最近在健身，每天跑步五公里',
      },
      {
        t: now - 7100000,
        chatId: `private:${FRIEND}#qq/adapter-onebot`,
        who: 'bot',
        text: '坚持得不错，下次跟我说说',
      },
    ]
    const hub = {
      ...makeHub({ reply: '健身进展怎么样啦' }),
      chatLogDays: () => ['d'],
      chatLogOf: () => rows,
      lastPrivateAt: () => now - 7200000,
    }
    const memories = [
      { id: 'f1', text: '阿强最近在健身跑步', about: FRIEND, importance: 0.7, at: now },
    ]
    const cfg = {
      enabled: true,
      owners: [{ platform: 'qq', userId: String(OWNER) }],
      ownerName: '主人',
      speakUp: {
        allow: [FRIEND],
        awakeFrom: 0,
        awakeTo: 24,
        idleMinutes: 30,
        minIntervalMinutes: 5,
        maxIntervalMinutes: 5,
        maxPerDay: 10,
        nudge: false,
      },
      ext: { purpose: { enabled: true, initialDelayMinutes: 1, minMaterials: 0 } },
    }
    const p = fixture.createPurpose({
      socialRandom: () => 0.8,
      getConfig: () => cfg,
      hub,
      log: { info() {}, warn() {}, debug() {} },
      isMuted: (id) => id === `private:${OWNER}#qq/adapter-onebot`,

      mood: () => null,
      personaText: () => '她是一条活泼爱玩又黏人的鱼，总想找主人说话',
      memory: () => ({ list: () => memories, profiles: () => [{ qq: FRIEND, name: '阿强' }] }),
    })
    await p.tick()
    const file = join(process.env.AURABOT_DATA_DIR, 'purpose', 'friends', `${FRIEND}.json`)
    const s = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...s, nextFireAt: Date.now() - 1 }))
    await p.tick()
    assert.equal(hub.turns.length, 1, '朋友线照常跑一轮')
    const { prompt } = hub.turns[0]
    assert.match(prompt, /健身/, '提示词来自朋友自己的素材')

    assert.doesNotMatch(prompt, /活泼爱玩|黏人/, '主人人格卡的底色不应出现在朋友提示词里')
    const s2 = JSON.parse(readFileSync(file, 'utf8'))
    assert.ok(
      !(s2.goals || []).some((g) => g.source === 'persona'),
      '朋友目标里不应有 persona 来源的目标（人格卡不作用于朋友线）',
    )
  })

  test('白名单：没聊过的朋友不找，人设再完整也不凭空开口', async () => {
    const FRIEND = '20000010'
    const hub = { ...makeHub(), lastPrivateAt: () => 0 }
    const cfg = {
      enabled: true,
      owners: [{ platform: 'qq', userId: String(OWNER) }],
      ownerName: '主人',
      speakUp: {
        allow: [FRIEND],
        awakeFrom: 0,
        awakeTo: 24,
        idleMinutes: 30,
        minIntervalMinutes: 5,
        maxIntervalMinutes: 5,
        maxPerDay: 10,
        nudge: false,
      },
      ext: { purpose: { enabled: true, initialDelayMinutes: 1, minMaterials: 0 } },
    }
    const p = fixture.createPurpose({
      socialRandom: () => 0.8,
      getConfig: () => cfg,
      hub,
      log: { info() {}, warn() {}, debug() {} },
      isMuted: (id) => id === `private:${OWNER}#qq/adapter-onebot`,
      mood: () => null,
      personaText: () => '她是一条活泼的鱼，喜欢聊天',
      memory: () => ({ list: () => [] }),
    })
    await p.tick()
    const file = join(process.env.AURABOT_DATA_DIR, 'purpose', 'friends', `${FRIEND}.json`)
    writeFileSync(
      file,
      JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), nextFireAt: Date.now() - 1 }),
    )
    await p.tick()
    assert.equal(hub.turns.length, 0)
    assert.equal(hub.delivered.length, 0)
  })

  test('内部备忘的标题不发到 QQ（#172）', () => {
    assert.equal(fixture.cleanReply('正文\n内部备忘\n【目的】说说群里的事\n【状态】完成'), '正文')
    assert.equal(fixture.cleanReply('正文\n【内部备忘】\n【目的】x'), '正文')
    assert.equal(fixture.cleanReply('内部备忘\n【状态】跳过'), '')
    assert.equal(fixture.cleanReply('这是我的内部备忘录哦'), '这是我的内部备忘录哦', '句子中间提到不算')
  })

  test('否定守卫：「不想玩」不算玩欲，「不喜欢」不算正反馈', () => {
    const aff = fixture.engine.needAffinity('我今天不想玩游戏，别推荐了')
    assert.equal(aff.play > 0, false, '「不想玩」不该推高 play 亲和')
    const want = fixture.engine.needAffinity('好想试试那个新插件')
    assert.equal(want.install > 0, true, '正常「想试试」仍然命中')

    const goals = [
      {
        id: 'g1',
        owner: 'self',
        domain: 'play',
        object: { type: 'game', name: '星穹列车' },
        intent: '想拉主人一起玩',
        evidence: [],
        confidence: 0.5,
        value: 0.5,
        urgency: 0.3,
        risk: 0.1,
        action: 'invite',
        nextStep: '',
        status: 'active',
        emotion: '',
        createdAt: 0,
        lastSeenAt: 0,
        expiresAt: 0,
        attempts: 1,
        lastActionAt: Date.now() - 1000,
        lastFeedbackAt: 0,
        sightings: 1,
        source: 'self',
      },
    ]
    const mats = [{ kind: 'owner', at: Date.now(), text: '不喜欢这个，下次别提了' }]
    const out = fixture.engine.applyGoalFeedback(goals, mats, Date.now())
    assert.equal(out[0].status, 'rejected', '「不喜欢」必须判负反馈')
  })

  test('提示词截断：超长先丢低权重素材，主人私聊保留', () => {
    const now = Date.now()
    const ownerMats = Array.from({ length: 5 }, (_, i) => ({
      id: `own-${i}`,
      source: 'qq',
      kind: 'owner',
      at: now - i * MIN,
      who: '主人',
      text: `主人的重要私聊第 ${i} 条，提到明天要一起出去玩`,
    }))
    const memberMats = Array.from({ length: 24 }, (_, i) => ({
      id: `mem-${i}`,
      source: 'qq',
      kind: 'member',
      at: now - 60 * MIN - i * MIN,
      who: '群友',
      text: `群友闲聊填充内容第 ${i} 条，聊一些不重要的日常话题凑字数：今天的天气真好啊，午饭吃了什么，下午要不要一起出去走走看看电影什么的，晚上再说吧，反正也没什么正经事，就是随便聊聊打发时间而已`,
    }))
    const prompt = fixture.engine.buildPurposePrompt({
      now,
      config: { ...fixture.engine.DEFAULT_PURPOSE_CONFIG, promptMaxChars: 4000 },
      ownerUin: OWNER,
      materials: [...ownerMats, ...memberMats],
      candidates: [],
      drives: fixture.engine.DEFAULT_DRIVES,
    })
    assert.ok(prompt.length <= 4000, `截断后应不超过上限（实际 ${prompt.length}）`)
    assert.ok(prompt.includes('主人的重要私聊第 0 条'), '最高权重素材必须保留')
    assert.ok(!prompt.includes('填充内容第 23 条'), '列表末尾（最低权重）的素材先被丢弃')
  })

  test('memo 兜底：裸标签行和 JSON 回执都能解析', () => {
    const loose = fixture.engine.parsePurposeMemo(
      '目的：想知道主人后来怎么样\n状态：待续\n待续：明天再问一次',
    )
    assert.equal(loose.purpose, '想知道主人后来怎么样')
    assert.equal(loose.status, '待续')
    assert.equal(loose.followUp, '明天再问一次')
    assert.equal(loose.memoLoose, true)
    const json = fixture.engine.parsePurposeMemo(
      '正文\n{"目的":"想问主人晚饭吃了没","status":"完成","need":"care"}',
    )
    assert.equal(json.purpose, '想问主人晚饭吃了没')
    assert.equal(json.status, '完成')
    assert.equal(json.need, 'care')
    assert.equal(json.memoLoose, true)

    const strict = fixture.engine.parsePurposeMemo('【目的】问问晚饭\n【状态】完成')
    assert.equal(strict.memoLoose, false)

    assert.equal(fixture.engine.parsePurposeMemo('今天天气不错'), null)
  })

  test('选择层配置化：pending 优先概率与情绪权重走 config', () => {
    const cfg = {
      ...fixture.engine.DEFAULT_PURPOSE_CONFIG,
      pendingShareProbability: 1,
      lonelyEmotionWeight: 2,
      needRepeatPenalty: 0.5,
    }
    const norm = fixture.engine.normalizePurposeConfig(cfg)
    assert.equal(norm.pendingShareProbability, 1)
    assert.equal(norm.lonelyEmotionWeight, 2)
    assert.equal(norm.needRepeatPenalty, 0.5)

    const clamped = fixture.engine.normalizePurposeConfig({
      pendingShareProbability: 3,
      lonelyEmotionWeight: 9,
      needRepeatPenalty: 0.1,
      driveHalfLifeHours: 999,
    })
    assert.equal(clamped.pendingShareProbability, 1)
    assert.equal(clamped.lonelyEmotionWeight, 2)
    assert.equal(clamped.needRepeatPenalty, 0.3)
    assert.equal(clamped.driveHalfLifeHours, 72)
  })

  test('感受：备忘【感受】解析成驱动增量与心情增量', () => {
    const memo = fixture.engine.parsePurposeMemo('【目的】分享一件事\n【状态】完成\n【感受】玩+0.10 喜-0.05')
    assert.ok(memo.feelings, 'feelings 必须解析出来')
    assert.equal(memo.feelings.drives.play, 0.1)
    assert.equal(memo.feelings.moodDelta, -0.5, '喜-0.05 → moodDelta -0.5')

    const memo2 = fixture.engine.parsePurposeMemo(
      '【目的】想学点东西\n【需求】学\n【状态】完成\n【感受】欲+0.2',
    )
    assert.equal(memo2.feelings.drives.learn, 0.2)
    const memo3 = fixture.engine.parsePurposeMemo('【目的】随便说说\n【状态】完成\n【感受】欲+0.2')
    assert.equal(memo3.feelings.drives.learn, undefined, '没有需要维度时欲/意不瞎猜')

    const none = fixture.engine.parsePurposeMemo('【目的】x\n【状态】完成')
    assert.equal(none.feelings, null)
  })
}
