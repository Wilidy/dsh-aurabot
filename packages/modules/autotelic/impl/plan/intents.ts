import { formatLocalDateTime } from '../../../../../src/core/support/time/local-clock.ts'
import { DEFAULT_TAGS as SOURCE_TAGS } from '../feedback/tags.ts'

type BuildSystemPrefixOptions = Partial<
  Record<'personaSummary' | 'instinctExtra' | 'constraintRulesText', any>
>
type AssembleIntentInputOptions = Partial<
  Record<
    'prefix' | 'selfState' | 'skillIndex' | 'observations' | 'backgroundHistory' | 'maxInputTokens',
    any
  >
>
type BuildIntentPromptOptions = Partial<Record<'selfState' | 'skillIndex' | 'observations', any>>
type ParseIntentsOptions = Partial<Record<'observations' | 'maxCandidates', any>>

const TAG_META = Object.freeze({
  学习: '弄懂一个具体的东西',
  创作: '写出/做出一点她自己的东西',
  练习: '练一个已会的技能防退步',
  好奇: '反复碰到还想弄明白的事',
  牵挂: '主人/朋友提过的忙、烦、喜欢',
  得意: '刚学会想找机会用',
  余韵: '久未用的本事想再试试',
  整理: '收拾自己的记忆/技能/草稿',
  探索: '在自己的数据与能力范围内试探',
  分享: '把自己生活里的一角讲给主人听',
  问候: '向主人或朋友开口',
  陪伴: '回应式之外的一次主动陪伴',
  未完成: '答应过没做完的事会冒头',
  生活: '日常过日子的琐碎',
  关怀: '关心具体的人',
})

const OWNER_TAG_NAMES = Object.freeze(['分享', '问候', '陪伴'])

export function makeTagVocab(tags = SOURCE_TAGS, ownerNames = OWNER_TAG_NAMES) {
  return Object.freeze(
    (tags || []).map((tag) => ({
      tag,
      desc: TAG_META[tag] || '',
      owner: (ownerNames || []).includes(tag),
    })),
  )
}

export const TAG_VOCAB = makeTagVocab()
export const TAG_SET = new Set(TAG_VOCAB.map((x) => x.tag))
export const OWNER_TAGS = new Set(TAG_VOCAB.filter((x) => x.owner).map((x) => x.tag))

export const GATE_CRITERIA = Object.freeze(
  [
    '0.（前置否决，最先执行）逐条核对最上方「主人制定的强制约束规则」：候选触犯任何一条，直接判 reject，不允许改写挽救。',
    '1. 它是在服务她自己的成长或她自己在乎的事，而不是在凑「自驱 KPI」、刷存在感或表演忙碌；',
    '2. 有没有更轻的做法能达成同一目的——能用读一遍解决的，不立项行动；能用写一条记忆解决的，不发起发言；',
    '3. 假如它失败了：这算不算她自己的学费（可接受），还是会造成打扰、留下难收拾的场面（不可接受）？答不上来按不可接受处理。',
    '注意：判据里没有任何以主人视角预测态度的条款——主人的真实态度只能由事后的反馈回路进入系统，不由你在这里预测。',
  ].join('\n'),
)

export const DEFAULT_BUDGETS = Object.freeze({
  intentMaxInputTokens: 8 * 1024,
  intentMaxOutputTokens: 1024,
  gateMaxInputTokens: 4 * 1024,
  gateMaxOutputTokens: 512,
  reviewMaxInputTokens: 4 * 1024,
  reviewMaxOutputTokens: 512,
})

export function estimateTokens(s) {
  return Math.ceil(String(s ?? '').length / 2)
}

export function buildSystemPrefix({
  personaSummary = '',
  instinctExtra = '',
  constraintRulesText = '',
}: BuildSystemPrefixOptions = {}) {
  return [
    '【她是谁 · 人格卡摘要】',
    String(personaSummary || '').trim() || '（暂无）',
    '',
    '【本能层附加段 · 她自己长出来的倾向】',
    String(instinctExtra || '').trim() || '（暂无）',
    '',
    '【强制约束规则 · 主人制定，违反任何一条的念头与行动一律停下】',
    String(constraintRulesText || '').trim() || '（主人暂未写任何约束）',
    '',
  ].join('\n')
}

function observationRank(o) {
  if (o?.source === 'owner') return 2
  if (o?.source === 'emotion') return 1
  return 0
}

function renderObservation(o) {
  const t = o?.at ? formatLocalDateTime(o.at) : '时间不详'
  return `[${o?.id || '无id'}] ${t}（${o?.source || 'unknown'}）${String(o?.text || '').slice(0, 120)}`
}

export function assembleIntentInput({
  prefix,
  selfState = '',
  skillIndex = '',
  observations = [],
  backgroundHistory = '',
  maxInputTokens = DEFAULT_BUDGETS.intentMaxInputTokens,
}: AssembleIntentInputOptions = {}) {
  const dropped = []
  const keptObservations = [...observations]
  const sized = () =>
    estimateTokens(prefix) +
    estimateTokens(selfState) +
    estimateTokens(skillIndex) +
    estimateTokens(keptObservations.map(renderObservation).join('\n')) +
    estimateTokens(backgroundHistory)

  if (sized() > maxInputTokens && backgroundHistory) {
    dropped.push('backgroundHistory')
    backgroundHistory = ''
  }

  if (sized() > maxInputTokens) {
    const sorted = [...keptObservations].sort((a, b) => observationRank(a) - observationRank(b))
    while (sized() > maxInputTokens && sorted.length) {
      const gone = sorted.shift()
      keptObservations.splice(keptObservations.indexOf(gone), 1)
    }
    if (keptObservations.length < observations.length)
      dropped.push(`observations(${observations.length - keptObservations.length})`)
  }

  if (sized() > maxInputTokens) dropped.push('prefix-overflow(uncut)')
  const text = [
    prefix,
    '【自身状态薄摘要】',
    selfState || '（暂无）',
    '',
    '【技能索引（id | 标题 | 标签）】',
    skillIndex || '（暂无）',
    '',
    '【观察窗口（近端原文，来源标签在行内）】',
    keptObservations.map(renderObservation).join('\n') || '（暂无观察）',
    '',
    backgroundHistory ? `【背景历史（可能被预算裁掉的部分）】\n${backgroundHistory}\n` : '',
  ].join('\n')
  return { text, dropped, keptObservations }
}

export function buildIntentPrompt({
  selfState = '',
  skillIndex = '',
  observations = [],
}: BuildIntentPromptOptions = {}) {
  return [
    '你此刻安静下来，回味这阵子的经历。下面是你的观察记录。',
    '想一想：我这阵子注意到了什么、我想干嘛？给出 2~4 个候选念头。',
    '',
    '硬规则（违反任何一条的候选会被直接作废，不需要说明理由）：',
    '- 必须第一人称「我……」，是我想做的事，不是「检测到素材可以立项」；',
    '- 每个候选 evidence 必须引用 2 至 8 条**不同时间**的观察条目 id（第二次惦记才升级为想做）；',
    '- tag 只能从词表里选：' + TAG_VOCAB.map((x) => x.tag).join('/') + '；',
    '- reason 必填：说清「因为哪天哪次经历」，说不出出处就别给这条。',
    '- 普通告别可以自然结束。有值得跟进的事，先对照原话时间和后续观察；已经有答案或对方不想谈就放下。',
    '- 小而具体：一个念头不是宏大计划。',
    '- 允许全灭：真的没有想做的，就输出 []。',
    '',
    '只输出 JSON 数组，不要解释：',
    '[{"title":"...","tag":"词表内","reason":"因为...（哪天哪次经历）","want":"想达成什么（可选）","evidence":["观察id1","观察id2"]}]',
  ].join('\n')
}

export function parseIntents(
  raw,
  { observations = [], maxCandidates = 4 }: ParseIntentsOptions = {},
) {
  const text = String(raw ?? '')
  const m = text.match(/\[[\s\S]*\]/)
  if (!m)
    return {
      candidates: [],
      outcome: 'parse-fail',
      deadReasons: ['回包里没有 JSON 数组，按全灭处理（不重试）'],
    }
  let arr
  try {
    arr = JSON.parse(m[0])
  } catch {
    return {
      candidates: [],
      outcome: 'parse-fail',
      deadReasons: ['回包 JSON 解析失败，按全灭处理（不重试）'],
    }
  }
  if (!Array.isArray(arr))
    return {
      candidates: [],
      outcome: 'parse-fail',
      deadReasons: ['回包不是数组，按全灭处理（不重试）'],
    }
  const byId: Map<string, any> = new Map(observations.map((o) => [o?.id, o]))
  const candidates = []
  const deadReasons = []
  for (const c of arr.slice(0, maxCandidates)) {
    const title = String(c?.title ?? '').trim()
    const tag = String(c?.tag ?? '').trim()
    const reason = String(c?.reason ?? '').trim()
    const evidence = Array.isArray(c?.evidence)
      ? c.evidence.map((x) => String(x)).filter(Boolean)
      : []
    const dead = (why) => {
      deadReasons.push(`「${title.slice(0, 30) || '（无标题）'}」作废：${why}`)
    }
    if (title.length < 2) {
      dead('标题太短')
      continue
    }
    if (!TAG_SET.has(tag)) {
      dead(`tag「${tag}」不在封闭词表内`)
      continue
    }
    if (!reason) {
      dead('reason 必填，缺出处')
      continue
    }
    if (evidence.length > 8) {
      dead('每个候选最多引用 8 条观察')
      continue
    }
    if (evidence.length < 2) {
      dead(`出处不足：evidence 只有 ${evidence.length} 条，须 ≥2`)
      continue
    }
    const times = evidence.map((id) => byId.get(id)?.at).filter((t) => Number.isFinite(t))
    if (times.length < evidence.length) {
      dead('出处里有观察窗口之外的 id（无出处候选直接作废）')
      continue
    }
    if (new Set(times).size < 2) {
      dead('出处的时间全部相同，不算「不同时间的两次注意」')
      continue
    }
    candidates.push({
      title,
      tag,
      reason,
      want: String(c?.want ?? '').trim(),
      evidence,
      visionNote: `注意到它至少在 ${times.length} 个不同时刻出现过（${evidence.join('、')}）。`,
    })
  }
  const outcome = candidates.length ? 'ok' : arr.length ? 'all-invalid' : 'ok'
  return { candidates, outcome, deadReasons }
}
