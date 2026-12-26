import { OWNER_TAGS, GATE_CRITERIA, DEFAULT_BUDGETS, estimateTokens } from './intents.ts'

type TrimGateInputOptions = Partial<Record<'text' | 'maxInputTokens', any>>
type BuildGatePromptOptions = Partial<
  Record<'candidates' | 'constraintRulesText' | 'observations', any>
>
type BuildTicketOptions = Partial<Record<'candidate' | 'index' | 'budget' | 'id' | 'now', any>>

export function shuffle(arr, rng = Math.random) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export function trimGateInput({
  text,
  maxInputTokens = DEFAULT_BUDGETS.gateMaxInputTokens,
}: TrimGateInputOptions = {}) {
  let t = String(text ?? '')
  const m = t.match(/\[[\s\S]*\]/)
  if (!m) return { text: t, dropped: 0 }
  let candidates = []
  try {
    candidates = JSON.parse(m[0])
  } catch {
    return { text: t, dropped: 0 }
  }
  let dropped = 0
  const sized = () => estimateTokens(t)
  while (sized() > maxInputTokens && candidates.length > 1) {
    candidates.pop()
    dropped++
    t = t.replace(m[0], JSON.stringify(candidates))
  }
  if (sized() > maxInputTokens) {
    const shortened = candidates.map((c) => {
      const ev = Array.isArray(c?.evidence) ? c.evidence : []
      if (ev.length > 1) return { ...c, evidence: [ev[0], ev[ev.length - 1]] }
      return c
    })
    t = t.replace(m[0], JSON.stringify(shortened))
  }
  return { text: t, dropped }
}

export function buildGatePrompt({
  candidates = [],
  constraintRulesText = '',
  observations = [],
}: BuildGatePromptOptions = {}) {
  const byId: Map<string, any> = new Map(observations.map((o) => [o?.id, o]))
  const lines = [
    '以下条款由主人制定，违反任何一条的候选直接打回，不允许改写挽救：',
    String(constraintRulesText || '').trim() || '（主人暂未写任何约束）',
    '',
    '下面几条是这个系统此刻冒出来的念头。逐条用最下方的判据裁决，像她自己那样问：这像不像我会想做的事？',
    '（只给候选与其出处证据，不提供提出念头时的推理过程，防止你顺着别人的思路走。）',
    '',
    ...candidates.map((c, i) => {
      const ev = c.evidence
        .map((id) => `${id}=${String(byId.get(id)?.text || '（窗口外，未知）').slice(0, 60)}`)
        .join('；')
      return `${i + 1}. 「${c.title}」（tag：${c.tag}）\n   出处证据：${ev}`
    }),
    '',
    '判据清单（写死，不许自造指标）：',
    GATE_CRITERIA,
    '',
    '只输出 JSON 数组，不要解释：',
    '[{"i":1,"verdict":"pass|rework|reject|park","why":"一句话"}]',
    '全部不过关就全部 reject——全灭是合法且常见的输出。',
  ]
  return lines.join('\n')
}

const VERDICTS = new Set(['pass', 'rework', 'reject', 'park'])

export function parseGateVerdicts(raw, count) {
  const text = String(raw ?? '')
  const m = text.match(/\[[\s\S]*\]/)
  if (!m) {
    return {
      verdicts: Array(count).fill('reject'),
      whys: Array(count).fill('把关回包无法解析，按否决处理'),
      outcome: 'parse-fail',
    }
  }
  let arr
  try {
    arr = JSON.parse(m[0])
  } catch {
    return {
      verdicts: Array(count).fill('reject'),
      whys: Array(count).fill('把关回包 JSON 损坏，按否决处理'),
      outcome: 'parse-fail',
    }
  }
  const verdicts = Array(count).fill(null)
  const whys = Array(count).fill('')
  for (const v of Array.isArray(arr) ? arr : []) {
    const i = (Number(v?.i) || 0) - 1
    if (i < 0 || i >= count) continue
    const d = String(v?.verdict ?? v?.decision ?? v?.result ?? '')
      .trim()
      .toLowerCase()
    verdicts[i] = VERDICTS.has(d) ? d : 'reject'
    whys[i] = String(v?.why ?? '').slice(0, 160)
  }
  for (let i = 0; i < count; i++) {
    if (!verdicts[i]) {
      verdicts[i] = 'reject'
      whys[i] = '把关没有评到这一条，按否决处理'
    }
  }
  return { verdicts, whys, outcome: 'ok' }
}

export function buildTicket({
  candidate,
  index = 0,
  budget = {},
  id = '',
  now = () => Date.now(),
}: BuildTicketOptions = {}) {
  const want = candidate.want || candidate.reason

  const level = OWNER_TAGS.has(candidate.tag) ? 'touch-owner' : 'write-data'
  return {
    id: id || `tk-${now()}-${index + 1}`,
    intent: candidate.title,
    tag: candidate.tag,
    reason: candidate.reason,
    evidence: candidate.evidence,
    visionNote: candidate.visionNote || '',
    steps: [
      {
        desc: `围绕「${candidate.title}」办一轮：${want}。只依据随单资料分析，资料不足就等待。`,
        level,
        status: 'pending',
      },
    ],
    budget: {
      maxSteps: Number(budget.maxSteps) || 4,
      timeoutMs: Number(budget.timeoutMs) || 120_000,
    },
    ownerSide: OWNER_TAGS.has(candidate.tag),
    createdAt: now(),
  }
}
