import { actionEntries, childNames, modelAction, type ToolEntry as Entry, type ToolBrief } from './action-tools.ts'
import { inspectName, inspectSettings } from './tool-instance.ts'
import { isSchema } from '../../config/shape/schema.ts'
import { defineTool, stripAuraToolPrefix, withAuraToolPrefix, type ToolDefinition } from '../../../tools/index.ts'
import { estimateDefinition, estimateText } from '../../llm/usage/context.ts'
import type { ModuleRecord } from '../loader.ts'
import { hasFullAccess, permits, permitsTool, toolFeature } from '../../config/permissions.ts'

export const loaderName = withAuraToolPrefix('load_tools')
export const inspectionHelp = '只读查看本轮工具所属实例的配置。遇到同名设备时先核对目标，无法确定时询问主人。'
export function inspectionParameters(): ToolDefinition['parameters'] {
  return {
    type: 'object', additionalProperties: false, required: ['tool'],
    properties: { tool: { type: 'string', description: '本轮工具的完整名称，保留实例后缀' } },
  }
}

export function directoryParameters(): ToolDefinition['parameters'] {
  return {
    type: 'object', additionalProperties: false, required: [],
    properties: {
      tools: { type: 'array', items: { type: 'string' }, minItems: 1, uniqueItems: true, description: '按工具短名或全名展开' },
      plugins: { type: 'array', items: { type: 'string' }, minItems: 1, uniqueItems: true, description: '或按插件 ID 整组展开' },
    },
  }
}

export function canInspectTools(where, config) {
  return where.level === 'full' && where.target?.type === 'private' && where.session?.platformTurn &&
    where.session.privateOwner === true && hasFullAccess(where.session.authority) &&
    where.session.participantRanks?.length === 1 && (config.ownerLevel ?? 'full') === 'full' &&
    permits(config, 5, 'management')
}

const bound = new WeakSet<object>()
export function boundChatTool(tool: object) {
  return bound.has(tool)
}

const deferredByLoader = new WeakMap<object, ToolDefinition[]>()

export function deferredChatTools(tools: readonly { name: string }[]): readonly ToolDefinition[] {
  const loader = tools.find(tool => tool.name === loaderName)
  const direct = loader && deferredByLoader.get(loader)
  return [...(direct ?? []), ...tools.flatMap(tool => tool !== loader ? deferredByLoader.get(tool) ?? [] : [])]
}

function invalidArgument({ parameters }: ToolDefinition, args: unknown) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '工具参数应为对象'
  for (const key of parameters.required ?? [])
    if (!Object.hasOwn(args, key)) return '缺少参数 ' + key
  const properties = parameters.properties ?? {}
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) {
      if (parameters.additionalProperties === false) return '未知参数 ' + key
      continue
    }
    const { type, enum: choices } = properties[key]
    const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
    if ((typeof type === 'string' && (type === 'integer' ? !Number.isInteger(value) : type !== kind)) ||
        (Array.isArray(choices) && !choices.includes(value)))
      return '参数格式错误 ' + key
  }
}

const maxRooms = 512
const idle = 5 * 60_000
const retain = 3

type Choice = { rec: ModuleRecord; names: Set<string>; last: number; at: number }
interface Room {
  turn: symbol
  index: number
  actor: string
  selected: Map<string, Choice>
}
interface Options {
  turn: symbol
  allowTool?: (name: string) => boolean
  refresh?: () => void
  current?: () => boolean
}
export interface ToolCounts {
  eligible: number
  resident: number
  deferred: number
  loaded: number
  summaryTokens: number
  savedTokens: number
}

function line(value: unknown) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, 200) : ''
}

export const deferredTool = (rec: ModuleRecord, tool: Pick<ToolBrief, 'always' | 'summary'>) =>
  !tool.always && Boolean(tool.summary || rec.toolSummary || rec.def.toolSummary)

export function toolDirectoryLine(rec: ModuleRecord, items: ToolBrief[], where, note) {
  const shortNames = items.flatMap(t => t.shortNames)
  const summary = rec.toolSummary ?? rec.def.toolSummary
  let brief = ''
  try {
    brief = line(typeof summary === 'function' ? summary({ ...where, tools: shortNames }) : summary)
  } catch (error) {
    note(rec.key, '生成工具概览', error)
  }
  const actions = items.map(tool => {
    const name = stripAuraToolPrefix(tool.name)
    const effect = line(tool.summary) || line(tool.description).split(/[。；\n]/u)[0] || brief || name
    return name + '（' + Array.from(effect).slice(0, 32).join('') + '）'
  })
  const intro = !items.some(item => item.modelBundle) && brief && !actions.join('').includes(brief) &&
    brief !== shortNames.join('、') ? brief + ' ' : ''
  return intro + actions.join('、')
}

export const directoryHelp = '折叠目录（插件 ID：工具短名及用途）。记得参数可直接调用 aura-tool-短名，无需先展开。不确定时先调用 aura-tool-load_tools 查看参数，不执行操作。'

function identity(where) {
  return JSON.stringify([where.selfId, where.level, where.session?.authority,
    where.session?.platformTurn, [...(where.actors?.() || [])].sort()])
}

function touch(room: Room, rec: ModuleRecord, add: string[] = []) {
  const names = room.selected.get(rec.key)?.names ?? new Set<string>()
  for (const name of add) names.add(name)
  room.selected.delete(rec.key)
  room.selected.set(rec.key, { rec, names, last: room.index, at: Date.now() })
}

function advance(room: Room, turn: symbol, actor: string) {
  if (actor !== room.actor) {
    room.selected.clear()
    room.actor = actor
  }
  if (room.turn === turn) return
  room.turn = turn
  room.index++
  for (const [id, choice] of room.selected) {
    if (Date.now() - choice.at >= idle || room.index - choice.last > retain)
      room.selected.delete(id)
  }

  while (room.selected.size > retain) room.selected.delete(room.selected.keys().next().value!)
}

export function createChatTools(getConfig, collect, note, publish) {
  const rooms = new Map<string, Room>()
  const samples = new Map<string, ToolCounts>()
  function remember<T>(map: Map<string, T>, key: string, value: T) {
    map.delete(key)
    map.set(key, value)
    if (map.size > maxRooms) map.delete(map.keys().next().value!)
  }
  function chatTools(where, native = false, options?: Options) {
    const read = (only?: ModuleRecord): Entry[] => {
      const cfg = getConfig()
      const participants = where.session?.participantRanks
      const participantIds = where.session?.participantIds
      const ranks = participants?.length ? participants : [where.session?.authority]
      const collected: Entry[] = collect(
        where,
        native,
        (rec) => !rec.stopped && (!only || rec === only),
      )
      const allow = options?.allowTool
      const entries = allow ? collected.filter(({ base }) => allow(base)) : collected
      if (
        where.chat?.kind === 'system' ||
        ranks[0] == null ||
        (participants?.length === 0 && where.session?.platformTurn === false)
      )
        return actionEntries(entries, publish, !!options && where.chat?.kind !== 'system')
      return actionEntries(entries.filter(({ base }) => {
        const name = stripAuraToolPrefix(base)
        const feature = toolFeature(name)
        if (feature === 'drawing') {
          const requester = where.session?.drawingAuthority
          if (requester != null) return permits(cfg, requester, feature, where.target, where.session.drawingUserId || where.session.userId)
        }
        return ranks.every((rank, i) => permitsTool(cfg, rank, name, where.target, participantIds?.[i] || where.session?.userId))
      }), publish, !!options)
    }
    const entries = read()
    if (where.chat?.kind === 'system') return entries.map(({ tool, active }) =>
      typeof tool.execute !== 'function' ? tool : {
        ...tool,
        execute: (args, exec) => active() ? tool.execute(args, exec) : { ok: false, message: '工具已不可用。' },
      })
    const sid = where.sessionId
    const roomId = JSON.stringify([native, sid, where.chat?.chatId, where.target?.platform,
      where.target?.botId, where.target?.type, where.target?.id])
    const actor = identity(where)
    const turn = options?.turn ?? Symbol()

    const room: Room = (options && rooms.get(roomId)) ||
      { turn, index: 0, actor, selected: new Map() }
    advance(room, turn, actor)
    if (options) remember(rooms, roomId, room)
    const current = () => (!options || rooms.get(roomId) === room) &&
      room.turn === turn && room.actor === actor && actor === identity(where) &&
      options?.current?.() !== false
    const lazy = new Map<string, Entry[]>()
    const visible: any[] = []
    const deferred = ({ rec, tool }: Entry) => deferredTool(rec, tool)
    function guarded({ rec, tool, active, members }: Entry, mode: 'resident' | 'loaded' | 'direct') {
      if (typeof tool.execute !== 'function') return tool
      return {
        ...tool,
        async execute(args, exec) {
          if (!current() || !active() || (mode === 'loaded' && !room.selected.get(rec.key)?.names.has(tool.name)))
            return { ok: false, message: '当前回合已改变，请重新加载工具。' }
          if (members && !tool.parameters.properties.actions.enum?.includes(args?.actions))
            return { ok: false, message: '本轮没有开放这项操作。' }
          const live = read(rec).find((e) => e.tool.name === tool.name)
          if (!live || deferred(live) !== (mode !== 'resident'))
            return { ok: false, message: '工具已不可用。' }
          const denial = live.tool.argumentDenial?.(args || {})
          if (denial) return { ok: false, message: denial }
          if (mode === 'direct') {
            const error = invalidArgument(live.tool, args)
            if (error) return { ok: false, message: error + '，请用 ' + loaderName + ' 加载 ' + rec.key + ' 查看用法。' }
          }
          const result = await live.tool.execute(args, exec)
          const failed = result && typeof result === 'object' && 'ok' in result && result.ok === false
          if (mode === 'loaded' && current() && !failed && room.selected.get(rec.key)?.rec === rec)
            touch(room, rec)
          return result
        },
      }
    }
    // Historical tool calls can still use a child name. Dispatch through the same live group guard.
    function aliases(entry: Entry, wrapped: ToolDefinition) {
      if (!entry.modelBundle || !options) return []
      return entry.members.map(member => ({
        ...member.tool,
        execute: (args, exec) => wrapped.execute({ ...args,
          actions: modelAction(entry.rec, member.base)?.action ?? stripAuraToolPrefix(member.base) }, exec),
      }))
    }
    for (const entry of entries) {
      if (!deferred(entry)) visible.push(guarded(entry, 'resident'))
      else {
        const key = entry.rec.key
        if (!lazy.has(key)) lazy.set(key, [])
        lazy.get(key)!.push(entry)
      }
    }
    const mayInspect = () => canInspectTools(where, getConfig()) && options?.allowTool?.(inspectName) !== false
    if (mayInspect()) {
      const candidates = new Map(entries.filter(({ rec, uuid }) =>
        uuid && rec.moduleId !== 'filter' && isSchema(rec.def.config)).map(entry => [entry.tool.name, entry]))
      if (candidates.size) visible.push(defineTool({
        name: inspectName,
        description: inspectionHelp,
        ...inspectionParameters(),
        execute: ({ tool }) => {
          const refused = { ok: false, message: '当前无法查看此工具的配置。' }
          const entry = typeof tool === 'string' && candidates.get(withAuraToolPrefix(tool))
          if (!entry || !entry.uuid || !current() || !mayInspect() || !entry.active()) return refused
          const matches = read(entry.rec).some(e => e.tool.name === entry.tool.name && e.uuid === entry.uuid)
          if (!matches || !entry.active()) return refused
          try {
            const config = inspectSettings(entry.rec, getConfig(), entry.uuid)
            if (config !== undefined) return { ok: true, tool: entry.tool.name, instance: entry.uuid, config }
          } catch {
          }
          return refused
        },
      }))
    }
    const resident = visible.length
    let hiddenCost = 0
    const catalog: string[] = []
    const waiting = new Map<string, Entry[]>()
    const byName = new Map<string, Entry>()
    const direct: ToolDefinition[] = []
    for (const [id, choice] of room.selected)
      if (lazy.get(id)?.[0].rec !== choice.rec) room.selected.delete(id)
    for (const [id, group] of lazy) {
      const { rec } = group[0]
      const selected = room.selected.get(id)?.names
      const folded = group.filter(entry => !selected?.has(entry.tool.name))
      for (const entry of group)
        if (selected?.has(entry.tool.name)) {
          const wrapped = guarded(entry, 'loaded')
          deferredByLoader.set(wrapped, aliases(entry, wrapped))
          visible.push(wrapped)
        }
      if (!folded.length) continue
      const entries = folded.map(entry => ({
        name: entry.tool.name,
        summary: entry.tool.summary,
        description: entry.tool.description,
        shortNames: childNames(entry),
        modelBundle: entry.modelBundle,
      }))
      catalog.push(id + '：' + toolDirectoryLine(rec, entries, where, note))
      waiting.set(id, folded)
      for (const entry of folded) {
        byName.set(entry.tool.name, entry)
        for (const member of entry.members || []) byName.set(member.tool.name, entry)
        hiddenCost += estimateDefinition(entry.tool)
        if (options && typeof entry.tool.execute === 'function') {
          const wrapped = guarded(entry, 'direct')
          direct.push(wrapped, ...aliases(entry, wrapped))
        }
      }
    }
    const loaded = visible.length - resident
    const overview = catalog.join('\n')
    let overhead = 0
    if (waiting.size) {
      const loader = defineTool({
        name: loaderName,
        description: directoryHelp + '\n' + overview,
        ...directoryParameters(),
        execute: ({ plugins, tools }) => {
          const refused = { ok: false, message: '请使用当前目录中的插件 ID 或工具名。' }
          if (!options || !current() || (!plugins && !tools)) return refused
          const chosen = new Map<ModuleRecord, Set<string>>()
          function include({ rec, tool }: Entry) {
            if (!chosen.has(rec)) chosen.set(rec, new Set())
            chosen.get(rec)!.add(tool.name)
          }
          for (const ids of [plugins, tools]) {
            if (ids === undefined) continue
            if (!Array.isArray(ids) || !ids.length || ids.length > byName.size ||
                ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) return refused
          }
          for (const id of (plugins as string[] | undefined) ?? []) {
            const group = waiting.get(id)
            if (!group) return refused
            group.forEach(include)
          }
          for (const name of (tools as string[] | undefined) ?? []) {
            const entry = byName.get(withAuraToolPrefix(name))
            if (!entry) return refused
            include(entry)
          }
          let count = 0
          for (const [rec, names] of chosen) {
            const available = new Set(read(rec).filter(deferred).map(e => e.tool.name))
            for (const name of names) if (!available.has(name) || !byName.get(name)?.active()) return refused
            count += names.size
          }
          if (!current()) return refused
          for (const [rec, names] of chosen) touch(room, rec, [...names])
          options?.refresh?.()
          return { ok: true, loaded: count, message: '已加载，请按新工具定义执行。' }
        },
      })
      overhead = estimateDefinition(loader)
      if (direct.length) deferredByLoader.set(loader, direct)
      visible.push(loader)
    }
    if (options && sid) remember(samples, sid, {
      eligible: entries.length, resident, deferred: entries.length - resident,
      loaded, summaryTokens: estimateText(overview), savedTokens: hiddenCost - overhead,
    })
    for (const tool of visible) bound.add(tool)
    return visible
  }
  return { chatTools, toolCounts: (sid: string) => samples.get(sid) }
}
