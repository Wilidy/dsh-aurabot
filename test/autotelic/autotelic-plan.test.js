import { registerCandidatesTests } from './autotelic-plan-candidates.cases.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TAG_VOCAB, TAG_SET, parseIntents, shuffle, buildGatePrompt, parseGateVerdicts, buildTicket, verifyDecisionLog, reviewRound } from '../../packages/modules/autotelic/impl/plan/index.ts'
import { parseConstraintRules } from '../../packages/modules/autotelic/impl/exec/constraint.ts'

const T1 = 1_700_000_000_000
const OBS = [
  { id: 'obs:1', at: T1, source: 'owner', text: '主人说最近眼睛累，想看点轻松的东西' },
  { id: 'obs:2', at: T1 + 86_400_000, source: 'emotion', text: '今天聊到老歌时情绪明显高起来' },
  { id: 'obs:3', at: T1 + 2 * 86_400_000, source: 'chat', text: '群里反复讨论某个工具的用法' },
]
const GOOD_CANDIDATE = {
  title: '把主人提过的那个 README 读一遍',
  tag: '牵挂',
  reason: '因为主人那天随口提过它',
  want: '读完并写一条自己的判断',
  evidence: ['obs:1', 'obs:3'],
}

test('回包一：纯 JSON 数组正常解析，tag 词表校验通过', () => {
  const r = parseIntents(JSON.stringify([GOOD_CANDIDATE]), { observations: OBS })
  assert.equal(r.outcome, 'ok')
  assert.equal(r.candidates.length, 1)
  assert.equal(r.candidates[0].tag, '牵挂')
  assert.ok(TAG_SET.has(r.candidates[0].tag))
})

test('回包二：带前后缀散文的 JSON 也能抠出来（模型爱加说明）', () => {
  const r = parseIntents(`我想了想，有这些念头：\n${JSON.stringify([GOOD_CANDIDATE])}\n以上。`, {
    observations: OBS,
  })
  assert.equal(r.candidates.length, 1)
})

test('回包三：垃圾回包 → parse-fail 全灭，candidates 为空不抛错', () => {
  for (const raw of ['', '今天没什么想做的', '{"title":1}数组都没有', '[{broken']) {
    const r = parseIntents(raw, { observations: OBS })
    assert.equal(r.candidates.length, 0, `垃圾回包「${raw.slice(0, 12)}」必须全灭`)
    assert.ok(['parse-fail', 'all-invalid'].includes(r.outcome))
  }
})

test('出处不足：evidence <2 条 / 窗口外 id / 时间全相同 三种都作废', () => {
  const r = parseIntents(
    JSON.stringify([
      { ...GOOD_CANDIDATE, title: '甲只有一条出处', evidence: ['obs:1'] },
      { ...GOOD_CANDIDATE, title: '乙引用了窗口外', evidence: ['obs:1', 'obs:99'] },
      { ...GOOD_CANDIDATE, title: '丙时间全相同', evidence: ['obs:1', 'obs:1'] },
      { ...GOOD_CANDIDATE, title: '丁同时引用两条相同时间', evidence: ['obs:1', 'obs:2', 'obs:2'] },
    ]),
    { observations: OBS },
  )
  assert.equal(
    r.candidates.length,
    1,
    `只有「丁」合法（含两条不同时间），实得 ${r.candidates.map((c) => c.title)}`,
  )
  assert.equal(r.outcome, 'ok', '有合法存活候选时 outcome=ok（全灭指 0 候选）；作废原因照记')
  assert.equal(r.deadReasons.length, 3, '三条作废都要写明原因（面板可见）')

  assert.equal(r.candidates[0].title, '丁同时引用两条相同时间')
})

test('候选缺 reason / tag 出词表 / 标题过短，一律作废', () => {
  const r = parseIntents(
    JSON.stringify([
      { ...GOOD_CANDIDATE, title: '没有理由', reason: '' },
      { ...GOOD_CANDIDATE, title: '词表外的tag', tag: '刷KPI' },
      { ...GOOD_CANDIDATE, title: '短' },
    ]),
    { observations: OBS },
  )
  assert.equal(r.candidates.length, 0)
  assert.equal(r.deadReasons.length, 3)
})

test('模型主动输出 [] = 合法全灭（outcome=ok，不是 parse-fail）', () => {
  const r = parseIntents('[]', { observations: OBS })
  assert.equal(r.outcome, 'ok')
  assert.equal(r.candidates.length, 0)
})

test('把关 prompt：约束条款在最前部，判据清单写死且禁「主人会不会觉得」措辞', () => {
  const rules = parseConstraintRules('不许半夜说话')
  const p = buildGatePrompt({
    candidates: [GOOD_CANDIDATE],
    constraintRulesText: rulesTextOf(rules),
    observations: OBS,
  })
  assert.ok(
    p.indexOf('主人制定') < p.indexOf('判据清单'),
    '约束必须先于判据清单（§3.7 注入位置一）',
  )
  assert.ok(p.includes('半夜说话'), '约束全文要在场')
  assert.ok(p.includes('直接打回'), '§3.7 规定措辞')
  assert.ok(p.includes('主人制定的强制约束规则'), '判据 0 前置否决在场')
  assert.ok(
    !/主人会不会(觉得|喜欢)|主人会怎么(看|想)/.test(p),
    '禁「主人会不会觉得」类措辞（裁决四）',
  )
})
function rulesTextOf(parsed) {
  return parsed.rules.map((r) => `- ${r.text}`).join('\n')
}

test('把关输入隐藏生成侧理由（reason 不出现在 prompt 里），排列经洗牌随机化', () => {
  const c2 = { ...GOOD_CANDIDATE, title: '另一个念头', evidence: ['obs:2', 'obs:3'] }
  const p = buildGatePrompt({
    candidates: [GOOD_CANDIDATE, c2],
    constraintRulesText: '',
    observations: OBS,
  })
  assert.ok(!p.includes(GOOD_CANDIDATE.reason), '生成侧 reason 必须隐藏（§3.2）')

  const seq = [0.1]
  const a = shuffle([GOOD_CANDIDATE, c2], () => seq.shift() ?? 0.5)
  assert.equal(a[0], c2, '注入固定 rng 时洗牌可复现')
  const many = Array.from({ length: 6 }, (_, i) => ({ ...GOOD_CANDIDATE, title: `候选${i}` }))
  const s1 = shuffle(many)
  const s2 = shuffle(many)
  assert.deepEqual(
    [...s1].sort((x, y) => x.title.localeCompare(y.title)),
    [...s2].sort((x, y) => x.title.localeCompare(y.title)),
    '洗牌不丢元素',
  )
  assert.ok(
    JSON.stringify(s1) !== JSON.stringify(s2) || s1.length < 2,
    '默认 Math.random 下大概率换序',
  )
})

test('把关回包：verdict 四值解析，未评到的按 reject（不默认放行）', () => {
  const g = parseGateVerdicts(
    JSON.stringify([
      { i: 1, verdict: 'pass', why: '像她' },
      { i: 2, decision: 'park', why: '先放着' },
    ]),
    3,
  )
  assert.deepEqual(g.verdicts, ['pass', 'park', 'reject'])
  const bad = parseGateVerdicts('回包坏了', 2)
  assert.deepEqual(bad.verdicts, ['reject', 'reject'], '解析失败 → 全部保守否决')
  assert.equal(bad.outcome, 'parse-fail')
})

function fakeTurns({ intentRaw, gateRaw }) {
  const calls = []
  return {
    calls,
    intentTurn: async (prompt, opts) => {
      calls.push(['intent', prompt, opts])
      return intentRaw
    },
    gateTurn: async (prompt, opts) => {
      calls.push(['gate', prompt, opts])
      return gateRaw
    },
  }
}

async function tmpDecisionFile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'autotelic-plan-'))
  t.after(async () => {
    await rm(dir, { recursive: true, force: true })
  })
  return join(dir, 'decisions.jsonl')
}

registerCandidatesTests({ tmpDecisionFile, fakeTurns, GOOD_CANDIDATE, OBS, T1 })

const TICKET_RESULT = {
  roundId: 'r-7',
  ts: T1 + 3 * 86_400_000,
  ticketId: 'tk-1',
  intentTitle: GOOD_CANDIDATE.title,
  tag: '牵挂',
  steps: [{ desc: '围绕意图办一轮', status: 'done' }],
  finalStatus: 'done',
  ownerSide: true,
  ownerResponse: 'ignored',
  evidence: ['obs:1', 'obs:3'],
  lesson: '',
}

test('复盘：入参契约透传 + suggestions 产出 + decisions.jsonl 记一行 review', async (t) => {
  const file = await tmpDecisionFile(t)
  const reviewTurn = async () =>
    JSON.stringify({
      summary: '读了，主人没理',
      lessons: ['主人不买账=这招不对味'],
      next: 'archive',
      memoryDrafts: ['分享前先想这条删掉会损失什么'],
    })
  const artifact = await reviewRound(TICKET_RESULT, { decisionFile: file, reviewTurn })

  for (const k of [
    'roundId',
    'ts',
    'ticketId',
    'intentTitle',
    'tag',
    'steps',
    'finalStatus',
    'ownerSide',
    'ownerResponse',
    'evidence',
    'lesson',
  ]) {
    assert.ok(k in artifact, `产物必须含契约字段 ${k}`)
  }
  assert.deepEqual(artifact.evidence, ['obs:1', 'obs:3'])
  assert.equal(artifact.ownerResponse, 'ignored')
  assert.equal(artifact.suggestions.next, 'archive')
  assert.ok(
    artifact.scoreNote.includes('recordOutcome'),
    '复盘只有建议权不碰分数（D9），score 由执行侧 recordOutcome 记',
  )
  const lines = (await readFile(file, 'utf8'))
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.equal(lines.length, 1)
  assert.equal(lines[0].phase, 'review')
  assert.equal((await verifyDecisionLog(file)).ok, true)
})

test('复盘：回包是垃圾 → 保守兜底不抛错，lesson 缺省落到 suggestions.lessons', async () => {
  const artifact = await reviewRound({
    ...TICKET_RESULT,
    lesson: '下次先看主人在线状态',
    reviewTurn: async () => '我复盘了一下，感觉还行',
  })
  assert.equal(artifact.suggestions.next, 'retry', 'done 终态兜底 next=retry')
  assert.ok(artifact.suggestions.lessons.includes('下次先看主人在线状态'))
  const failed = await reviewRound({
    ...TICKET_RESULT,
    finalStatus: 'aborted',
    reviewTurn: async () => null,
  })
  assert.equal(failed.suggestions.next, 'drop', '非 done 终态兜底 next=drop')
})

test('复盘：步骤超预算时截 steps（只留步骤与终态，§9.3 review 降级策略）', () => {
  return reviewRound(
    {
      ...TICKET_RESULT,
      steps: Array.from({ length: 200 }, (_, i) => ({
        desc: `步骤${i} 很长很长很长`.repeat(5),
        status: 'done',
      })),
    },
    {
      reviewTurn: async () => '{}',
      settings: () => ({ reviewMaxInputTokens: 64 }),
    },
  ).then((a) => {
    assert.ok(a.steps.length < 200, `步骤应被截断，实得 ${a.steps.length}`)
  })
})

test('词表：≤20 个且 owner 类标记齐全（touch-owner 硬闸依据）', () => {
  assert.ok(TAG_VOCAB.length <= 20)
  assert.equal(
    TAG_VOCAB.filter((x) => x.owner).every((x) => ['分享', '问候', '陪伴'].includes(x.tag)),
    true,
  )
  const tk = buildTicket({ candidate: { ...GOOD_CANDIDATE, tag: '分享' } })
  assert.equal(tk.ownerSide, true, 'owner 类 tag → ownerSide=true，成员 C 据此走硬闸')
})
