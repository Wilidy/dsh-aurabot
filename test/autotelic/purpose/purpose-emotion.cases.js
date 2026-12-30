import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'

export function registerEmotionTests({ MIN, OWNER, makePurpose, stateFile, makeHub }, fixture) {
  test('感受结算：applyPurposeOutcome 把感受增量叠加进驱动（满足衰减之后）', () => {
    const state = fixture.engine.createPurposeState()
    state.drives.play = 0.3
    const memo = {
      purpose: '想玩',
      kind: 'share',
      need: 'play',
      status: '完成',
      feelings: { drives: { play: 0.2 }, moodDelta: 5 },
    }
    fixture.engine.applyPurposeOutcome(state, { now: Date.now(), outcome: 'sent', text: '陪你玩', memo })

    assert.ok(Math.abs(state.drives.play - 0.335) < 1e-9, `实际 ${state.drives.play}`)
  })

  test('回复时段直方图：记主人私聊时刻，排程向高频小时轻推', () => {
    const state = fixture.engine.createPurposeState()
    const now = new Date()
    now.setHours(21, 30, 0, 0)
    const mats = [
      { kind: 'owner', at: now.getTime() - MIN, text: '在的' },
      { kind: 'owner', at: now.getTime() - 2 * MIN, text: '好呀' },
      { kind: 'member', at: now.getTime(), text: '群里的话不记' },
    ]
    fixture.engine.recordOwnerReplyHours(state, mats, now.getTime())
    assert.equal(state.replyHours[21], 2, '21 点记 2 次')
    assert.equal(state.replyHours[now.getHours() === 21 ? 20 : 21] >= 0, true)

    fixture.engine.recordOwnerReplyHours(state, mats, now.getTime())
    assert.equal(state.replyHours[21], 2, '同一批素材不重复计数')

    for (let i = 0; i < 6; i += 1) state.replyHours[21] += 1
    const base = new Date(now.getTime())
    base.setHours(12, 0, 0, 0)
    const shift = fixture.engine.bestReplyHourShift(base.getTime(), state.replyHours, {
      maxShiftMs: 12 * 60 * MIN,
    })
    assert.ok(shift > 0, '中午发车应被推向 21 点')

    const sparse = new Array(24).fill(0)
    sparse[9] = 2
    assert.equal(fixture.engine.bestReplyHourShift(base.getTime(), sparse), 0)
  })

  test('need 反馈学习：正反馈多的维度抬驱动地板，少的加速回落', () => {
    const learned = {
      play: { positive: 8, negative: 1, neutral: 2 },
      consume: { positive: 1, negative: 6, neutral: 1 },
    }
    const { drives } = fixture.engine.deriveDrives({
      drives: fixture.engine.DEFAULT_DRIVES,
      now: Date.now(),
      needFeedback: learned,
    })
    assert.ok(
      drives.play >= fixture.engine.DEFAULT_DRIVES.play + 0.08 - 1e-9,
      `play 应抬地板（实际 ${drives.play}）`,
    )
    assert.ok(drives.consume < fixture.engine.DEFAULT_DRIVES.consume + 1e-9, 'consume 应向默认回落')

    const sparse = { learn: { positive: 2, negative: 0, neutral: 0 } }
    const { drives: d2 } = fixture.engine.deriveDrives({
      drives: fixture.engine.DEFAULT_DRIVES,
      now: Date.now(),
      needFeedback: sparse,
    })
    assert.ok(Math.abs(d2.learn - fixture.engine.DEFAULT_DRIVES.learn) < 1e-9, '样本 <5 不偏置')
  })

  test('needFeedback 接线：runOnce 把 formGoalHypotheses 的反馈结算真正并进长期账本', async () => {
    const now = Date.now()
    const actedAt = now - 3600_000
    const replyAt = now - 35 * MIN
    const hub = {
      lastOwnerChatAt: replyAt,
      lastBotToOwner: { at: 0, text: '' },
      chatLogDays: () => ['d1'],
      chatLogOf: (day) =>
        day === 'd1'
          ? [
              {
                chatId: `private:${OWNER}#qq/adapter-onebot`,
                who: '主人',
                uid: OWNER,
                text: '好啊，一起玩吧',
                t: replyAt,
              },
            ]
          : [],
      delivered: [],
      turns: [],
      async runSystemTurn(name, title, prompt) {
        this.turns.push({ name, title, prompt })
        return '主人，今天想到一件事想跟你说'
      },
      async deliver(chatId, text) {
        this.delivered.push({ chatId, text })
        return { missedAt: [] }
      },
    }
    const { p } = makePurpose(hub)
    await p.tick()
    const s = JSON.parse(readFileSync(stateFile(), 'utf8'))
    s.goals = [
      {
        id: 'g1',
        owner: 'self',
        domain: 'play',
        object: { type: 'game', name: '养鱼游戏' },
        intent: '想拉主人一起玩',
        confidence: 0.5,
        value: 0.5,
        urgency: 0.3,
        risk: 0.1,
        action: 'invite',
        status: 'active',
        evidence: [],
        createdAt: actedAt,
        lastSeenAt: actedAt,
        expiresAt: now + 86400_000,
        attempts: 1,
        lastActionAt: actedAt,
        lastFeedbackAt: 0,
        sightings: 1,
        source: 'self',
      },
    ]
    writeFileSync(stateFile(), JSON.stringify(s))
    await p.fire('手动检查反馈')
    const s2 = JSON.parse(readFileSync(stateFile(), 'utf8'))
    assert.ok(
      s2.needFeedback && s2.needFeedback.play && s2.needFeedback.play.positive >= 1,
      `主人的正面回复应记进需要反馈账本（实际 ${JSON.stringify(s2.needFeedback)}）`,
    )
  })

  test('感受解析：多字需要词不被拆开（关心/分享/自我/创作/体验）', () => {
    const f1 = fixture.engine.parseFeelings('关心+0.2 分享+0.1', { need: '' })
    assert.deepEqual(
      f1.drives,
      { care: 0.2, share: 0.1 },
      `完整词应整体结算（实际 ${JSON.stringify(f1?.drives)}）`,
    )
    const f2 = fixture.engine.parseFeelings('自我+0.15 创作-0.05', { need: '' })
    assert.deepEqual(f2.drives, { identity: 0.15, create: -0.05 })
    const f3 = fixture.engine.parseFeelings('体验+0.1', { need: '' })
    assert.deepEqual(f3.drives, { consume: 0.1 })

    const f4 = fixture.engine.parseFeelings('玩+0.1 关心+0.2 喜-0.05', { need: '' })
    assert.deepEqual(f4.drives, { play: 0.1, care: 0.2 })
    assert.equal(f4.moodDelta, -0.5)
  })

  test('首次排程：ensurePurposeSchedule 吃已有的回复时段直方图', () => {
    const state = fixture.engine.createPurposeState()

    state.replyHours[21] = 8
    const base = new Date()
    base.setHours(19, 0, 0, 0)
    fixture.engine.ensurePurposeSchedule(state, {
      now: base.getTime(),
      config: fixture.engine.normalizePurposeConfig({ initialDelayMinutes: 2 }),
    })
    const shifted = new Date(state.nextFireAt)
    assert.ok(
      shifted.getHours() === 21 && state.nextFireAt - base.getTime() >= 120 * MIN,
      `首次排程应被直方图轻推（实际 ${shifted.getHours()} 点 / ${new Date(state.nextFireAt).toISOString()}）`,
    )
  })

  test('风险表配置化：riskScale 统一乘在目标风险上，且被钳制', () => {
    const now = Date.now()
    const materials = [
      {
        id: 'plug-1',
        source: 'feed',
        kind: 'video',
        at: now,
        who: '网页',
        title: '一个超好用的插件',
        text: '这个插件真好用，推荐大家装',
      },
    ]
    const base = {
      materials,
      goals: [],
      observations: [],
      drives: fixture.engine.DEFAULT_DRIVES,
      now,
      lastMasterAt: now,
      config: fixture.engine.normalizePurposeConfig({}),
    }
    const calm = fixture.engine.formGoalHypotheses({
      ...base,
      config: fixture.engine.normalizePurposeConfig({ riskScale: 0.5 }),
    })
    const bold = fixture.engine.formGoalHypotheses({
      ...base,
      config: fixture.engine.normalizePurposeConfig({ riskScale: 2 }),
    })
    const installCalm = calm.goals.find((g) => g.domain === 'install')
    const installBold = bold.goals.find((g) => g.domain === 'install')
    assert.ok(installCalm && installBold, 'install 素材应产生目标')
    assert.ok(
      installBold.risk > installCalm.risk,
      `胆大的风险应更高（${installBold.risk} vs ${installCalm.risk}）`,
    )

    assert.equal(fixture.engine.normalizePurposeConfig({ riskScale: 9 }).riskScale, 2)
    assert.equal(fixture.engine.normalizePurposeConfig({ riskScale: 0.01 }).riskScale, 0.3)
  })

  test('人格覆写：胆量/话多/黏人地板从人格卡进引擎', () => {
    const shy = fixture.engine.analyzePersona('我是一只比较胆小的鱼，怕麻烦，别让我乱花钱')
    assert.equal(shy.overrides.riskScale, 1.25)
    const chatty = fixture.engine.analyzePersona('其实我是个话痨，特别爱分享')
    assert.equal(chatty.overrides.dailyMaxBonus, 1)
    const clingy = fixture.engine.analyzePersona('我很黏人，怕孤独')
    assert.equal(clingy.overrides.connectFloor, 0.1)

    const mixed = fixture.engine.analyzePersona('大胆又胆小的鱼')
    assert.equal(mixed.overrides.riskScale, 0.8, '「大胆」先出现先生效')

    const cfg = fixture.engine.normalizePurposeConfig({ dailyMax: 3 })
    const merged = fixture.engine.applyPersonaOverrides(cfg, chatty)
    assert.equal(merged.dailyMax, 4)
    const merged2 = fixture.engine.applyPersonaOverrides(
      fixture.engine.normalizePurposeConfig({ riskScale: 1.2, dailyMax: 0 }),
      shy,
    )
    assert.ok(Math.abs(merged2.riskScale - 1.5) < 1e-9, '1.2 × 1.25 = 1.5')
    assert.equal(merged2.dailyMax, 0, 'dailyMax=0（不限）不吃加成')

    assert.equal(fixture.engine.applyPersonaOverrides(cfg, {}), cfg)
  })

  test('黏人地板：connectFloor 抬 connect 驱动下限', () => {
    const now = Date.now()
    const { drives: plain } = fixture.engine.deriveDrives({
      drives: fixture.engine.DEFAULT_DRIVES,
      now,
      lastMasterAt: now,
    })
    const { drives: clingy } = fixture.engine.deriveDrives({
      drives: fixture.engine.DEFAULT_DRIVES,
      now,
      lastMasterAt: now,
      connectFloor: 0.1,
    })
    assert.ok(
      Math.abs(plain.connect - fixture.engine.DEFAULT_DRIVES.connect) < 1e-9,
      '刚见过主人时 connect 不涨',
    )
    assert.ok(
      clingy.connect >= fixture.engine.DEFAULT_DRIVES.connect + 0.1 - 1e-9,
      `黏人地板生效（实际 ${clingy.connect}）`,
    )
    assert.ok(clingy.connect <= 0.95)
  })

  test('情绪画像：候选带 valence/arousal，提示词强弱措辞跟 arousal 走', () => {
    assert.deepEqual(fixture.engine.emotionProfile('excited'), { valence: 0.8, arousal: 0.8 })
    assert.deepEqual(
      fixture.engine.emotionProfile('unknown-emotion'),
      { valence: 0, arousal: 0.4 },
      '未知情绪回中性',
    )

    const picked = fixture.engine.selectPurpose({
      seeds: [
        {
          id: 's1',
          kind: 'share',
          need: 'share',
          action: 'share',
          emotion: 'excited',
          text: '想分享一件好事',
          weight: 1,
        },
      ],
      goals: [],
      pending: [],
      history: [],
      now: Date.now(),
      random: () => 0,
    })
    const cand = picked.candidates.find((c) => c.emotion === 'happy')
    assert.ok(cand, ' excited 候选应归一化为 happy 并保留')
    assert.equal(cand.emotionProfile.arousal, 0.8)

    const promptLoud = fixture.engine.buildPurposePrompt({
      now: Date.now(),
      selected: { emotion: 'excited', need: 'share', action: 'share' },
      drives: fixture.engine.DEFAULT_DRIVES,
    })
    const promptSoft = fixture.engine.buildPurposePrompt({
      now: Date.now(),
      selected: { emotion: 'down', need: 'share', action: 'share' },
      drives: fixture.engine.DEFAULT_DRIVES,
    })
    assert.ok(promptLoud.includes('强烈地有点开心'), '高 arousal 用「强烈地」')
    assert.ok(promptSoft.includes('隐约有点低落'), '低 arousal 用「隐约」')
    const withoutMood = fixture.engine.buildPurposePrompt({
      selected: { emotion: 'down', emotionLabel: '低落', need: 'share', action: 'share' },
      emotions: null,
    })
    assert.doesNotMatch(withoutMood, /低落|【情绪】/)
  })

  test('素材打分：配了模型就批量打分，模型覆盖与 JSON 围栏解析都走通', async () => {
    const hub = makeHub({
      reply: (prompt, options) => {
        if (options?.model) {
          assert.equal(options.model.provider, 'deepseek', '打分回合带上面板选的模型')
          assert.equal(options.noTools, true)
          return '```json\n[{"i":1,"need":"play","emotion":"excited"},{"i":2,"need":"learn","emotion":"curious"}]\n```'
        }
        return '好呀，我也想玩！\n【目的】想一起玩\n【需求】玩\n【状态】完成'
      },
    })
    const { p, cfg } = makePurpose(hub, {
      memories: [
        { id: 'mm1', text: '主人在玩星穹列车', importance: 0.8 },
        { id: 'mm2', text: '主人喜欢研究各种原理', importance: 0.8 },
      ],
      ext: {
        purpose: {
          enabled: true,
          initialDelayMinutes: 1,
          minMaterials: 0,
          scoringModel: { provider: 'deepseek', model: 'deepseek-chat' },
        },
      },
    })
    const [pv, parallel] = await Promise.all([p.preview(), p.preview()])
    const scored = hub.turns.find((t) => t.name === 'purpose-score')
    assert.ok(scored, 'preview 也应触发一次打分回合')
    assert.ok(scored.prompt.includes('只输出一个 JSON 数组'), '打分提示词要求 JSON 数组')
    const items = pv.materials
    assert.ok(items.length >= 2, '素材已就位')
    const hit = items.filter((m) => m.scoredEmotion).length
    assert.ok(hit >= 2, `模型判的情绪回写进素材（命中 ${hit}）`)
    assert.equal(parallel.materials.filter((m) => m.scoredEmotion).length, hit)
    await p.preview()
    const calls = () => hub.turns.filter((t) => t.name === 'purpose-score').length
    assert.equal(calls(), 1, '同一段经历并发预览时只推理一次')
    cfg.memories[0].text = '今天改玩拼图了'
    await p.preview()
    assert.equal(calls(), 2, '修改记忆后重新判断话题')
    cfg.ext.purpose.scoringModel.model = 'deepseek-reasoner'
    await p.preview()
    assert.equal(calls(), 3, '切换打分模型不复用旧结果')

    const hub2 = makeHub({
      reply: () => {
        throw new Error('模拟超时')
      },
    })
    const { p: p2 } = makePurpose(hub2, {
      ext: {
        purpose: {
          enabled: true,
          initialDelayMinutes: 1,
          minMaterials: 0,
          scoringModel: { provider: 'x', model: 'y' },
        },
      },
    })
    const pv2 = await p2.preview()
    assert.ok(pv2.prompt, '打分挂了也能照常出提示词（回退关键词法）')
  })

  test('星期分桶：记录星期分布，排程向高回流日挪（≤7 天，样本不足不动）', () => {
    const state = fixture.engine.createPurposeState()
    const monday = (() => {
      const d = new Date()
      d.setHours(10, 0, 0, 0)
      while (d.getDay() !== 1) d.setDate(d.getDate() + 1)
      return d.getTime()
    })()
    const mats = Array.from({ length: 10 }, (_, i) => ({
      id: `w${i}`,
      kind: 'owner',
      at: monday + i * MIN,
    }))

    const thursday = monday + 3 * 24 * 60 * MIN
    mats.push({ id: 'w-extra', kind: 'owner', at: thursday + 30 * MIN })
    fixture.engine.recordOwnerReplyHours(state, mats, thursday + 60 * MIN)
    assert.equal(state.replyWeekday[1], 10, '周一记 10 次')

    const wednesday = monday + 2 * 24 * 60 * MIN
    const shift = fixture.engine.bestReplyWeekdayShift(wednesday, state.replyWeekday)
    assert.equal(shift, 5 * 24 * 60 * MIN, '周三 → 下周一（5 天后）')

    assert.equal(fixture.engine.bestReplyWeekdayShift(monday, state.replyWeekday), 0)

    assert.equal(fixture.engine.bestReplyWeekdayShift(wednesday, [0, 2, 0, 0, 0, 0, 0]), 0)
  })

  test('星期分桶：样本全挤在一个星期几不偏置（不把下次主动推走一整周）', () => {
    const friday = (() => {
      const d = new Date()
      d.setHours(9, 16, 0, 0)
      while (d.getDay() !== 5) d.setDate(d.getDate() + 1)
      return d.getTime()
    })()
    const allThursday = [0, 0, 0, 0, 31, 0, 0]
    assert.equal(fixture.engine.bestReplyWeekdayShift(friday, allThursday), 0, '单桶直方图不偏置')

    const spread = [0, 0, 0, 4, 31, 0, 0]
    const shift = fixture.engine.bestReplyWeekdayShift(friday, spread)
    assert.equal(shift, 6 * 24 * 60 * MIN, '多桶时周五 → 下周四（6 天后）')
  })
}
