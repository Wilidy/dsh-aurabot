import { fenceRanges } from './code-fences.ts'
import {
  type ToolTextRangesOptions,
  stripMarkdown,
  stripZeroWidth,
  FULLWIDTH,
  EXPLAIN_CONTEXT,
  PROTO_ATTRS,
  PROTO_NAMES,
} from './sanitize.ts'

export function codeRanges(raw) {
  const ranges = []
  const chars = String(raw).split('')
  for (const f of fenceRanges(raw)) {
    ranges.push({ ...f, fence: true })
    for (let i = f.start; i < f.end; i++) chars[i] = ' '
  }
  const masked = chars.join('')
  for (const m of masked.matchAll(/`[^`\n]+`/g)) {
    ranges.push({ start: m.index, end: m.index + m[0].length, fence: false })
  }

  const sorted = ranges.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged = []
  for (const r of sorted) {
    const prev = merged[merged.length - 1]
    if (prev && r.start <= prev.end) prev.end = Math.max(prev.end, r.end)
    else merged.push({ ...r })
  }
  return merged
}
export const insideCode = (code, start, end) => code.some((r) => start >= r.start && end <= r.end)

export function hasInvalidVoiceMarkup(text) {
  const raw = String(text || '')
  const code = codeRanges(raw)
  let masked = raw
  for (const r of [...code].sort((a, b) => b.start - a.start))
    masked = masked.slice(0, r.start) + ' '.repeat(r.end - r.start) + masked.slice(r.end)
  let open = false
  for (const [token] of masked.matchAll(/<\/?voice\b[^>]*(?:>|$)|\|\|\|/gi)) {
    if (token === '|||') {
      if (open) return true
    } else if (token === '<voice>' && !open) open = true
    else if (token === '</voice>' && open) open = false
    else return true
  }
  return open
}

// 冒号后只认一段 id 形状的调用编号，避免把带冒号的正常文字当成协议标签
const COLON_ID = /^[a-z0-9][a-z0-9_-]{2,63}$/i

export function toolTag(token) {
  let body = FULLWIDTH(stripZeroWidth(token)).slice(1).replace(/>$/, '').trim()
  if (!body) return null

  const closing =
    /^[|｜]*\s*\//.test(body) ||
    /^(?:(?:[|｜]\s*)+d\s*s\s*m\s*l(?=\s|[|｜]|$)\s*(?:[|｜]\s*)+)\s*\//i.test(body) ||
    /^antml\s*:\s*\//i.test(body)

  body = body.replace(/^[|｜]*\s*\/\s*/, '')
  const prefix = /^(?:(?:[|｜]\s*)+d\s*s\s*m\s*l(?=\s|[|｜]|$)\s*(?:[|｜]\s*)*|antml\s*:\s*)/i.exec(
    body,
  )
  const hadPrefix = Boolean(prefix)
  if (hadPrefix) body = body.slice(prefix[0].length)
  body = body.replace(/^[|｜]*\s*\/\s*/, '').replace(/\/\s*$/, '')
  const compact = body.replace(/[\s\u3000]+/g, '')

  const boundary =
    /^(?:[|｜]+)?(tool(?:[▁_]*(?:calls?|outputs?|section))*)[▁_]*(begin|end)(?:[|｜]+)?$/i.exec(
      compact,
    )
  if (boundary)
    return {
      key: boundary[1].toLowerCase().replace(/[▁_]/g, ''),
      closing: boundary[2].toLowerCase() === 'end',
    }
  if (/^[|｜]*tool[▁_]*sep[|｜]*$/i.test(compact)) return { key: 'toolsep', closing: true }
  const bare = compact.replace(/^[|｜]+|[|｜]+$/g, '')

  if (/^(?:begin[\s_-]*of[\s_-]*thought|end[\s_-]*of[\s_-]*thought)$/i.test(bare))
    return { key: 'thinking', closing: /^end/i.test(bare) }
  if (/^think(?:ing)?$/i.test(bare)) return { key: 'thinking', closing }

  const eq = body.indexOf('=')
  const rawHead = FULLWIDTH(eq >= 0 ? body.slice(0, eq) : body)
  const colonAt = rawHead.indexOf(':')
  const colonHead = colonAt >= 0 ? rawHead.slice(0, colonAt).replace(/[\s\u3000_:-]+/g, '').toLowerCase() : ''
  const colonTail = colonAt >= 0 ? rawHead.slice(colonAt + 1).trim().split(/[\s\u3000]+/)[0] : ''
  const head = rawHead.replace(/[\s\u3000_:-]+/g, '').toLowerCase()
  for (const name of [...PROTO_NAMES].sort((a, b) => b.length - a.length)) {
    if (!head.startsWith(name)) continue
    const rest = head.slice(name.length)
    if (!rest || PROTO_ATTRS.test(rest)) return { key: name, closing }
    // 模型有时把调用编号用冒号直接粘在标签名后：<tool_call:6124c78e>、<arg_value:6124c78e>
    if (colonHead === name && COLON_ID.test(colonTail)) return { key: name, closing }
  }
  if (hadPrefix) return { key: 'protocol:' + compact.toLowerCase(), closing }
  return null
}

function balancedSpans(raw, maxLen) {
  const spans = []
  const stack = []
  let quote = ''
  let escaped = false
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (quote) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === quote) quote = ''
      else if (c === '\n' && quote === "'") quote = ''
      continue
    }
    if ((c === '"' || c === "'") && stack.length > 0) {
      quote = c
      continue
    }
    if (c === '{' || c === '[') {
      stack.push({ i, c })
      continue
    }
    if (c === '}' || c === ']') {
      const top = stack.pop()
      if (!top) continue
      if ((c === '}' && top.c !== '{') || (c === ']' && top.c !== '[')) {
        stack.length = 0
        continue
      }
      const span = { start: top.i, end: i + 1 }
      if (span.end - span.start <= maxLen) spans.push(span)
    }
  }
  return spans
}

function parseJsonLoose(text) {
  try {
    return JSON.parse(text)
  } catch (error) {}
  let t = String(text)
  t = t.replace(/'((?:[^'\\]|\\.)*)'/g, (m, inner) => JSON.stringify(inner.replace(/\\'/g, "'")))
  t = t
    .replace(/\bTrue\b/g, 'true')
    .replace(/\bFalse\b/g, 'false')
    .replace(/\bNone\b/g, 'null')
  t = t.replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
  try {
    return JSON.parse(t)
  } catch (error) {
    return null
  }
}

function isToolCallValue(v) {
  const toolName = (name) => typeof name === 'string' && /^[a-z][a-z0-9_.:-]*$/i.test(name)
  const isCall = (x) =>
    x &&
    typeof x === 'object' &&
    !Array.isArray(x) &&
    ((toolName(x.name) &&
      Object.hasOwn(x, 'arguments') &&
      Object.keys(x).every((k) => ['name', 'arguments', 'id', 'type'].includes(k))) ||
      (x.type === 'tool_use' && toolName(x.name) && Object.hasOwn(x, 'input')) ||
      (x.type === 'function' && isCall(x.function)) ||
      isCall(x.function_call) ||
      (x.functionCall && toolName(x.functionCall.name) && Object.hasOwn(x.functionCall, 'args')) ||
      (Array.isArray(x.tool_calls) && x.tool_calls.length && x.tool_calls.every(isCall)))
  return Boolean(isCall(v)) || Boolean(Array.isArray(v) && v.length && v.every(isCall))
}

function rangeExempt(range, { explain, code, ownerPrivate, raw }) {
  const inCode = insideCode(code, range.start, range.end)
  const fenceOnly = /^\s*```[\s\S]*```\s*$/.test(raw)
  if (range.kind === 'tag') {
    if (inCode && (explain || (ownerPrivate && !fenceOnly))) return true

    if (!range.paired && explain && !inCode) return true
    return false
  }
  if (range.kind === 'json')
    return inCode ? explain || (ownerPrivate && !fenceOnly) : explain && ownerPrivate
  if (range.kind === 'generic') return inCode && (explain || ownerPrivate)
  if (range.kind === 'thinking') return inCode
  return false
}

function thinkingTextRanges(raw) {
  const found = []
  const add = (start, end) => {
    if (end > start) found.push({ start, end, kind: 'thinking', paired: true })
  }

  for (const m of raw.matchAll(
    /(?:【|\[)\s*(?:思考|分析|推理|内心|思路|thinking|analysis|reasoning)\s*(?:】|\])[\s\S]*?(?:【|\[)\s*\/\s*(?:思考|分析|推理|内心|思路|thinking|analysis|reasoning)\s*(?:】|\])/gi,
  ))
    add(m.index, m.index + m[0].length)

  for (const m of raw.matchAll(/[（(]\s*(?:思考|分析|推理|内心活动)\s*[：:][\s\S]{0,2000}?[）)]/g))
    add(m.index, m.index + m[0].length)

  for (const m of raw.matchAll(
    /(^|\n)([ \t]*(?:\*\*)?(?:思考过程|分析过程|推理过程|思考|分析|推理|内心活动|内心|思路|回复策略|回答策略|意图分析|用户意图)\s*[：:][^\n]*)(?=\n|$)/g,
  )) {
    const line = m[2]
    if (/(?:用户|对方|她|他|我|需要|先|然后|回复|回答|意图|情绪|场景|判断|想)/.test(line))
      add(m.index + m[1].length, m.index + m[0].length)
  }

  const final = /(?:^|\n)[ \t]*(?:最终回答|最终回复|最终答复|回复用户|答复)\s*[：:][ \t]*/i.exec(
    raw,
  )
  if (final && final.index > 0) {
    const prefix = raw.slice(0, final.index)
    if (/(?:用户|对方|提问者|需要|让我|首先|接下来|分析|判断|回复|回答)/.test(prefix))
      add(0, final.index + final[0].length)
  }

  const meta =
    /^\s*(?:用户|对方|提问者)(?:说|问|想|希望|要求)[\s\S]{0,300}?(?:。|！|？)\s*\n\s*\n/.exec(raw)
  if (meta) add(0, meta[0].length)

  return found
}

export function toolTextRanges(raw, { ownerPrivate = false }: ToolTextRangesOptions = {}) {
  const found = []

  const stack = []
  for (const match of raw.matchAll(/[<＜][^<>＜＞]*(?:[>＞]|(?=[<＜])|$)/g)) {
    const tag = toolTag(match[0])
    if (!tag) continue
    const range = {
      start: match.index,
      end: match.index + match[0].length,
      kind: 'tag',
      paired: false,
    }
    found.push(range)
    if (tag.closing) {
      let hit = -1
      for (let i = stack.length - 1; i >= 0; i--)
        if (stack[i].key === tag.key) {
          hit = i
          break
        }
      if (hit !== -1) {
        found.push({ start: stack[hit].start, end: range.end, kind: 'tag', paired: true })
        stack.splice(hit)
      }
    } else if (/[>＞]$/.test(match[0]) && !/[\/／]\s*[>＞]$/.test(match[0])) {
      stack.push({ key: tag.key, start: range.start })
    }
  }
  for (const open of stack)
    if (open.key === 'thinking')
      found.push({ start: open.start, end: raw.length, kind: 'tag', paired: true })

  const budget = { chars: 300_000, parses: 400 }
  const parsed = []
  for (const span of balancedSpans(raw, 8000).sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (parsed.some((r) => span.start >= r.start && span.end <= r.end)) continue
    const slice = raw.slice(span.start, span.end)
    if (!/(?:name|arguments|tool_use|function_call|functionCall|tool_calls|input)/.test(slice))
      continue
    if (budget.chars < slice.length || budget.parses <= 0) break
    budget.chars -= slice.length
    budget.parses--
    if (!isToolCallValue(parseJsonLoose(slice))) continue
    found.push({ start: span.start, end: span.end, kind: 'json', paired: true })
    parsed.push(span)
  }

  const invocation = stripMarkdown(raw)
    .replace(/<\/?(?:voice|reply|at)\b[^>]*>/gi, '')
    .replace(/\|\|\|/g, '')
    .trim()
    .replace(/^[「“"']+|[」”"']+$/g, '')
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  const call = /^调用工具\s*[a-z][a-z0-9_.:-]*\s*\(/i.exec(invocation)
  if (call) {
    let depth = 1,
      quote = '',
      escaped = false
    for (let i = call[0].length; i < invocation.length; i++) {
      const c = invocation[i]
      if (quote) {
        if (escaped) escaped = false
        else if (c === '\\') escaped = true
        else if (c === quote) quote = ''
      } else if (c === '"' || c === "'") quote = c
      else if (c === '(') depth++
      else if (c === ')' && --depth === 0) {
        if (/^[。.!！]?$/.test(invocation.slice(i + 1).trim()))
          found.push({ start: 0, end: raw.length, kind: 'natural', paired: true })
        break
      }
    }
  }

  for (const match of raw.matchAll(
    /[<＜]\s*[\/／]?\s*(?:tool|function|invoke|param(?:eter)?|antml|dsml|arguments?|call|outputs?|results?|observations?|qq|bili|qzone|song|pet|memory|mood|sticker|diary|video|voice|contact|profile|purpose|speak|draw|image|send|get|set)[_:\s]+[a-z0-9_]+["＂]?\s*[>＞]/gi,
  )) {
    if (toolTag(match[0])) continue
    found.push({
      start: match.index,
      end: match.index + match[0].length,
      kind: 'generic',
      paired: false,
    })
  }

  found.push(...thinkingTextRanges(raw))

  const explain = EXPLAIN_CONTEXT.test(raw)
  const code = codeRanges(raw)
  const ranges = found
    .filter((range) => !rangeExempt(range, { explain, code, ownerPrivate, raw }))
    .map(({ start, end }) => ({ start, end }))

  for (const m of raw.matchAll(/```[a-z0-9_-]*\s*\n?([\s\S]*?)```/gi)) {
    const start = m.index + m[0].indexOf(m[1])
    if (
      ranges.some((r) => r.start >= start && r.end <= start + m[1].length) &&
      !withoutToolRanges(
        raw,
        ranges.sort((a, b) => a.start - b.start || b.end - a.end),
        start,
        start + m[1].length,
      ).trim()
    )
      ranges.push({ start: m.index, end: m.index + m[0].length })
  }
  return ranges.sort((a, b) => a.start - b.start || b.end - a.end)
}

export function withoutToolRanges(raw, ranges, start = 0, end = raw.length) {
  let clean = '',
    last = start
  for (const range of ranges) {
    if (range.end <= last) continue
    if (range.start >= end) break
    if (range.start > last) clean += raw.slice(last, range.start)
    last = Math.min(end, range.end)
  }
  return clean + raw.slice(last, end)
}

export function mergeRanges(ranges) {
  const out = []
  for (const r of [...ranges].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = out[out.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else out.push({ start: r.start, end: r.end })
  }
  return out
}
