import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'

export function registerScheduleTests({ makeHub, makePurpose, stateFile, dueNow, OWNER, MIN, setupTick }, fixture) {
  test('排程：tick 到点才出发，跑完后 nextFireAt 重新落盘到未来', async () => {
    const hub = makeHub()
    const { p } = makePurpose(hub)
    await p.tick()
    const s1 = JSON.parse(readFileSync(stateFile(), 'utf8'))
    assert.ok(s1.nextFireAt > Date.now(), '首次 tick 排出未来的 nextFireAt')
    assert.equal(hub.delivered.length, 0)

    dueNow()
    await p.tick()
    assert.equal(hub.delivered.length, 1)
    assert.equal(hub.delivered[0].chatId, `private:${OWNER}#qq/adapter-onebot`)

    assert.ok(
      !hub.delivered[0].opts.own,
      '目的引擎 QQ 投递不能带 own:true，否则 hub 不做「别处说过」桥接',
    )
    assert.equal(hub.delivered[0].opts.userText, '【系统提醒，不是主人说的话】（她主动找你）')
    const s2 = JSON.parse(readFileSync(stateFile(), 'utf8'))
    assert.equal(s2.lastOutcome, 'sent')
    assert.equal(s2.countToday, 1)
    assert.ok(
      s2.nextFireAt >= Date.now() + 5 * MIN - 1000,
      `跑完重排到未来（gap 5 分钟）：${new Date(s2.nextFireAt).toISOString()}`,
    )
  })

  test('deliver 没真发出去（sent 空）：按 silent 结算，不算说过（#211 review）', async () => {
    const hub = makeHub()
    hub.deliverSent = ''
    const { p } = makePurpose(hub)
    await setupTick(p, hub)
    assert.equal(hub.delivered.length, 1)
    const s = JSON.parse(readFileSync(stateFile(), 'utf8'))
    assert.equal(s.lastOutcome, 'silent', '没实际发出的文字不能算 sent')
  })

  test('今天已聊天是人格提示，空闲期结束后仍可主动发送', async t => {
    t.mock.method(Date, 'now', () => new Date(2026, 11, 15, 12).getTime())
    const hub = makeHub({ lastOwnerChatAt: Date.now() - 45 * MIN })
    const { p } = makePurpose(hub)
    await setupTick(p, hub)
    assert.match(hub.turns[0].prompt, /今天已经联系过/)
    assert.equal(hub.delivered.length, 1)
  })

  test('闸门：安静时段（醒着窗口外）不发，推到安静结束', async () => {
    const hub = makeHub()
    const { p, cfg } = makePurpose(hub)
    cfg.speakUp.awakeFrom = 9
    cfg.speakUp.awakeTo = 22

    const c = fixture.purposeConfig(cfg)
    assert.equal(c.quietStart, '22:00')
    assert.equal(c.quietEnd, '09:00')
    assert.ok(fixture.engine.inQuietHours(new Date('2026-01-01T23:00:00').getTime(), c), '23 点属于安静时段')
    assert.ok(
      !fixture.engine.inQuietHours(new Date('2026-01-01T12:00:00').getTime(), c),
      '中午不属于安静时段',
    )
  })

  test('闸门：醒着窗口跨天（9 点到次日 3 点）时，安静时段是 3 点–9 点', () => {
    const hub = makeHub()
    const { cfg } = makePurpose(hub)
    cfg.speakUp.awakeFrom = 9
    cfg.speakUp.awakeTo = 3
    const c = fixture.purposeConfig(cfg)
    assert.equal(c.quietStart, '03:00')
    assert.equal(c.quietEnd, '09:00')
    assert.ok(
      fixture.engine.inQuietHours(new Date('2026-01-01T04:00:00').getTime(), c),
      '凌晨 4 点属于安静时段',
    )
    assert.ok(
      !fixture.engine.inQuietHours(new Date('2026-01-01T23:00:00').getTime(), c),
      '晚上 23 点不在安静时段',
    )
    assert.ok(
      !fixture.engine.inQuietHours(new Date('2026-01-01T02:00:00').getTime(), c),
      '凌晨 2 点还在醒着窗口',
    )
  })

  test('闸门：总开关关掉后 tick 完全静默', async () => {
    const hub = makeHub()
    const { p, cfg } = makePurpose(hub)
    cfg.ext.purpose.enabled = false
    await p.tick()
    await p.fire()
    assert.equal(hub.delivered.length, 0)
    assert.equal(hub.turns.length, 0)
    assert.ok(!existsSync(stateFile()), '关掉后不写目的状态')
  })

  test('闸门：与旧「主动搭话」互不影响——speakUp 关着不影响 purpose 开着跑', async () => {
    const hub = makeHub()
    const { p } = makePurpose(hub)
    await setupTick(p, hub)
    assert.equal(hub.delivered.length, 1, 'speakUp 总开关关着，目的引擎照常工作')
  })

  test('重启不补发：上次在途（pending）改判 interrupted，归零重排而不是立刻发', async () => {
    const hub = makeHub()
    const { p } = makePurpose(hub)
    await setupTick(p, hub)
    const deliveredBefore = hub.delivered.length
    const s = JSON.parse(readFileSync(stateFile(), 'utf8'))
    s.lastOutcome = 'pending'
    s.nextFireAt = Date.now() + 10 * MIN
    writeFileSync(stateFile(), JSON.stringify(s))
    await p.tick()
    const s2 = JSON.parse(readFileSync(stateFile(), 'utf8'))
    assert.equal(s2.lastOutcome, 'interrupted')
    assert.equal(hub.delivered.length, deliveredBefore, '不补发')
  })

  test('state() 同步返回且含 count；count 跟今日次数走', async () => {
    const hub = makeHub()
    const { p } = makePurpose(hub)
    const st0 = p.state()
    assert.equal(typeof st0.count, 'number')
    await setupTick(p, hub)
    assert.equal(p.state().count, 1)
  })

  test('归属：群友聊一次只记 member 目标，重复 ≥3 次才升出 self 目标', () => {
    const memberMsg = (n) => ({
      id: `qq:group:1:${1000 + n}`,
      source: 'qq',
      kind: 'member',
      at: Date.now() + n,
      who: '群友',
      text:
        ['那个养鱼游戏，怎么玩啊', '那个养鱼游戏，联机开黑真快乐', '那个养鱼游戏，出攻略了吗'][n] ??
        '那个养鱼游戏，还在吗',
    })
    const now = Date.now()
    const first = fixture.engine.formGoalHypotheses({
      materials: [memberMsg(0)],
      goals: [],
      observations: [],
      now,
      lastMasterAt: now - 10 * 3600_000,
      roleName: '大肥鱼',
      persona: { hasText: false, traits: [], text: '', bias: {} },
    })
    const owners1 = first.goals.filter((g) => g.domain === 'play').map((g) => g.owner)
    assert.ok(owners1.includes('member'), '第一次：先记成群友的目标')
    assert.ok(!owners1.includes('self'), '第一次：不该有「我也想玩」的 self 目标')

    let goals = []
    let observations = []
    for (let i = 0; i < 3; i++) {
      const r = fixture.engine.formGoalHypotheses({
        materials: [memberMsg(i)],
        goals,
        observations,
        now,
        lastMasterAt: now - 10 * 3600_000,
        roleName: '大肥鱼',
        persona: { hasText: false, traits: [], text: '', bias: {} },
      })
      goals = r.goals
      observations = r.observations
    }
    const selfGoal = goals.find((g) => g.owner === 'self' && g.domain === 'play')
    assert.ok(selfGoal, '重复 3 次后：升出 self 的「我也有点想试」目标')
    const memberGoal = goals.find((g) => g.owner === 'member' && g.domain === 'play')
    assert.ok(memberGoal, 'member 目标仍在（她只能跟主人聊「群里在玩什么」）')
    const selfCandidate = fixture.engine.goalToCandidate(selfGoal)
    assert.equal(fixture.engine.PURPOSE_NEEDS.includes(selfCandidate.need), true)
  })

  test('归属置信度公式：一条只出现一次的素材 confidence 不高（试探语气），主人私聊话题则 0.78', () => {
    const now = Date.now()
    const mediaOnce = fixture.engine.formGoalHypotheses({
      materials: [
        {
          id: 'm1',
          source: 'memory',
          kind: 'memory',
          at: now,
          who: '记忆',
          text: '想起一个叫星穹列车的游戏',
        },
      ],
      goals: [],
      observations: [],
      now,
      lastMasterAt: now - 3600_000,
      roleName: '大肥鱼',
      persona: { hasText: false, traits: [], text: '', bias: {} },
    })
    const g = mediaOnce.goals.find((x) => x.source === 'memory')
    assert.ok(g && g.confidence < 0.7, `单条记忆目标置信度保守（实际 ${g?.confidence}）`)

    const ownerTurn = fixture.engine.formGoalHypotheses({
      materials: [
        {
          id: 'q1',
          source: 'qq',
          kind: 'owner',
          at: now,
          who: '主人',
          text: '我明天要去医院复查，有点紧张',
          meta: { key: `private:${OWNER}#qq/adapter-onebot` },
        },
      ],
      goals: [],
      observations: [],
      now,
      lastMasterAt: now - 3600_000,
      roleName: '大肥鱼',
      persona: { hasText: false, traits: [], text: '', bias: {} },
    })
    const care = ownerTurn.goals.find((x) => x.owner === 'owner' && x.domain === 'care')
    assert.ok(care, '主人私聊里说的事形成「想接上/想问后来」目标')
    assert.ok(care.confidence >= 0.7, `主人直接说的事置信度高（实际 ${care?.confidence}）`)
  })

  test('回执：主人正面回复 → confirmed 置信度涨；负面 → rejected 不再主动提', () => {
    const now = Date.now()
    const actedAt = now - 3600_000
    const mk = () => [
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
    const pos = fixture.engine.applyGoalFeedback(
      mk(),
      [{ kind: 'owner', at: now - 1000, text: '好啊，一起玩吧' }],
      now,
    )
    assert.equal(pos[0].status, 'confirmed')
    assert.ok(pos[0].confidence > 0.5)

    const neg = fixture.engine.applyGoalFeedback(
      mk(),
      [{ kind: 'owner', at: now - 1000, text: '不要，没空' }],
      now,
    )
    assert.equal(neg[0].status, 'rejected')
    assert.ok(neg[0].confidence < 0.4)
  })

  test('回执：中性回复只微调置信度，不改变状态', () => {
    const now = Date.now()
    const goals = [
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
        status: 'hypothesis',
        evidence: [],
        createdAt: now,
        lastSeenAt: now,
        expiresAt: now + 86400_000,
        attempts: 1,
        lastActionAt: now - 3600_000,
        lastFeedbackAt: 0,
        sightings: 1,
        source: 'self',
      },
    ]
    const out = fixture.engine.applyGoalFeedback(
      goals,
      [{ kind: 'owner', at: now - 1000, text: '嗯嗯' }],
      now,
    )
    assert.equal(out[0].status, 'hypothesis')
    assert.ok(Math.abs(out[0].confidence - 0.52) < 1e-9)
  })

  test('待续：备忘【状态】待续 → 进惦记账本；下次 selectPurpose 优先接上', async () => {
    const now = Date.now()
    const state = fixture.engine.createPurposeState(now)
    const config = fixture.engine.normalizePurposeConfig({})
    fixture.engine.applyPurposeOutcome(state, {
      now,
      config,
      outcome: 'sent',
      text: '主人，你上次说的那个面试怎么样啦',
      memo: {
        purpose: '关心面试结果',
        kind: 'care',
        need: 'care',
        emotionText: '',
        status: '待续',
        followUp: '等面试结果出来再问一次',
      },
      planned: {
        text: '关心面试',
        kind: 'care',
        need: 'care',
        action: 'ask',
        emotion: 'worried',
        fromPending: false,
      },
    })
    assert.equal(state.pending.length, 1)
    assert.match(state.pending[0].text, /面试结果/)

    const picked = fixture.engine.selectPurpose({
      seeds: [],
      goals: [],
      pending: state.pending,
      history: state.history,
      config,
      drives: state.drives,
      now,
      random: () => 0.01,
    })
    assert.ok(picked.purpose, '有 pending 时应能选出目的')
    assert.equal(picked.fromPending, true, '随机最小时优先接上惦记的事')
  })

  test('待续：备忘【状态】完成 → 相似 pending 被移除', () => {
    const now = Date.now()
    const state = fixture.engine.createPurposeState(now)
    fixture.engine.addPendingPurpose(state, {
      text: '关心面试结果',
      kind: 'care',
      need: 'care',
      now,
      config: fixture.engine.normalizePurposeConfig({}),
    })
    fixture.engine.applyPurposeOutcome(state, {
      now,
      config: fixture.engine.normalizePurposeConfig({}),
      outcome: 'sent',
      text: '面试结果出来啦？',
      memo: {
        purpose: '关心面试结果',
        kind: 'care',
        need: 'care',
        emotionText: '',
        status: '完成',
        followUp: '',
      },
      planned: {
        text: '关心面试结果',
        kind: 'care',
        need: 'care',
        action: 'ask',
        emotion: 'worried',
        fromPending: false,
      },
    })
    assert.equal(state.pending.length, 0)
  })

  test('silent：模型回 [沉默] 时不投递、结局记 silent，但不白占今日次数的重试', async () => {
    const hub = makeHub({ reply: '  [沉默]  ' })
    const { p } = makePurpose(hub)
    await setupTick(p, hub)
    assert.equal(hub.delivered.length, 0, '没硬发')
    const s = JSON.parse(readFileSync(stateFile(), 'utf8'))
    assert.equal(s.lastOutcome, 'silent')
    assert.equal(s.countToday, 1, '生成回合已花钱，占今日次数')
    assert.equal(s.attempts, 0, 'silent 不进失败重试')
    assert.ok(s.nextFireAt >= Date.now() + 5 * MIN - 1000, '照常排下一枪')
  })

  test('silent：模型只输出内部备忘（跳过）也被清洗成 silent', async () => {
    const raw = '【目的】无\n【需求】陪\n【类型】分享\n【状态】跳过\n【待续】无'
    assert.equal(fixture.cleanReply(raw), '')
    const memo = fixture.engine.parsePurposeMemo(raw)
    assert.equal(memo.status, '跳过')
  })

  test('清洗：去掉备忘段、引号和当前人格名前缀', () => {
    assert.equal(
      fixture.cleanReply('「主人，晚上一起打游戏吗」\n【目的】邀请主人玩游戏\n【状态】完成'),
      '主人，晚上一起打游戏吗',
    )
    assert.equal(fixture.cleanReply('小鲸鱼：想你了'), '想你了')
  })
}
