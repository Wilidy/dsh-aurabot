export type PluginFilterField =
  | 'isDirect'
  | 'userId'
  | 'guildId'
  | 'channelId'
  | 'selfId'
  | 'platform'
  | 'authority'

export type PluginFilterOp = 'eq' | 'neq' | 'in' | 'notIn' | 'gte' | 'lte' | 'contains'

export interface PluginFilterRule {
  field: PluginFilterField
  op: PluginFilterOp
  value: string | boolean | number | string[]
}

export interface PluginFilterGroup {
  mode: 'and' | 'or'
  rules: PluginFilterRule[]
}

export interface PluginFilterConfig {
  prompt?: string
  expression?: string
  mode?: 'and' | 'or'
  groups?: PluginFilterGroup[]
}

type FilterToken =
  | { type: 'ident'; value: string }
  | { type: 'string'; value: string }
  | { type: 'number'; value: number }
  | { type: 'op'; value: string }
  | { type: 'punct'; value: string }

type FilterNode =
  | { kind: 'literal'; value: string | number | boolean }
  | { kind: 'array'; items: FilterNode[] }
  | { kind: 'field'; field: PluginFilterField }
  | { kind: 'unary'; op: '!'; arg: FilterNode }
  | { kind: 'binary'; op: string; left: FilterNode; right: FilterNode }
  | { kind: 'call'; target: FilterNode; method: string; arg: FilterNode }

const VALID_FIELDS = new Set<PluginFilterField>([
  'isDirect',
  'userId',
  'guildId',
  'channelId',
  'selfId',
  'platform',
  'authority',
])

const ALLOWED_METHODS = new Set(['includes', 'startsWith', 'endsWith'])
const VALID_OPS = new Set<PluginFilterOp>(['eq', 'neq', 'in', 'notIn', 'gte', 'lte', 'contains'])
const AST_CACHE = new Map<string, FilterNode>()

export function extractFilterExpression(raw: string): string {
  let text = String(raw ?? '').trim()
  const fence = text.match(/```(?:[a-zA-Z0-9_-]+)?\s*([\s\S]*?)```/)
  if (fence && fence[1]) text = fence[1].trim()
  text = text.replace(/^return\s+/i, '').trim()
  if (/^if\s*\(/.test(text)) {
    const start = text.indexOf('(')
    let depth = 0
    let quote = ''
    let escaped = false
    let end = -1
    for (let idx = start; idx < text.length; idx++) {
      const ch = text[idx]
      if (quote) {
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === quote) {
          quote = ''
        }
        continue
      }
      if (ch === "'" || ch === '"') {
        quote = ch
      } else if (ch === '(') {
        depth++
      } else if (ch === ')') {
        depth--
        if (depth === 0) {
          end = idx
          break
        }
      }
    }
    if (end > start) text = text.slice(start + 1, end).trim()
  }
  text = text.replace(/;+\s*$/, '').trim()
  return text
}

function tokenizeFilter(input: string): FilterToken[] {
  const tokens: FilterToken[] = []
  let idx = 0
  while (idx < input.length) {
    const ch = input[idx]
    if (/\s/.test(ch)) {
      idx++
      continue
    }
    const three = input.slice(idx, idx + 3)
    if (three === '===' || three === '!==') {
      tokens.push({ type: 'op', value: three })
      idx += 3
      continue
    }
    const two = input.slice(idx, idx + 2)
    if (
      two === '&&' ||
      two === '||' ||
      two === '==' ||
      two === '!=' ||
      two === '>=' ||
      two === '<='
    ) {
      tokens.push({ type: 'op', value: two })
      idx += 2
      continue
    }
    if (ch === '!' || ch === '>' || ch === '<') {
      tokens.push({ type: 'op', value: ch })
      idx++
      continue
    }
    if (ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === ',' || ch === '.') {
      tokens.push({ type: 'punct', value: ch })
      idx++
      continue
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      idx++
      let out = ''
      let closed = false
      while (idx < input.length) {
        const cur = input[idx++]
        if (cur === '\\' && idx < input.length) {
          const esc = input[idx++]
          if (esc === 'n') out += '\n'
          else if (esc === 'r') out += '\r'
          else if (esc === 't') out += '\t'
          else out += esc
        } else if (cur === quote) {
          closed = true
          break
        } else {
          out += cur
        }
      }
      if (!closed) throw new Error('字符串字面量缺少闭合引号')
      tokens.push({ type: 'string', value: out })
      continue
    }
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(input[idx + 1] || ''))) {
      let end = idx + (ch === '-' ? 1 : 0)
      while (end < input.length && /[0-9.]/.test(input[end])) end++
      const num = Number(input.slice(idx, end))
      if (!Number.isFinite(num)) throw new Error('无效数字字面量')
      tokens.push({ type: 'number', value: num })
      idx = end
      continue
    }
    if (/[a-zA-Z_$]/.test(ch)) {
      let end = idx + 1
      while (end < input.length && /[a-zA-Z0-9_$]/.test(input[end])) end++
      tokens.push({ type: 'ident', value: input.slice(idx, end) })
      idx = end
      continue
    }
    throw new Error(`过滤表达式包含不支持的字符：${ch}`)
  }
  return tokens
}

export function parseFilterExpression(raw: string): FilterNode {
  const cleaned = extractFilterExpression(raw)
  if (!cleaned) throw new Error('过滤表达式不能为空')
  if (cleaned.length > 2000) throw new Error('过滤表达式过长')
  const cached = AST_CACHE.get(cleaned)
  if (cached) return cached
  const tokens = tokenizeFilter(cleaned)
  if (!tokens.length) throw new Error('过滤表达式不能为空')
  let pos = 0
  let nodes = 0
  const bump = <T extends FilterNode>(node: T): T => {
    nodes++
    if (nodes > 256) throw new Error('过滤表达式过于复杂')
    return node
  }
  const peek = () => tokens[pos]
  const next = () => tokens[pos++]
  const expectPunct = (val: string) => {
    const tok = next()
    if (!tok || tok.type !== 'punct' || tok.value !== val) {
      throw new Error(`语法错误：缺少 ${val}`)
    }
  }

  const parseOr = (): FilterNode => {
    let left = parseAnd()
    while (peek()?.type === 'op' && peek()?.value === '||') {
      next()
      left = bump({ kind: 'binary', op: '||', left, right: parseAnd() })
    }
    return left
  }

  const parseAnd = (): FilterNode => {
    let left = parseEquality()
    while (peek()?.type === 'op' && peek()?.value === '&&') {
      next()
      left = bump({ kind: 'binary', op: '&&', left, right: parseEquality() })
    }
    return left
  }

  const parseEquality = (): FilterNode => {
    let left = parseComparison()
    while (
      peek()?.type === 'op' &&
      ['===', '!==', '==', '!='].includes(String(peek()?.value || ''))
    ) {
      const op = String(next().value)
      left = bump({ kind: 'binary', op, left, right: parseComparison() })
    }
    return left
  }

  const parseComparison = (): FilterNode => {
    let left = parseUnary()
    while (peek()?.type === 'op' && ['>=', '<=', '>', '<'].includes(String(peek()?.value || ''))) {
      const op = String(next().value)
      left = bump({ kind: 'binary', op, left, right: parseUnary() })
    }
    return left
  }

  const parseUnary = (): FilterNode => {
    if (peek()?.type === 'op' && peek()?.value === '!') {
      next()
      return bump({ kind: 'unary', op: '!', arg: parseUnary() })
    }
    return parsePostfix()
  }

  const parsePostfix = (): FilterNode => {
    let node = parsePrimary()
    while (peek()?.type === 'punct' && peek()?.value === '.') {
      next()
      const member = next()
      if (!member || member.type !== 'ident' || !ALLOWED_METHODS.has(member.value)) {
        throw new Error(`不支持的方法调用：${member ? String(member.value) : ''}`)
      }
      expectPunct('(')
      const arg = parseOr()
      expectPunct(')')
      node = bump({ kind: 'call', target: node, method: member.value, arg })
    }
    return node
  }

  const parsePrimary = (): FilterNode => {
    const tok = peek()
    if (!tok) throw new Error('过滤表达式意外结束')
    if (tok.type === 'punct' && tok.value === '(') {
      next()
      const inner = parseOr()
      expectPunct(')')
      return inner
    }
    if (tok.type === 'punct' && tok.value === '[') {
      next()
      const items: FilterNode[] = []
      if (!(peek()?.type === 'punct' && peek()?.value === ']')) {
        while (true) {
          const item = parsePrimary()
          if (item.kind !== 'literal') throw new Error('数组内仅允许字符串、数字或布尔常量')
          items.push(item)
          if (peek()?.type === 'punct' && peek()?.value === ',') {
            next()
            if (peek()?.type === 'punct' && peek()?.value === ']') break
          } else {
            break
          }
        }
      }
      expectPunct(']')
      return bump({ kind: 'array', items })
    }
    if (tok.type === 'string') {
      next()
      return bump({ kind: 'literal', value: tok.value })
    }
    if (tok.type === 'number') {
      next()
      return bump({ kind: 'literal', value: tok.value })
    }
    if (tok.type === 'ident') {
      next()
      if (tok.value === 'true') return bump({ kind: 'literal', value: true })
      if (tok.value === 'false') return bump({ kind: 'literal', value: false })
      if (tok.value === 'session') {
        expectPunct('.')
        const fieldTok = next()
        if (!fieldTok || fieldTok.type !== 'ident' || !VALID_FIELDS.has(fieldTok.value as any)) {
          throw new Error(`不支持的 session 字段：${fieldTok ? String(fieldTok.value) : ''}`)
        }
        return bump({ kind: 'field', field: fieldTok.value as PluginFilterField })
      }
      if (VALID_FIELDS.has(tok.value as PluginFilterField)) {
        return bump({ kind: 'field', field: tok.value as PluginFilterField })
      }
      throw new Error(`不支持的标识符：${tok.value}`)
    }
    throw new Error(`过滤表达式语法错误：${String(tok.value)}`)
  }

  const ast = parseOr()
  if (pos < tokens.length) {
    throw new Error(`过滤表达式存在多余内容：${String(tokens[pos].value)}`)
  }
  if (AST_CACHE.size > 200) AST_CACHE.clear()
  AST_CACHE.set(cleaned, ast)
  return ast
}

export function validateFilterExpression(
  raw: string,
): { ok: true; expression: string } | { ok: false; error: string } {
  try {
    const expression = extractFilterExpression(raw)
    parseFilterExpression(expression)
    return { ok: true, expression }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function equalValues(left: unknown, right: unknown): boolean {
  if (typeof left === 'boolean' || typeof right === 'boolean') {
    return Boolean(left) === Boolean(right)
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return left === right
  }
  return String(left ?? '') === String(right ?? '')
}

function evaluateNode(node: FilterNode, session: unknown): unknown {
  switch (node.kind) {
    case 'literal':
      return node.value
    case 'array':
      return node.items.map((item) => evaluateNode(item, session))
    case 'field':
      return extractField(session, node.field)
    case 'unary':
      return !Boolean(evaluateNode(node.arg, session))
    case 'binary': {
      if (node.op === '&&') {
        return (
          Boolean(evaluateNode(node.left, session)) && Boolean(evaluateNode(node.right, session))
        )
      }
      if (node.op === '||') {
        return (
          Boolean(evaluateNode(node.left, session)) || Boolean(evaluateNode(node.right, session))
        )
      }
      const left = evaluateNode(node.left, session)
      const right = evaluateNode(node.right, session)
      if (node.op === '===' || node.op === '==') return equalValues(left, right)
      if (node.op === '!==' || node.op === '!=') return !equalValues(left, right)
      const cmp = compareOrdered(left as string | number, right as string | number)
      if (node.op === '>=') return cmp >= 0
      if (node.op === '<=') return cmp <= 0
      if (node.op === '>') return cmp > 0
      if (node.op === '<') return cmp < 0
      return false
    }
    case 'call': {
      const target = evaluateNode(node.target, session)
      const arg = evaluateNode(node.arg, session)
      if (node.method === 'includes') {
        if (Array.isArray(target)) return target.some((item) => equalValues(item, arg))
        return String(target ?? '').includes(String(arg ?? ''))
      }
      if (node.method === 'startsWith') return String(target ?? '').startsWith(String(arg ?? ''))
      if (node.method === 'endsWith') return String(target ?? '').endsWith(String(arg ?? ''))
      return false
    }
  }
}

export function evalFilterExpression(expression: string, session: unknown): boolean {
  const ast = parseFilterExpression(expression)
  return Boolean(evaluateNode(ast, session))
}

function listOf(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value.map((v) => String(v ?? ''))
    : String(value ?? '').split(/[\s,，;；]+/)
  return [...new Set(raw.map((s) => s.trim()).filter(Boolean))]
}

function normalizeRule(raw: unknown): PluginFilterRule | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const field = String(r.field ?? '') as PluginFilterField
  if (!VALID_FIELDS.has(field)) return null
  let op = String(r.op ?? 'eq') as PluginFilterOp
  if (!VALID_OPS.has(op)) op = 'eq'
  if (field === 'isDirect') {
    const boolOp: PluginFilterOp = op === 'neq' ? 'neq' : 'eq'
    const boolVal =
      typeof r.value === 'boolean'
        ? r.value
        : String(r.value ?? '')
            .trim()
            .toLowerCase() === 'true'
    return { field, op: boolOp, value: boolVal }
  }
  if (field === 'authority') {
    const allowedOp: PluginFilterOp = ['eq', 'neq', 'gte', 'lte', 'in', 'notIn'].includes(op)
      ? op
      : 'eq'
    if (allowedOp === 'in' || allowedOp === 'notIn') {
      const list = listOf(r.value)
        .map((item) => Number(item))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 5)
        .map((n) => String(n))
      return { field, op: allowedOp, value: [...new Set(list)] }
    }
    const n = Number(r.value)
    const level = Number.isFinite(n) ? Math.max(0, Math.min(5, Math.round(n))) : 1
    return { field, op: allowedOp, value: level }
  }
  if (op === 'in' || op === 'notIn') {
    return { field, op, value: listOf(r.value) }
  }
  return { field, op, value: String(r.value ?? '').trim() }
}

export function normalizePluginFilter(raw: unknown): PluginFilterConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim() : ''
  const rawExpr = typeof obj.expression === 'string' ? extractFilterExpression(obj.expression) : ''
  let expression = ''
  if (rawExpr) {
    const checked = validateFilterExpression(rawExpr)
    if (checked.ok) expression = checked.expression
  }
  const mode: 'and' | 'or' = obj.mode === 'or' ? 'or' : 'and'
  const rawGroups = Array.isArray(obj.groups) ? obj.groups : []
  const groups: PluginFilterGroup[] = []
  for (const item of rawGroups) {
    if (!item || typeof item !== 'object') continue
    const g = item as Record<string, unknown>
    const groupMode: 'and' | 'or' = g.mode === 'or' ? 'or' : 'and'
    const rules = (Array.isArray(g.rules) ? g.rules : [])
      .map(normalizeRule)
      .filter((r): r is PluginFilterRule => Boolean(r))
    if (rules.length) groups.push({ mode: groupMode, rules })
  }
  if (expression) {
    return {
      ...(prompt ? { prompt } : {}),
      expression,
      ...(groups.length ? { mode, groups } : {}),
    }
  }
  if (groups.length) return { ...(prompt ? { prompt } : {}), mode, groups }
  return undefined
}

export function normalizePluginFilters(raw: unknown): Record<string, PluginFilterConfig> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, PluginFilterConfig> = {}
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const id = String(key || '').trim()
    if (!id) continue
    const normalized = normalizePluginFilter(val)
    if (normalized) out[id] = normalized
  }
  return out
}

function extractField(session: any, field: PluginFilterField): string | boolean | number {
  const isDirect = Boolean(session?.isDirect ?? session?.isPrivate ?? session?.type === 'private')
  switch (field) {
    case 'isDirect':
      return isDirect
    case 'userId':
      return String(session?.userId ?? session?.author?.id ?? session?.event?.user?.id ?? '')
    case 'guildId':
      return String(
        session?.guildId ??
          session?.event?.guild?.id ??
          (isDirect ? '' : (session?.channelId ?? '')),
      )
    case 'channelId':
      return String(session?.channelId ?? session?.event?.channel?.id ?? '')
    case 'selfId':
      return String(session?.selfId ?? session?.bot?.selfId ?? session?.bot?.id ?? '')
    case 'platform':
      return String(session?.platform ?? session?.bot?.platform ?? '')
    case 'authority': {
      const n = Number(session?.authority)
      return Number.isFinite(n) ? n : 1
    }
  }
}

function compareOrdered(actual: string | number, target: string | number): number {
  const aStr = String(actual).trim()
  const bStr = String(target).trim()
  if (/^-?\d+(?:\.\d+)?$/.test(aStr) && /^-?\d+(?:\.\d+)?$/.test(bStr)) {
    const diff = Number(aStr) - Number(bStr)
    return diff === 0 ? 0 : diff < 0 ? -1 : 1
  }
  return aStr.localeCompare(bStr)
}

function matchesRule(rule: PluginFilterRule, session: any): boolean {
  const actual = extractField(session, rule.field)
  if (rule.field === 'isDirect') {
    const want = Boolean(rule.value)
    return rule.op === 'neq' ? Boolean(actual) !== want : Boolean(actual) === want
  }
  if (rule.op === 'in' || rule.op === 'notIn') {
    const list = listOf(rule.value)
    const hit = list.includes(String(actual))
    return rule.op === 'in' ? hit : !hit
  }
  if (rule.op === 'contains') {
    const needle = String(rule.value ?? '').trim()
    return needle ? String(actual).includes(needle) : true
  }
  if (rule.op === 'gte') return compareOrdered(actual as string | number, rule.value as any) >= 0
  if (rule.op === 'lte') return compareOrdered(actual as string | number, rule.value as any) <= 0
  const eq = String(actual) === String(rule.value ?? '').trim()
  return rule.op === 'neq' ? !eq : eq
}

export function supportsPluginFilter(builtin: boolean, filter?: boolean) {
  return filter ?? !builtin
}

export function matchesPluginFilter(
  config: PluginFilterConfig | undefined,
  session: unknown,
): boolean {
  if (!config) return true
  if (typeof config.expression === 'string' && config.expression.trim()) {
    try {
      return evalFilterExpression(config.expression, session)
    } catch {
      return true
    }
  }
  if (!Array.isArray(config.groups) || !config.groups.length) return true
  const activeGroups = config.groups.filter((g) => Array.isArray(g.rules) && g.rules.length > 0)
  if (!activeGroups.length) return true
  const checkGroup = (group: PluginFilterGroup) =>
    group.mode === 'or'
      ? group.rules.some((rule) => matchesRule(rule, session))
      : group.rules.every((rule) => matchesRule(rule, session))
  return config.mode === 'or' ? activeGroups.some(checkGroup) : activeGroups.every(checkGroup)
}
