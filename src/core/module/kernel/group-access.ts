import { renderTarget, replyActors } from '../context/execution.ts'
import { targetOfRoom } from '../../bot/room.ts'
import { targetText as text, conversation } from '../../config/shape/targets.ts'
import { compileCondition, type Subject, type Test } from '../../config/shape/condition.ts'
import type { groupState } from './groups.ts'

export { compileCondition } from '../../config/shape/condition.ts'

type State = ReturnType<typeof groupState>
type Source = {
  state: () => State
  config: () => any
  isAdapter?: (id: string) => boolean
  instanceOf: (platform: string, id: string) => string | undefined
  bot: (platform: string, id: string) => { selfId?: string } | undefined
}

function subjectOf(input: any, source: Source) {
  const data = input?.session ?? input
  const event = data?.payload ?? data
  const chat = input?.chat
  const target = input?.target ?? data?.target ?? event?.target ?? targetOfRoom(input?.chatId ?? chat?.chatId)
  const bot = data?.bot ?? input?.bot ?? (data?.platform && data?.selfId && data?.id ? data : undefined)
  const platform = target?.platform ?? data?.platform ?? bot?.platform
  const botId = target?.botId ?? data?.botId ?? bot?.id
  const key = platform && botId ? source.instanceOf(platform, botId) : undefined
  const current = platform && botId ? source.bot(platform, botId) : undefined
  const type = target?.type ?? event?.type ?? chat?.kind
  const id = target?.id ?? event?.channelId ?? chat?.channelId
  const origin = renderTarget()
  const from = origin?.target as typeof target
  const same = target && from && from.platform === platform && from.botId === botId &&
    from.type === type && from.id === id
  const user = event?.userId ?? data?.userId ?? chat?.userId ?? (same ? origin.userId : undefined) ?? (type === 'private' ? id : undefined)
  const selfId = current?.selfId ?? bot?.selfId ?? data?.selfId ?? input?.selfId
  const authority = data?.authority ?? (same ? origin.authority : undefined)
  const subject: Subject = {
    adapterId: key ? source.state().placement.get(key)?.uuid : undefined,
    platform: text(platform) ? platform : undefined,
    selfId: text(selfId) ? selfId : undefined,
    type: conversation(type) ? type : undefined,
    channelId: text(id) ? id : undefined,
    guildId: event?.guildId ?? chat?.guildId ?? replyActors(target)?.guildId ??
      (same && text(origin.guildId) ? origin.guildId : undefined),
    userId: text(user) ? user : undefined,
    authority: Number.isInteger(authority) ? authority : undefined,
  }
  return { subject, key, target }
}

export function createGroupAccess(source: Source) {
  let cached: { state: State; config: unknown; rules: Map<string, Test[]>; names: Map<Test, string>; errors: Map<string, string> }
  const adapters = (state: State) => source.isAdapter
    ? new Set([...state.placement.values()].filter(row => source.isAdapter!(row.id)).map(row => row.uuid))
    : state.identities

  function policies() {
    const state = source.state()
    const config = source.config()
    if (cached?.state === state && cached?.config === config) return cached
    const rules = new Map<string, Test[]>()
    const errors = new Map<string, string>()
    const names = new Map<Test, string>()
    const master = config.modules?.filter
    if (master?.enabled && !master.removed) {
      const known = adapters(state)
      const settings = config.ext?.filter
      const rows = new Map<string, any>()
      if (Array.isArray(settings?.instances)) {
        for (const row of settings.instances) {
          const id = String(row?.id ?? row?.name ?? '').trim()
          if (!id || rows.has(id)) {
            errors.set('filter', '过滤器实例标识缺失或重复，请检查实例映射。')
            rules.set('', [() => false])
          } else rows.set(id, row)
        }
      }
      const expected = [...rows].filter(([, row]) => row.enabled !== false).map(([id]) => 'filter@' + id)
      if (!master.baseDisabled && master.baseEnabled !== false) expected.push('filter')
      for (const key of expected) {
        if (state.filters.has(key)) continue
        errors.set(key, '找不到过滤器所属分组，请检查实例映射。')
        rules.set('', [() => false])
      }
      for (const [key, location] of state.filters) {
        if (state.blocked.has(key)) continue
        const row = key === 'filter' ? undefined : rows.get(key.slice('filter@'.length))
        if (key === 'filter' ? master.baseDisabled || master.baseEnabled === false : row?.enabled === false) continue
        const group = location.folders.at(-1) ?? ''
        let list = rules.get(group)
        if (!list) rules.set(group, list = [])
        try {
          const rule = key === 'filter' ? settings?.rule : row?.config?.rule
          list.push(compileCondition(rule, known))
        } catch (error) {
          errors.set(key, String((error as Error).message))
          list.push(() => false)
        }
        names.set(list.at(-1)!, key)
      }
    }
    return cached = { state, config, rules, names, errors }
  }

  function allows(owner: string | undefined, input: any) {
    const { state, rules } = policies()
    if (owner && state.blocked.has(owner)) return false
    if (!rules.size && !state.blocked.size) return true
    const { subject, key, target } = subjectOf(input, source)
    if (key && state.blocked.has(key)) return false
    const path = new Set(['', ...(key ? state.placement.get(key)?.folders ?? [] : []),
      ...(owner ? state.placement.get(owner)?.folders ?? [] : [])])
    if (![...path].some(group => rules.has(group))) return true
    const actors = typeof input?.actors === 'function' ? input.actors() : undefined
    const ranks = actors?.length > 1 ? input.session?.participantRanks : undefined
    const reply = actors?.length ? undefined : replyActors(target)
    const subjects: Subject[] = actors?.length ? actors.map((userId: string, index: number) => ({
      ...subject, userId, authority: actors.length === 1 ? subject.authority : ranks?.[index],
    })) : reply?.users.length ? reply.users.map(userId => ({
      ...subject, userId, authority: reply.rank(userId),
    })) : [subject]
    for (const group of path) {
      for (const rule of rules.get(group) ?? []) {
        if (!subjects.every(s => rule(s) === true)) return false
      }
    }
    return true
  }
  return {
    allows,
    // Read-only single-event preview. It uses the compiled production conditions,
    // replacing just the filter being edited and retaining its siblings and ancestors.
    explain(input: any, path?: string[], draft?: { key?: string; rule: unknown }) {
      const { state, rules, names, errors } = policies()
      const { subject, key } = subjectOf(input, source)
      const steps: { key: string; group: string; pass: boolean | null; reason?: string }[] = []
      if (key && state.blocked.has(key))
        steps.push({ key, group: '', pass: false, reason: '机器人所在分组已停用' })
      const groups = new Set(['', ...(key ? state.placement.get(key)?.folders ?? [] : []), ...(path ?? rules.keys())])
      for (const group of groups) for (const rule of rules.get(group) ?? []) {
        const name = names.get(rule) || ''
        if (name && draft?.key === name) continue
        steps.push({ key: name, group, pass: rule(subject) ?? null, reason: errors.get(name) })
      }
      if (draft) steps.push({ key: 'draft', group: path?.at(-1) || '',
        pass: compileCondition(draft.rule, adapters(state))(subject) ?? null })
      return steps
    },
    validate: (rule: unknown) => { compileCondition(rule, adapters(source.state())) },
    filtered: (group: string) => policies().rules.has(group),
    error: (key: string) => policies().errors.get(key),
  }
}

export function eventTarget(caller: unknown, args: unknown[]) {
  return [caller, ...args].find((value: any) =>
    value && typeof value === 'object' && (value.target?.platform || value.bot?.platform ||
      value.platform || value.channelId || value.userId || value.session?.platform || value.chatId || value.chat?.chatId))
}
