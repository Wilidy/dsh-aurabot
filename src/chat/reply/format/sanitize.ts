import type { ReplyElements } from '../../../types/adapter/bot.ts'
import {
  chatRecordRanges,
  contextInjectionRanges,
  currentPromptSources,
  imageHandleRanges,
  memoryTranscriptRanges,
  promptFingerprint,
  promptTextRanges,
} from '../../../security/leak-guard.ts'
import { stripMarkers } from '../context/reply-marker.ts'
import { discardedElementRanges } from '../../../core/message/element/parse.ts'
import { codeRanges, insideCode, toolTextRanges, withoutToolRanges, mergeRanges } from './tool-ranges.ts'
import {
  fakeMediaActionRanges,
  stateTagRanges,
  isSilence,
  silenceMarkRanges,
  memoLeakRanges,
  acpLeakRanges,
} from './artifact-ranges.ts'

export {
  stripModelArtifacts,
  isSilence,
  tidyPunctuation,
  stripSilenceMarks,
  hasSuspectTagShape,
  hasAcpResidue,
  stripAcpLeak,
  stripZeroWidth,
} from './artifact-ranges.ts'

export { codeRanges, insideCode, hasInvalidVoiceMarkup } from './tool-ranges.ts'
export type ToolTextRangesOptions = Partial<Record<'ownerPrivate', any>>
export type CleanOutboundTextOptions = Partial<
  Record<
    | 'warn'
    | 'promptSources'
    | 'fingerprint'
    | 'userText'
    | 'ownerPrivate'
    | 'allowPromptEcho'
    | 'onPromptDecision'
    | 'onRanges',
    any
  >
> & { replyElements?: ReplyElements }

export const SILENCE = '[沉默]'

const padTime = (n: number) => String(n).padStart(2, '0')
const calendarDay = (d: Date) => [d.getFullYear(), padTime(d.getMonth() + 1), padTime(d.getDate())].join('-')

export function clockAt(at = Date.now()) {
  const t = Number(at)
  const date = new Date(Number.isFinite(t) && t > 0 ? t : Date.now())
  return padTime(date.getHours()) + ':' + padTime(date.getMinutes())
}

export function clockLabel(at, now = Date.now()) {
  const t = Number(at)
  const then = new Date(Number.isFinite(t) && t > 0 ? t : now)
  const cur = new Date(now)
  const day = calendarDay(then)
  if (day === calendarDay(cur)) return clockAt(then.getTime())
  const yesterday = new Date(cur)
  yesterday.setDate(cur.getDate() - 1)
  if (day === calendarDay(yesterday))
    return `昨天 ${clockAt(then.getTime())}`
  const sameYear = day.slice(0, 4) === calendarDay(cur).slice(0, 4)
  return `${sameYear ? '' : day.slice(0, 4) + '-'}${day.slice(5)} ${clockAt(then.getTime())}`
}

export function stripMarkdown(text) {
  return String(text || '')
    .replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 $2')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const FULLWIDTH = (s) =>
  String(s || '').replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))

export const EXPLAIN_CONTEXT =
  /(?:例如|比如|示例|例子|举例|解释|说明|格式|写法|怎么写|怎样写|如何写|这样写|这么写|写成|教我|模板|代码如下|代码块|演示|demo|example|提示词|标签)/i
export const PROTO_ATTRS =
  /^(?:name|arguments?|input|id|callid|type|function|parameters?|parameter|prompt|content|text|json|args|new|old|value|tool|query|q)$/
export const PROTO_NAMES = [
  'functioncalls',
  'functioncall',
  'toolcalls',
  'toolcall',
  'tooloutputs',
  'tooloutput',
  'toolsection',
  'tooluse',
  'parameter',
  'parameters',
  'invoke',
  // 模型有时把参数写成 <arg_value>…</arg_value> 或 <arg_key>…</arg_key>
  'argkey',
  'argvalue',
  'calls',
  'call',
  'prompt',
  'outputs',
  'output',
  'results',
  'result',
  'observations',
  'observation',
]

export function stripToolText(text) {
  const raw = String(text || '')
  return withoutToolRanges(raw, toolTextRanges(raw))
}

function visibleContent(text) {
  const content = stripMarkdown(text)
    .replace(/<\/?(?:voice|reply|at|poke|sticker|face|state)\b[^>]*>/gi, '')
    .replace(/[@＠][^\s@＠<>|｜]+/g, '')
    .replace(/\|\|\|/g, '')
    .trim()
  return isSilence(content) ? '' : content.replace(/^[\s\p{P}]*|[\s\p{P}]*$/gu, '').trim()
}

const modelElements = new Set([
  'text',
  'at',
  'image',
  'img',
  'voice',
  'audio',
  'video',
  'file',
  'sticker',
  'quote',
  'reply',
  'forward',
  'message',
  'author',
  'br',
  'translatevoice',
  'sharp',
  'emoji',
  'a',
  'b',
  'strong',
  'i',
  'em',
  'u',
  'ins',
  's',
  'del',
  'spl',
  'code',
  'sup',
  'sub',
  'p',
  'button',
])

export function acceptsReplyElement(type: string, declared?: ReplyElements): boolean {
  return modelElements.has(type) || Boolean(declared && Object.hasOwn(declared, type))
}

const retiredFaceTag = /<\/?face(?:[:：\s][^<>]*)?\/?\s*>/gi

export function stripRetiredFaces(text: string): string {
  if (!/<\/?face/i.test(text)) return text
  const code = codeRanges(text)
  return text.replace(retiredFaceTag, (tag, start) =>
    insideCode(code, start, start + tag.length) ? tag : '',
  )
}

function outboundMarkupRanges(raw: string, toolRanges, replyElements?: ReplyElements) {
  if (!raw.includes('<')) return []
  const protectedRanges = [...codeRanges(raw), ...toolRanges]

  for (const m of raw.matchAll(retiredFaceTag))
    protectedRanges.push({ start: m.index, end: m.index + m[0].length })

  const controls = /<(?:at|reply|sticker)[:：][^<>]+>|<\/sticker\s*>/gi
  for (const m of raw.matchAll(controls))
    protectedRanges.push({ start: m.index, end: m.index + m[0].length })
  const ranges = mergeRanges(protectedRanges)
  let cursor = 0,
    masked = ''
  for (const range of ranges) {
    masked += raw.slice(cursor, range.start) + ' '.repeat(range.end - range.start)
    cursor = range.end
  }
  const source = masked + raw.slice(cursor)
  const discarded = discardedElementRanges(source, (type) =>
    acceptsReplyElement(type, replyElements),
  )
  for (const m of source.matchAll(/<\s+\/\s*[\w:-]+\s*>/g))
    discarded.push({ start: m.index, end: m.index + m[0].length })
  return discarded
}

function promptMatchText(text: string) {
  if (!/<sticker\s/i.test(text)) return text
  const code = codeRanges(text)
  return text.replace(/<sticker\s+id\s*=\s*(["'])[a-f\d]{32}\1\s*\/>/gi, (tag, _, start) =>
    insideCode(code, start, start + tag.length) ? tag : '|'.repeat(tag.length),
  )
}

export function cleanOutboundText(
  text,
  {
    warn,
    promptSources,
    fingerprint,
    userText,
    ownerPrivate = false,
    allowPromptEcho = false,
    onPromptDecision,
    onRanges,
    replyElements,
  }: CleanOutboundTextOptions = {},
) {
  const active = currentPromptSources()
  const sources = promptSources ?? [
    ...(active?.system.values() || []),
    active?.context || '',
    ...(active?.memory || []),
  ]
  const raw = String(text || '')

  const mediaCuts = fakeMediaActionRanges(raw)

  const toolRanges = toolTextRanges(raw, { ownerPrivate })
  const contextRanges = contextInjectionRanges(raw)

  const silence = silenceMarkRanges(raw)
  const stateRanges = stateTagRanges(raw)

  const recordRanges = [...chatRecordRanges(raw), ...memoryTranscriptRanges(raw)]
  const memoRanges = memoLeakRanges(raw)

  const acpRanges = acpLeakRanges(raw)

  const imageRanges = imageHandleRanges(raw)
  const markupCuts = outboundMarkupRanges(raw, toolRanges, replyElements)
  const noiseCount =
    toolRanges.length +
    contextRanges.length +
    markupCuts.length +
    acpRanges.length +
    imageRanges.length
  const tools = [
    ...toolRanges,
    ...contextRanges,
    ...silence,
    ...stateRanges,
    ...recordRanges,
    ...memoRanges,
    ...acpRanges,
    ...imageRanges,
  ].sort((a, b) => a.start - b.start || b.end - a.end)
  const baseRanges = mergeRanges([...tools, ...markupCuts, ...mediaCuts])
  const toolClean = withoutToolRanges(raw, baseRanges)
  const prompts = (
    allowPromptEcho
      ? []
      : promptTextRanges(
          promptMatchText(toolClean),
          fingerprint || promptFingerprint(sources, userText ?? active?.userText ?? ''),
        )
  ).sort((a, b) => a.start - b.start || b.end - a.end)
  const promptClean = withoutToolRanges(toolClean, prompts)

  const removePrompts = prompts.length && (!ownerPrivate || isSilence(visibleContent(promptClean)))
  onPromptDecision?.(Boolean(ownerPrivate && prompts.length && !removePrompts))
  let ranges = baseRanges
  if (removePrompts) {
    const offsets = []
    let r = 0
    for (let i = 0; i < raw.length; i++) {
      while (r < baseRanges.length && baseRanges[r].end <= i) r++
      if (r < baseRanges.length && baseRanges[r].start <= i) continue
      offsets.push(i)
    }
    ranges = mergeRanges([
      ...baseRanges,
      ...prompts.map((p) => ({ start: offsets[p.start], end: offsets[p.end - 1] + 1 })),
    ])
  }
  let clean = withoutToolRanges(raw, ranges)

  const fakeMediaOnly =
    mediaCuts.length > 0 && isSilence(visibleContent(withoutToolRanges(raw, mediaCuts)))
  if ((noiseCount > 0 || removePrompts || fakeMediaOnly) && isSilence(visibleContent(clean))) {
    warn?.(
      removePrompts
        ? '模型输出整段都是提示词复读，已拦下并按沉默处理'
        : fakeMediaOnly
          ? '模型输出整段都是假媒体动作，已拦下并按沉默处理'
          : '模型输出整段都是工具调用文字，已拦下并按沉默处理',
    )
    clean = ''
  }
  onRanges?.(ranges)

  return stripMarkers(clean)
}

export const MAX_OUTBOUND_CHARS = 1500

const isElementPart = (part) => Boolean(part?.attrs) && !part.data
const partText = (part) =>
  String((isElementPart(part) ? part.attrs.content : part.data?.text) ?? '')
const withPartText = (part, text) =>
  isElementPart(part)
    ? { ...part, attrs: { ...part.attrs, content: text } }
    : { ...part, data: { ...part.data, text } }

export function capOutboundSegments(message, max = MAX_OUTBOUND_CHARS) {
  const total = message
    .filter((part) => part.type === 'text')
    .reduce((n, part) => n + partText(part).length, 0)
  if (total <= max) return { message, trimmed: false, total }
  let left = max
  const out = []
  for (const part of message) {
    if (part.type !== 'text') {
      out.push(part)
      continue
    }
    if (left <= 0) continue
    const keep = partText(part).slice(0, left)
    left -= keep.length
    if (keep) out.push(withPartText(part, keep))
  }
  if (!out.some((part) => part.type === 'text')) return { message: [], trimmed: true, total }
  return { message: out, trimmed: true, total }
}

export function cleanOutboundSegments(message, options) {
  if (!message.some((part) => part.type === 'text')) return message
  let raw = ''
  const spans = []
  let prevText = false
  for (const part of message) {
    if (part.type !== 'text') {
      prevText = false
      continue
    }
    if (raw && !prevText) raw += '\n'
    const begin = raw.length
    raw += partText(part)
    spans.push({ start: begin, end: raw.length })
    prevText = true
  }
  let ranges
  const clean = cleanOutboundText(raw, {
    ...options,
    onRanges: (value) => {
      ranges = value
    },
  })
  if (clean === raw) return message
  const result = []
  let spanIndex = 0
  for (const part of message) {
    if (part.type !== 'text') {
      result.push(part)
      continue
    }
    const span = spans[spanIndex++]
    const value = clean ? withoutToolRanges(raw, ranges, span.start, span.end) : ''
    if (value) result.push(withPartText(part, value))
  }
  return result.some((part) =>
    part.type === 'text' ? partText(part).trim() : !['reply', 'quote', 'at'].includes(part.type),
  )
    ? result
    : []
}
