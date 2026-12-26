import { targetText as text, conversation, validTarget, type ChannelSelection } from './targets.ts'

export type Subject = {
  adapterId?: string
  platform?: string
  selfId?: string
  channelId?: string
  guildId?: string
  type?: string
  userId?: string
  authority?: number
}
export type Test = (subject: Subject) => boolean | undefined
const record = (v: any) => v && typeof v === 'object' && !Array.isArray(v)
const negate = (result: ReturnType<Test>) => result === undefined ? undefined : !result

export function compileCondition(rule: unknown, known?: ReadonlySet<string>): Test {
  let count = 0
  function invalid(): never {
    throw Error('过滤条件无效，请检查条件和账号引用。')
  }
  function compile(node: any, depth: number): Test {
    if (!record(node) || ++count > 256 || depth > 16) invalid()
    const keys = Object.keys(node)
    if (keys.length === 1 && keys[0] === 'not') {
      const test = compile(node.not, depth + 1)
      return s => negate(test(s))
    }
    if (keys.length === 1 && ['any', 'all'].includes(keys[0])) {
      const any = keys[0] === 'any'
      const children = node[keys[0]]
      if (!Array.isArray(children) || !children.length || children.length > 256) invalid()
      const tests: Test[] = children.map(child => compile(child, depth + 1))
      return s => {
        let unknown = false
        for (const test of tests) {
          const result = test(s)
          if (result === any) return any
          if (result === undefined) unknown = true
        }
        return unknown ? undefined : !any
      }
    }
    const { field, op, value } = node
    if (keys.length !== 3 || !text(field) || !['eq', 'neq', 'in', 'notIn', 'gte', 'lte'].includes(op)) invalid()
    const ordered = op === 'gte' || op === 'lte'
    if (ordered && field !== 'authority') invalid()
    const options = op === 'in' || op === 'notIn' ? value : [value]
    if (!Array.isArray(options) || !options.length || options.length > 512) invalid()
    const matchers: Test[] = options.map(v => {
      if (field === 'bot' || field === 'channel') {
        if (!validTarget(field, v) || (known && !known.has(v.adapterId))) invalid()
        const channel = field === 'channel'
        const ref = v as Partial<ChannelSelection>
        return s => {
          if (!s.adapterId || !s.platform || !s.selfId) return undefined
          if (s.adapterId === v.adapterId && (s.platform !== v.platform || s.selfId !== v.selfId)) return undefined
          if (channel && (!s.type || !s.channelId || (ref.guildId && !s.guildId))) return undefined
          return s.adapterId === v.adapterId && s.platform === v.platform && s.selfId === v.selfId &&
            (!channel || s.type === ref.type && s.channelId === ref.channelId && (!ref.guildId || s.guildId === ref.guildId))
        }
      }
      if (field === 'authority') {
        if (!Number.isInteger(v) || v < 0 || v > 5) invalid()
        return s => s.authority === undefined ? undefined :
          op === 'gte' ? s.authority >= v : op === 'lte' ? s.authority <= v : s.authority === v
      }
      if (field !== 'platform' && field !== 'userId' && field !== 'type') invalid()
      if (!text(v) || field === 'type' && !conversation(v)) invalid()
      return s => s[field] === undefined ? undefined : s[field] === v
    })
    return s => {
      let result: boolean | undefined = false
      for (const test of matchers) {
        const hit = test(s)
        if (hit) { result = true; break }
        if (hit === undefined) result = undefined
      }
      return op === 'neq' || op === 'notIn' ? negate(result) : result
    }
  }
  return compile(rule, 0)
}
