import {
  DEFAULT_BUDGETS,
  estimateTokens,
  buildSystemPrefix,
  assembleIntentInput,
  buildIntentPrompt,
  parseIntents,
} from './intents.ts'
import { shuffle, trimGateInput, buildGatePrompt, parseGateVerdicts, buildTicket } from './gate.ts'
import { createDecisionLog } from './decision-log.ts'

export {
  makeTagVocab,
  TAG_VOCAB,
  TAG_SET,
  GATE_CRITERIA,
  DEFAULT_BUDGETS,
  estimateTokens,
  buildSystemPrefix,
  assembleIntentInput,
  buildIntentPrompt,
  parseIntents,
} from './intents.ts'
export { shuffle, trimGateInput, buildGatePrompt, parseGateVerdicts, buildTicket } from './gate.ts'
export { createDecisionLog, verifyDecisionLog } from './decision-log.ts'

type CreatePlannerOptions = Partial<
  Record<
    | 'decisionFile'
    | 'hub'
    | 'settings'
    | 'intentTurn'
    | 'gateTurn'
    | 'reviewTurn'
    | 'now'
    | 'rng'
    | 'log',
    any
  >
>
type DecideRoundOptions = Partial<
  Record<
    | 'round'
    | 'persona'
    | 'constraintRulesText'
    | 'observations'
    | 'selfState'
    | 'skillIndex'
    | 'backgroundHistory'
    | 'ticketBudget'
    | 'current'
    | 'roomTarget'
    | 'systemPrefix',
    any
  >
>
type ReviewRoundOptions = Partial<
  Record<'decisionFile' | 'reviewTurn' | 'hub' | 'settings' | 'now' | 'log' | 'roomTarget', any>
>

export function createPlanner({
  decisionFile = '',
  hub = {},
  settings = () => ({}),
  intentTurn = null,
  gateTurn = null,
  reviewTurn = null,
  now = () => Date.now(),
  rng = Math.random,
  log = null,
}: CreatePlannerOptions = {}) {
  const sysTurn =
    (name, title, key) =>
    async (prompt, opts = {}) => {
      if (!hub?.runSystemTurn)
        throw new Error(`决策环没接线：${name} 既没有注入 turn，也没有 hub.runSystemTurn`)
      return hub.runSystemTurn(name, title, prompt, {
        timeoutMs: 120000,
        noTools: true,
        key,
        ...opts,
      })
    }
  const doIntent =
    intentTurn || sysTurn('autotelic-intent', '自驱 · 意图生成（她想干嘛）', 'intent')
  const doGate =
    gateTurn || sysTurn('autotelic-gate', '自驱 · 自我把关（像不像我会想的事）', 'gate')

  function budgetOf(key, fallback) {
    const v = Number(settings()?.[key])
    return Number.isFinite(v) && v > 0 ? v : fallback
  }

  return {
    buildSystemPrefix,

    async decideRound({
      round = 0,
      persona = {},
      constraintRulesText = '',
      observations = [],
      selfState = '',
      skillIndex = '',
      backgroundHistory = '',
      ticketBudget = {},
      roomTarget,
      current = () => true,
      systemPrefix = '',
    }: DecideRoundOptions = {}) {
      const out: Record<string, any> = {
        outcome: 'all-dead',
        candidates: [],
        deadReasons: [],
        verdicts: [],
        whys: [],
        tickets: [],
        dropped: [],
      }
      const logLine = createDecisionLog({ file: decisionFile, now })
      try {
        const prefix =
          String(systemPrefix || '').trim() ||
          buildSystemPrefix({
            personaSummary: persona.summary,
            instinctExtra: persona.instinctExtra,
            constraintRulesText,
          })
        const assembled = assembleIntentInput({
          prefix,
          selfState,
          skillIndex,
          observations,
          backgroundHistory,
          maxInputTokens: budgetOf('intentMaxInputTokens', DEFAULT_BUDGETS.intentMaxInputTokens),
        })
        out.dropped = assembled.dropped
        const raw = await doIntent(assembled.text + '\n' + buildIntentPrompt(), {
          timeoutMs: 120000,
          noTools: true,
          key: 'intent', roomTarget,
          maxOutputTokens: budgetOf('intentMaxOutputTokens', DEFAULT_BUDGETS.intentMaxOutputTokens),
        })
        const parsed = parseIntents(raw, { observations: assembled.keptObservations })
        out.candidates = parsed.candidates
        out.deadReasons = parsed.deadReasons
        await logLine.append('intent', round, {
          inputDropped: assembled.dropped,
          rawClipped: String(raw ?? '').slice(0, 2000),
          candidates: parsed.candidates.map((c) => ({
            title: c.title,
            tag: c.tag,
            evidence: c.evidence,
          })),
          deadReasons: parsed.deadReasons,
          outcome: parsed.outcome,
        })

        if (!parsed.candidates.length) {
          await logLine.append('gate', round, { skipped: '全灭轮，省把关' })
          log?.info?.(`自驱 v5：第 ${round} 轮全灭（${parsed.outcome}）`)
          return out
        }

        if (!current()) return out
        const ordered = shuffle(parsed.candidates, rng)
        out.candidates = ordered
        const gateRaw0 = buildGatePrompt({
          candidates: ordered,
          constraintRulesText,
          observations,
        })
        const gateTrim = trimGateInput({
          text: gateRaw0,
          maxInputTokens: budgetOf('gateMaxInputTokens', DEFAULT_BUDGETS.gateMaxInputTokens),
        })
        const gateRaw = await doGate(gateTrim.text, {
          timeoutMs: 60000,
          noTools: true,
          key: 'gate', roomTarget,
          maxOutputTokens: budgetOf('gateMaxOutputTokens', DEFAULT_BUDGETS.gateMaxOutputTokens),
        })
        if (!current()) return out
        const gate = parseGateVerdicts(gateRaw, parsed.candidates.length)
        out.verdicts = gate.verdicts
        out.whys = gate.whys
        out.gateDropped = gateTrim.dropped

        const passed = []
        const parked = []
        ordered.forEach((c, i) => {
          const v = gate.verdicts[i]
          if (v === 'pass') passed.push({ ...c, gateWhy: gate.whys[i] || '' })
          else if (v === 'rework')
            passed.push({ ...c, gateWhy: gate.whys[i] || '', reworked: true })
          else if (v === 'park') parked.push({ ...c, gateWhy: gate.whys[i] || '' })
        })
        out.parked = parked
        out.tickets = passed.map((c, i) =>
          buildTicket({ candidate: c, index: i, budget: ticketBudget, now }),
        )
        out.tickets.forEach((t, i) => {
          const src = passed[i]
          if (src.reworked) {
            t.reworked = true
            t.reason = `${t.reason}（把关改写提示：${src.gateWhy}）`.slice(0, 300)
          }
          t.gateWhy = src.gateWhy || ''
        })
        out.outcome = out.tickets.length ? 'tickets' : 'all-dead'
        await logLine.append('gate', round, {
          verdicts: gate.verdicts.map((v, i) => ({ i: i + 1, title: ordered[i].title, verdict: v, why: gate.whys[i] })),
          gateOutcome: gate.outcome,
          gateInputDropped: gateTrim.dropped,
          tickets: out.tickets.map((t) => ({
            id: t.id,
            intent: t.intent,
            tag: t.tag,
            ownerSide: t.ownerSide,
          })),
          parked: parked.map((c) => ({ title: c.title, tag: c.tag })),
        })
        log?.info?.(
          `自驱 v5：第 ${round} 轮 ${passed.length}/${parsed.candidates.length} 通过把关${out.tickets.length ? `，立项 ${out.tickets.map((t) => t.id).join('、')}` : '（全灭）'}`,
        )
        return out
      } catch (error) {
        out.outcome = 'error'
        out.error = error?.message
        try {
          await logLine.append('error', round, {
            message: String(error?.message || error).slice(0, 300),
          })
        } catch {}
        log?.warn?.('自驱 v5：决策环出错：', error?.message)
        return out
      }
    },
  }
}

export async function reviewRound(
  ticketResult,
  {
    decisionFile = '',
    reviewTurn = null,
    roomTarget,
    hub = {},
    settings = () => ({}),
    now = () => Date.now(),
    log = null,
  }: ReviewRoundOptions = {},
) {
  const t = ticketResult || {}
  const doReview =
    reviewTurn ||
    (async (prompt, opts = {}) => {
      if (!hub?.runSystemTurn)
        throw new Error('复盘没接线：既没有注入 reviewTurn，也没有 hub.runSystemTurn')
      return hub.runSystemTurn(
        'autotelic-review',
        '自驱 · 复盘（我做了什么、下次还做吗）',
        prompt,
        { timeoutMs: 60000, noTools: true, key: 'review', roomTarget, ...opts },
      )
    })
  const budgetKey = 'reviewMaxInputTokens'
  const maxIn = Number(settings()?.[budgetKey]) || DEFAULT_BUDGETS[budgetKey]
  let steps = Array.isArray(t.steps) ? t.steps : []
  let clipped = 0
  const base = JSON.stringify({ ...t, steps: [] })
  while (steps.length && estimateTokens(base) + estimateTokens(JSON.stringify(steps)) > maxIn) {
    steps = steps.slice(0, -1)
    clipped++
  }
  if (clipped) log?.debug?.(`自驱 v5：复盘输入超预算，截掉 ${clipped} 条中途步骤`)
  const prompt = [
    '复盘你刚结束的一段行动。回答：我做了什么、结果如何、下次还做吗、学会了吗。',
    '- 按真实终态说话，failed/aborted 不粉饰；失败算学费不算挫折。',
    '- next 的取值：done 且下次想再试=retry；没办成且不值得再试=drop；熟练想晋升提炼=promote；先放着=archive。',
    '- 只输出 JSON，不要解释：',
    '  {"summary":"一两句","lessons":["一条一行"],"next":"retry|drop|promote|archive","memoryDrafts":["可写进记忆的短句"]}',
    '',
    JSON.stringify({
      roundId: t.roundId,
      ticketId: t.ticketId,
      intentTitle: t.intentTitle,
      tag: t.tag,
      steps,
      finalStatus: t.finalStatus,
      ownerSide: !!t.ownerSide,
      ownerResponse: t.ownerResponse || 'none',
      evidence: t.evidence || [],
      lesson: t.lesson || '',
    }),
  ].join('\n')
  let parsed = null
  try {
    const raw = await doReview(prompt, {
      timeoutMs: 60000,
      noTools: true,
      key: 'review',
      maxOutputTokens: DEFAULT_BUDGETS.reviewMaxOutputTokens,
    })
    const m = String(raw ?? '').match(/\{[\s\S]*\}/)
    if (m) parsed = JSON.parse(m[0])
  } catch (error) {
    log?.debug?.('自驱 v5：复盘回合失败，走保守兜底：', error?.message)
  }
  const suggestions = {
    summary:
      String(parsed?.summary ?? '').slice(0, 300) ||
      `${t.finalStatus === 'done' ? '办完了' : '没办成'}「${t.intentTitle}」`,
    next: ['retry', 'drop', 'promote', 'archive'].includes(parsed?.next)
      ? parsed.next
      : t.finalStatus === 'done'
        ? 'retry'
        : 'drop',
    lessons: Array.isArray(parsed?.lessons)
      ? parsed.lessons.map((x) => String(x).slice(0, 160)).filter(Boolean)
      : String(t.lesson || '').trim()
        ? [String(t.lesson).slice(0, 160)]
        : [],
    memoryDrafts: Array.isArray(parsed?.memoryDrafts)
      ? parsed.memoryDrafts.map((x) => String(x).slice(0, 120)).filter(Boolean)
      : [],
  }
  const artifact = {
    roundId: t.roundId,
    ts: Number(t.ts) || now(),
    ticketId: t.ticketId,
    intentTitle: t.intentTitle,
    tag: t.tag,
    steps,
    finalStatus: t.finalStatus,
    ownerSide: !!t.ownerSide,
    ownerResponse: t.ownerResponse || 'none',
    evidence: t.evidence || [],
    lesson: String(t.lesson || ''),
    summary: suggestions.summary,
    suggestions,
    scoreNote:
      '复盘只有建议权；score 由执行侧 skills.recordOutcome 锚真实终态（D9），本产物不含也不改 score。',
  }
  if (decisionFile) {
    try {
      const line = createDecisionLog({ file: decisionFile, now })
      await line.append('review', t.roundId ?? '', {
        ticketId: t.ticketId,
        finalStatus: t.finalStatus,
        ownerResponse: artifact.ownerResponse,
        next: suggestions.next,
        lessons: suggestions.lessons,
      })
    } catch (error) {
      log?.warn?.('自驱 v5：复盘审计落账失败：', error?.message)
    }
  }
  return artifact
}

export {
  parseConstraintRules,
  check as constraintCheck,
  rulesText as constraintRulesTextOf,
} from '../exec/constraint.ts'
