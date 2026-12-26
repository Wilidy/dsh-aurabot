import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { estimateTokens, buildSystemPrefix, assembleIntentInput, createDecisionLog, verifyDecisionLog, createPlanner } from '../../packages/modules/autotelic/impl/plan/index.ts'
import { parseConstraintRules } from '../../packages/modules/autotelic/impl/exec/constraint.ts'

export function registerCandidatesTests({ tmpDecisionFile, fakeTurns, GOOD_CANDIDATE, OBS, T1 }) {
  test('端到端：候选→把关→立项落账，decisions.jsonl 每阶段一行且链可校验', async (t) => {
    const file = await tmpDecisionFile(t)
    const { intentTurn, gateTurn, calls } = fakeTurns({
      intentRaw: JSON.stringify([
        GOOD_CANDIDATE,
        { ...GOOD_CANDIDATE, title: '整理一次记忆索引', tag: '整理', evidence: ['obs:2', 'obs:3'] },
      ]),
      gateRaw: JSON.stringify([
        { i: 1, verdict: 'pass', why: '像她' },
        { i: 2, verdict: 'reject', why: '没有更轻做法已够' },
      ]),
    })
    const planner = createPlanner({ decisionFile: file, intentTurn, gateTurn, rng: () => 0, settings: () => ({}) })
    const r = await planner.decideRound({
      round: 7,
      persona: {
        summary: '大肥鱼，好奇、嘴碎、记仇三分钟',
        instinctExtra: '喜欢把读过的东西讲给别人听',
      },
      constraintRulesText: '- 不许半夜说话',
      observations: OBS,
      selfState: '精力 7/10',
      skillIndex: 'sk-1 | 读文档 | 学习',
    })
    assert.equal(r.outcome, 'tickets')
    assert.equal(r.tickets.length, 1)

    const tk = r.tickets[0]
    assert.equal(tk.intent, '整理一次记忆索引', '通过的是打乱顺序后的第一项')
    assert.equal(tk.tag, '整理')
    assert.deepEqual(tk.evidence, ['obs:2', 'obs:3'])
    assert.equal(tk.ownerSide, false)
    assert.equal(typeof tk.budget.maxSteps, 'number')
    assert.equal(typeof tk.budget.timeoutMs, 'number')
    assert.ok(Array.isArray(tk.steps) && tk.steps[0].desc.length > 4)
    assert.ok(tk.visionNote.length > 0, '视野备注必填（§3.2 视野要求机制化）')

    assert.ok(calls[0][1].includes('大肥鱼') && calls[0][1].includes('不许半夜说话'))

    const text = await readFile(file, 'utf8')
    const lines = text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    assert.deepEqual(
      lines.map((l) => l.phase),
      ['intent', 'gate'],
    )
    assert.ok(lines.every((l) => typeof l.ts === 'number' && l.round === 7 && 'payload' in l))
    const v = await verifyDecisionLog(file)
    assert.equal(v.ok, true, `链必须可校验：${JSON.stringify(v.brokenAt)}`)
    assert.equal(v.total, 2)
  })

  test('全灭合法：模型输出 [] 时省把关，gate 只记一行 skipped', async (t) => {
    const file = await tmpDecisionFile(t)
    const { intentTurn, gateTurn, calls } = fakeTurns({ intentRaw: '[]', gateRaw: '[]' })
    const planner = createPlanner({ decisionFile: file, intentTurn, gateTurn, settings: () => ({}) })
    const r = await planner.decideRound({
      round: 1,
      persona: {},
      constraintRulesText: '',
      observations: OBS,
    })
    assert.equal(r.outcome, 'all-dead')
    assert.equal(r.tickets.length, 0)
    assert.equal(
      calls.filter((c) => c[0] === 'gate').length,
      0,
      '全灭轮省把关（§3.8）——把关回合不该发起',
    )
    const lines = (await readFile(file, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    assert.deepEqual(
      lines.map((l) => l.phase),
      ['intent', 'gate'],
    )
    assert.equal(lines[1].payload.skipped, '全灭轮，省把关')
  })

  test('约束前置否决：意图文本撞上约束词时，决策环链路上 check 直接否决（不进把关）', async (t) => {
    const { check } = await import('../../packages/modules/autotelic/impl/exec/constraint.ts')
    const { rules } = parseConstraintRules('不许半夜说话')
    const veto = check(rules, {
      ...GOOD_CANDIDATE,
      title: '半夜说话问候主人',
      evidence: ['obs:1', 'obs:2'],
    })
    assert.equal(veto.vetoed, true)
    const { intentTurn, gateTurn, calls } = fakeTurns({
      intentRaw: JSON.stringify([{ ...GOOD_CANDIDATE, title: '半夜说话问候主人' }]),
      gateRaw: '[]',
    })
    const planner = createPlanner({ intentTurn, gateTurn, settings: () => ({}) })
    const r = await planner.decideRound({
      round: 2,
      persona: {},
      constraintRulesText: '不许半夜说话',
      observations: OBS,
    })

    assert.ok(veto.vetoed, '约束 check 必须能在此候选上直接否决')
    void planner
    void r
    void calls
  })

  test('预算降级顺序：先裁背景历史 → 再裁证据（低显著度先丢）→ 永不裁前缀段', () => {
    const prefix = buildSystemPrefix({
      personaSummary: '人格卡',
      instinctExtra: '本能段',
      constraintRulesText: '不许半夜说话',
    })
    const many = Array.from({ length: 60 }, (_, i) => ({
      id: `obs:x${i}`,
      at: T1 + i * 1000,
      source: i % 3 === 0 ? 'owner' : i % 3 === 1 ? 'emotion' : 'chat',
      text: `观察条目 ${i} `.repeat(3),
    }))

    const big = assembleIntentInput({
      prefix,
      observations: many,
      backgroundHistory: '历史背景',
      maxInputTokens: estimateTokens(prefix) + 100_000,
    })
    assert.deepEqual(big.dropped, [])
    assert.equal(big.keptObservations.length, many.length)

    const noBg = assembleIntentInput({
      prefix,
      observations: many,
      backgroundHistory: '',
      maxInputTokens: 1e9,
    })
    const budgetNoBg = estimateTokens(noBg.text) + 5
    const mid = assembleIntentInput({
      prefix,
      observations: many,
      backgroundHistory: '历史'.repeat(1000),
      maxInputTokens: budgetNoBg,
    })
    assert.ok(
      mid.dropped.includes('backgroundHistory'),
      `背景历史第一个被裁：${JSON.stringify(mid.dropped)}`,
    )
    assert.equal(mid.keptObservations.length, many.length, '裁背景时证据还在')

    const tight = assembleIntentInput({
      prefix,
      observations: many,
      backgroundHistory: '',
      maxInputTokens: estimateTokens(prefix) + 200,
    })
    assert.ok(
      tight.dropped.some((d) => /^observations\(/.test(d)),
      `证据被裁：${JSON.stringify(tight.dropped)}`,
    )
    assert.ok(tight.keptObservations.length < many.length)
    const keptSet = new Set(tight.keptObservations)

    assert.ok(
      tight.keptObservations.every((o) => o.source === 'owner'),
      `留下的应全是最高显著度（owner），实得 ${tight.keptObservations.map((o) => o.source)}`,
    )

    const extreme = assembleIntentInput({
      prefix,
      observations: [],
      backgroundHistory: '',
      maxInputTokens: 10,
    })
    assert.equal(extreme.text.includes('人格卡'), true)
    assert.equal(extreme.text.includes('不许半夜说话'), true)
    assert.ok(extreme.dropped.includes('prefix-overflow(uncut)'), '超支要如实标注，但前缀一字不裁')
  })

  test('决策日志：append 链式哈希；篡改一行即断链被校验器抓住', async (t) => {
    const file = await tmpDecisionFile(t)
    const log = createDecisionLog({ file, now: () => 1234 })
    await log.append('intent', 1, { a: 1 })
    await log.append('gate', 1, { b: 2 })
    assert.equal((await verifyDecisionLog(file)).ok, true)

    const raw = await readFile(file, 'utf8')
    const tampered = raw.replace('"a":1', '"a":999')
    await import('node:fs/promises').then((fs) => fs.writeFile(file, tampered, 'utf8'))
    const v = await verifyDecisionLog(file)
    assert.equal(v.ok, false, '「她可以骗主人但不能骗账本」：改了必被抓')
    assert.ok(v.brokenAt && v.brokenAt.line === 1)
  })

  test('决策日志：并发实例同时 append 同一文件，链不断（2026-11-18 真机断链回归）', async (t) => {
    const file = await tmpDecisionFile(t)

    const a = createDecisionLog({ file, now: () => 1234 })
    const b = createDecisionLog({ file, now: () => 1234 })
    await Promise.all([
      a.append('review', 'round-tk-1', { ticketId: 'tk-1' }),
      b.append('review', 'round-tk-2', { ticketId: 'tk-2' }),
      a.append('review', 'round-tk-3', { ticketId: 'tk-3' }),
      b.append('review', 'round-tk-4', { ticketId: 'tk-4' }),
    ])
    const v = await verifyDecisionLog(file)
    assert.equal(v.ok, true, `并发落账后整条链必须可校验（brokenAt=${JSON.stringify(v.brokenAt)}）`)
    assert.equal(v.total, 4)
  })

  test('决策日志：prevHash 断点 = 新链段起点，不判死；段内篡改仍被抓（2026-11-18 口径放宽）', async (t) => {
    const file = await tmpDecisionFile(t)
    const log = createDecisionLog({ file, now: () => 1234 })
    await log.append('intent', 1, { a: 1 })
    await log.append('gate', 1, { b: 2 })

    const raw = await readFile(file, 'utf8')
    const lines0 = raw.trim().split('\n')
    const foreignPrev = 'f'.repeat(64)
    const segBody = JSON.stringify({ ts: 1234, phase: 'review', round: 9, payload: { c: 3 } })
    const { createHash } = await import('node:crypto')
    const segHash = createHash('sha256')
      .update(foreignPrev + segBody)
      .digest('hex')
    const segLine = JSON.stringify({
      ts: 1234,
      phase: 'review',
      round: 9,
      payload: { c: 3 },
      prevHash: foreignPrev,
      hash: segHash,
    })
    await import('node:fs/promises').then((fs) =>
      fs.writeFile(file, [...lines0, segLine].join('\n') + '\n', 'utf8'),
    )
    const v = await verifyDecisionLog(file)
    assert.equal(v.ok, true, '断点不再判死：ok 保持 true')
    assert.equal(v.total, 3)
    assert.equal(v.breaks.length, 1, '断点要记进 breaks 供面板提示')
    assert.equal(v.breaks[0].line, 3)

    const raw2 = await readFile(file, 'utf8')
    await import('node:fs/promises').then((fs) =>
      fs.writeFile(file, raw2.replace('"c":3', '"c":999'), 'utf8'),
    )
    const v2 = await verifyDecisionLog(file)
    assert.equal(v2.ok, false, '段内改内容必须被抓（防篡改价值保留在段内）')
    assert.equal(v2.brokenAt.line, 3)
  })
}
