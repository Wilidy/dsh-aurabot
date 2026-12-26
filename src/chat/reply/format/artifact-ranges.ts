import { fenceRanges } from './code-fences.ts'
import { codeRanges, insideCode, withoutToolRanges, mergeRanges } from './tool-ranges.ts'

const FAKE_MEDIA_NOUN = '(?:图片|照片|相片|自拍照?|截图|图)'
const FAKE_MEDIA_TAIL = '[\\s，。！!？?、~～…]*$'
const FAKE_MEDIA_SEND = [
  new RegExp(
    '^(?:我|这边|现在)?(?:已经|已|刚刚|刚才|刚|这就|就|先)?' +
      FAKE_MEDIA_NOUN +
      '(?:我)?' +
      '(?:已经|已|刚刚|刚才|刚)?(?:给你)?' +
      '(?:发出(?:出去|过去|给|你|给你)?(?:了|啦|哦|喔|呀|哈|呢)?(?:成功|完毕)?' +
      '|(?:发|传)出来(?:了|啦|哦|喔|呀|哈|呢)?(?:成功|完毕)?' +
      '|发送(?:出去|过去|给|你|给你)?(?:了|啦|哦|喔|呀|哈|呢|成功|完毕)?' +
      '|(?:发|传)(?:出去|过去|给你|给|你)(?:了|啦|哦|喔|呀|哈|呢)?(?:成功|完毕)?' +
      '|(?:发|传)(?:了|啦|哦|喔|呀|哈|呢)(?:出去|过去)?(?:成功|完毕)?' +
      '|(?:发|传)(?:了|啦|哦|喔|呀|哈|呢)?(?:成功|完毕)?)' +
      FAKE_MEDIA_TAIL,
  ),

  new RegExp(
    '^(?:我)?(?:已经|已|刚刚|刚才|刚|这就|就)?(?:给你)?(?:发送|发出|发|传)(?:出去|过去)?' +
      '(?:了|过)(?:一?[张个])?(?:新(?:的)?)?' +
      FAKE_MEDIA_NOUN +
      FAKE_MEDIA_TAIL,
  ),
  new RegExp(
    '^(?:我)?(?:已经|已|刚刚|刚才|刚|这就|就)?(?:给你)?(?:发送|发出|发|传)(?:出去|过去)?' +
      '(?:一?[张个])?(?:新(?:的)?)?' +
      FAKE_MEDIA_NOUN +
      '(?:了|啦|哦|喔|呀)' +
      FAKE_MEDIA_TAIL,
  ),

  new RegExp(
    '^(?:我)?(?:已经|已|刚刚|刚才|刚|这就|就|先)?(?:给你)?(?:发送|发出|发|传)(?:出去|过去)?' +
      '(?:了|过)?(?:一?[张个])?(?:新(?:的)?)?' +
      FAKE_MEDIA_NOUN +
      '(?:给你|给|你)(?:了|啦|哦|喔|呀|哈|呢)?' +
      FAKE_MEDIA_TAIL,
  ),
]

const FAKE_PHOTO_ACTION = new RegExp(
  '^(?:我)?(?:已经|已|刚刚|刚才|刚|又|才|这就|就|先)?' +
    '(?:' +
    '(?:拍照|自拍)(?:了|啦|哦|喔|呀|哈|呢)' +
    '|拍(?:(?:了|过)(?:一?[张个])?(?:新(?:的)?)?(?:的)?' +
    FAKE_MEDIA_NOUN +
    '?' +
    '|(?:一?[张个])(?:新(?:的)?)?(?:的)?' +
    FAKE_MEDIA_NOUN +
    '?' +
    '|(?:新(?:的)?)?(?:的)?' +
    FAKE_MEDIA_NOUN +
    ')' +
    '|照(?:(?:了|好|到|完)(?:一?[张个])?(?:新(?:的)?)?(?:的)?)?' +
    FAKE_MEDIA_NOUN +
    ')' +
    '(?:给你)?(?:了|啦|哦|喔|呀|哈|呢)?' +
    FAKE_MEDIA_TAIL,
)

const FAKE_PHOTO_DONE = new RegExp(
  '^(?:这张|新的)?' +
    FAKE_MEDIA_NOUN +
    '(?:已经|已)?拍(?:好|完|到|了)(?:了|啦|哦|呀)?' +
    FAKE_MEDIA_TAIL,
)

const FAKE_PHOTO_GIVE = new RegExp(
  '^(?:这张|新的)?' +
    FAKE_MEDIA_NOUN +
    '(?:已经|已)?拍(?:给你|给|你)(?:了|啦|哦|喔|呀|哈|呢)?' +
    FAKE_MEDIA_TAIL,
)

const FAKE_MEDIA_BRACKETS = [
  /[（(【]\s*([^（）()【】\n]{1,40}?)\s*[）)】]/gu,
  /\[([^\[\]\n]{1,40}?)\]/gu,
]
const isFakeMediaPhrase = (value) =>
  FAKE_MEDIA_SEND.some((re) => re.test(value)) ||
  FAKE_PHOTO_ACTION.test(value) ||
  FAKE_PHOTO_DONE.test(value) ||
  FAKE_PHOTO_GIVE.test(value)

export function fakeMediaActionRanges(raw) {
  const text = String(raw || '')
  if (!text) return []

  const code = [...codeRanges(text), ...fenceRanges(text)]
  const ranges = []
  for (const pattern of FAKE_MEDIA_BRACKETS) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index
      const end = start + match[0].length
      if (insideCode(code, start, end)) continue
      if (!isFakeMediaPhrase(match[1].trim())) continue
      ranges.push({ start, end })
    }
  }
  return ranges
}

const SPECIAL_TOKEN = /<\/?[｜|]{1,2}\s*[A-Za-z_]+\s*[｜|]{1,2}[^<>]*>/g
const CONTEXT_REF = '(?:m0\\d{3,5}|m[1-9]\\d{4,6})[a-z]{0,2}'
const REF_AT_HEAD = new RegExp(`^[ \\t]*(?:${CONTEXT_REF})[ \\t]*[，,：:、]?[ \\t]*`)
const REF_INLINE = new RegExp(`(?<![A-Za-z0-9])(?:${CONTEXT_REF})(?![A-Za-z0-9])`, 'g')
const REF_IN_BAD_TAG = new RegExp(`<reply\\s*[:：]\\s*(?:${CONTEXT_REF})\\s*>`, 'gi')

export function stripModelArtifacts(text, preserveSpacing = false) {
  const cleaned = String(text || '')
    .replace(SPECIAL_TOKEN, '')
    .replace(REF_IN_BAD_TAG, '')
    .split('\n')
    .map((line) => line.replace(REF_AT_HEAD, '').replace(REF_INLINE, ''))
    .join('\n')
  return preserveSpacing
    ? cleaned
    : cleaned
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

const SILENCE_MARK_SOURCE = '\\[沉默\\]|［沉默］|\\(沉默\\)|（沉默）'

const STATE_TAG = /<\/?\s*state(?=[\s/>])[^<>]*>/gi

export function stateTagRanges(raw) {
  const code = codeRanges(raw)
  const tokens = []
  for (const m of raw.matchAll(STATE_TAG)) {
    if (insideCode(code, m.index, m.index + m[0].length)) continue
    tokens.push({
      start: m.index,
      end: m.index + m[0].length,
      closing: /^<\s*\//.test(m[0]),
      selfClose: /\/\s*>$/.test(m[0]),
    })
  }
  const ranges = []
  const stack = []
  for (const t of tokens) {
    if (t.closing) {
      const open = stack.pop()
      ranges.push({ start: open ? open.start : t.start, end: t.end })
    } else if (t.selfClose) {
      ranges.push({ start: t.start, end: t.end })
    } else {
      stack.push(t)
    }
  }
  for (const open of stack) ranges.push({ start: open.start, end: open.end })
  return ranges
}

const SILENCE_MARK = new RegExp(SILENCE_MARK_SOURCE, 'g')

const SILENCE_MARK_WITH_SPACE = new RegExp(`[ \\t]*(?:${SILENCE_MARK_SOURCE})[ \\t]*`, 'g')
export function isSilence(text) {
  const t = String(text || '').trim()
  if (t === '') return true
  SILENCE_MARK.lastIndex = 0
  if (!SILENCE_MARK.test(t)) return false
  SILENCE_MARK.lastIndex = 0
  return t.replace(SILENCE_MARK, '').replace(/[\s\p{P}]/gu, '') === ''
}

export function tidyPunctuation(text) {
  const raw = String(text || '')
  const tidy = (chunk) => chunk.replace(/([。！？…]+)[ \t]*[，,]+/g, '$1')
  const code = codeRanges(raw)
  if (!code.length) return tidy(raw)
  let out = ''
  let last = 0
  for (const range of code) {
    out += tidy(raw.slice(last, range.start)) + raw.slice(range.start, range.end)
    last = range.end
  }
  return out + tidy(raw.slice(last))
}

export function stripSilenceMarks(text) {
  return String(text || '').replace(SILENCE_MARK_WITH_SPACE, '')
}

export function silenceMarkRanges(text) {
  const ranges = []
  const re = new RegExp(SILENCE_MARK_WITH_SPACE.source, 'g')
  for (const m of String(text || '').matchAll(re))
    ranges.push({ start: m.index, end: m.index + m[0].length })
  return ranges
}

const MEMO_HEADER = /[【\[]\s*(?:目的|需求|情绪|感受|类型|状态|待续|持续)\s*[】\]]/g

export function memoLeakRanges(raw) {
  const text = String(raw || '')
  const hits = []
  for (const m of text.matchAll(MEMO_HEADER))
    hits.push({ start: m.index, end: m.index + m[0].length })
  if (hits.length < 2) return []
  return [{ start: hits[0].start, end: text.length }]
}

const ACP_NAME = /acp(?=[\s/>])/i

const ACP_PAIRED = /<\s*acp\b[^<>]*>\s*m\d{1,8}\s*(?:<\s*\/\s*acp\s*>)?[ \t]*\r?\n?/gi

const ACP_TAG = /<\s*\/?\s*acp(?=[\s/>])[^<>]*>/gi

const ACP_ATTR_TAIL =
  /(?:^|[\s(【\[])(?:=\s*"[^"]*"\s*)?(?:(?:tokens|type|time)\s*=\s*"[^"]*"\s*)+>>?/gi

const ACP_TIME_TAIL = /(?:^|[\s(【\[])\d{1,4}-\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s*">/g

export function hasSuspectTagShape(text) {
  const s = String(text || '').replace(/<quote\s+id=["']-?\d+["']\s*\/>/g, '')
  return (
    /<\s*\/?\s*[A-Za-z][\w:-]*\s+[\w:-]+\s*=/i.test(s) || /=\s*"[^"]*"\s+[\w:-]+\s*=\s*"/i.test(s)
  )
}

export function acpLeakRanges(raw) {
  const text = String(raw || '')
  if (!text) return []
  const code = codeRanges(text)

  const tagSpans = [...text.matchAll(/<[^<>]*>/g)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }))
  const inTag = (start, end) => tagSpans.some((t) => start >= t.start && end <= t.end)
  const out = []
  const push = (start, end) => {
    if (end <= start) return
    if (insideCode(code, start, end)) return
    out.push({ start, end })
  }

  for (const m of text.matchAll(ACP_PAIRED)) push(m.index, m.index + m[0].length)
  for (const m of text.matchAll(ACP_TAG)) push(m.index, m.index + m[0].length)

  for (const re of [ACP_ATTR_TAIL, ACP_TIME_TAIL]) {
    for (const m of text.matchAll(re)) {
      const lead = /^[\s(【\[]/.exec(m[0])
      const start = m.index + (lead ? lead[0].length : 0)
      const end = m.index + m[0].length
      if (inTag(start, end)) continue
      push(start, end)
    }
  }
  return out
}

export function hasAcpResidue(text) {
  return acpLeakRanges(text).length > 0
}

export function stripAcpLeak(text) {
  const raw = String(text || '')
  if (!raw) return raw
  const ranges = acpLeakRanges(raw)
  if (!ranges.length) return raw
  return withoutToolRanges(raw, mergeRanges(ranges)).trim()
}

const ZERO_WIDTH_CHARS = new Set(['\u200B', '\u200C', '\u200D', '\uFEFF', '\u2060'])
export const stripZeroWidth = (s) => {
  let out = ''
  for (const ch of String(s || '')) if (!ZERO_WIDTH_CHARS.has(ch)) out += ch
  return out
}
