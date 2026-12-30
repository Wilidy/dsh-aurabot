import { CHAT_MODEL_EFFORTS, normalizeSelection } from '../../config/chat-model.ts'
import { readPersona, safeId } from '../../../persona/personas.ts'
import type { ChatPolicyDefaults } from '../../../types/plugin/ctx.ts'
import type { ChatPolicy } from '../context/chat-policy.ts'
import type { ModuleRecord } from '../loader.ts'
import type { groupState } from './groups.ts'
import type { createGroupAccess } from './group-access.ts'

type State = ReturnType<typeof groupState>
type Access = Pick<ReturnType<typeof createGroupAccess>, 'allows' | 'filtered'>
type Policy = Omit<ChatPolicy, 'signature'>

export const rootPolicies = new Map([
  ['aurabot-default-persona', 'persona'],
  ['aurabot-default-llm', 'llm'],
])

export function provideChatPolicy(rec: ModuleRecord | undefined, defaults: ChatPolicyDefaults,
  accepts?: (input: any) => boolean) {
  if (!rec?.def.scoped) throw Error('提供聊天策略需要声明 scoped = true')
  if (rec.stopped || rec.exports !== null) throw Error('请在插件启动时注册聊天策略')
  if (rec.chatDefaults) throw Error('同一实例只能注册一次聊天策略')
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults) ||
      Object.keys(defaults).some(k => k !== 'personaId' && k !== 'model') ||
      (defaults.personaId === undefined && defaults.model === undefined))
    throw Error('聊天策略需要提供 personaId 或 model')
  const values: ChatPolicyDefaults = {}
  if (defaults.personaId !== undefined) {
    const id = defaults.personaId
    if (id !== null && (!id || safeId(id) !== id || !readPersona(id)))
      throw Error('所选人格卡不存在，请重新选择人格')
    values.personaId = id
  }
  if (defaults.model !== undefined) {
    const model = normalizeSelection(defaults.model)
    if (defaults.model !== null && (!model || !CHAT_MODEL_EFFORTS.includes(defaults.model.reasoningEffort ?? '')))
      throw Error('请检查聊天策略的模型提供方、模型名称和思考强度')
    values.model = model && Object.freeze(model)
  }
  rec.chatDefaults = { values: Object.freeze(values), accepts, generation: Symbol(rec.key) }
}

export function policyContributor(rec: ModuleRecord, where: any) {
  if (rec.moduleId === 'chat') return rec.key === (where?.chatInstance ?? 'chat')
  if ((rootPolicies.get(rec.moduleId) ?? rec.moduleId) === 'persona' && rec.source === 'builtin' && !rec.instance)
    return where?.personaInstance !== null
  const policy = rec.chatDefaults
  if (!policy) return true
  if (where?.personaInstance === undefined && where?.modelInstance === undefined)
    return rec.source === 'builtin' && !rec.instance && (rec.moduleId === 'persona' || rec.moduleId === 'llm')
  return (where?.personaInstance === rec.key && where.personaGeneration === policy.generation) ||
    (where?.modelInstance === rec.key && where.modelGeneration === policy.generation)
}

export function indexChatPolicies(tree: State, isAdapter: (id: string) => boolean,
  live: ReadonlyMap<string, ModuleRecord>) {
  const boundaries = new Set<string>()
  const providers = new Map<string, string[]>()
  for (const [key, row] of tree.placement) {
    const group = row.ancestors.at(-1) ?? ''
    if (row.id === 'chat' || isAdapter(row.id)) boundaries.add(group)
    if (!live.get(key)?.chatDefaults) continue
    if (!providers.has(group)) providers.set(group, [])
    providers.get(group)!.push(key)
  }

  for (const keys of providers.values())
    keys.sort((a, b) => tree.placement.get(a)!.order - tree.placement.get(b)!.order)
  const defaults = ['llm', 'persona', ...rootPolicies.keys()].filter(id =>
    !tree.placement.has(id) && live.get(id)?.source === 'builtin' && live.get(id)?.chatDefaults)
  if (defaults.length) providers.set('', [...providers.get('') ?? [], ...defaults])

  return function select(chat: string, input: unknown, access: Access,
    preference?: (key: string) => unknown, independent = false,
    trace?: { key: string; group: string; persona?: string; model?: string }[]): ChatPolicy {
    function extend(base: Policy, group: string) {
      let result = base
      for (const key of providers.get(group) ?? []) {
        const rec = live.get(key)
        const entry = rec?.chatDefaults
        if (!entry || !rec.exports || rec.stopped || !access.allows(key, input) ||
            (entry.accepts && !entry.accepts(input))) continue
        const { personaId, model: configured } = entry.values
        const override = configured !== undefined && preference ? normalizeSelection(preference(key), true) : null
        const model = override ?? configured
        if (trace && (personaId || model))
          trace.push({ key, group, ...(personaId && { persona: personaId }), ...(model && { model: model.model }) })
        if (personaId ? (!result.personaId || result.personaInstance === base.personaInstance)
            : personaId === null && !rec.instance && !result.personaInstance)
          result = { ...result, personaInstance: key, personaGeneration: entry.generation, personaId: personaId ?? undefined }
        if (model ? (!result.model || result.modelInstance === base.modelInstance)
            : model === null && !result.modelInstance && (!rec.instance ||
              (!group && rec.source === 'builtin' && rec.moduleId === 'llm')))
          result = { ...result, modelInstance: key, modelGeneration: entry.generation, model: model ?? undefined }
      }
      return result
    }

    const path = tree.placement.get(chat)?.ancestors ?? []
    let chosen = extend({ personaInstance: null, modelInstance: null }, '')
    for (const group of path) chosen = extend(chosen, group)
    if (!path.length) {
      let persona: Policy | undefined, model: Policy | undefined
      let selected = false
      const stack = [{ group: '', parent: chosen, scoped: false }]
      while (stack.length) {
        const { group, parent, scoped } = stack.pop()!
        const policy = group ? extend(parent, group) : parent
        if (scoped && policy !== parent) {
          if (independent) {
            // Choose the first eligible branch per field, then let only its descendants refine it.
            if (policy.personaInstance !== parent.personaInstance &&
                (!persona || persona.personaInstance === parent.personaInstance)) persona = policy
            if (policy.modelInstance !== parent.modelInstance &&
                (!model || model.modelInstance === parent.modelInstance)) model = policy
          } else if (!selected || policy === chosen || parent === chosen) {
            chosen = policy
            selected = true
            if (!trace) stack.length = 0
          }
        }
        const children = tree.branches.get(group) ?? []
        for (let i = children.length - 1; i >= 0; i--) {
          const child = children[i]
          if (!boundaries.has(child))
            stack.push({ group: child, parent: policy, scoped: scoped || access.filtered(child) })
        }
      }
      if (persona) chosen = { ...chosen, personaInstance: persona.personaInstance,
        personaGeneration: persona.personaGeneration, personaId: persona.personaId }
      if (model) chosen = { ...chosen, modelInstance: model.modelInstance,
        modelGeneration: model.modelGeneration, model: model.model }
    }
    return { ...chosen, signature: JSON.stringify(chosen) }
  }
}
