import { defineTool, stripAuraToolPrefix, withAuraToolPrefix, type ToolDefinition } from '../../../tools/index.ts'
import { estimateDefinition, estimateText } from '../../llm/usage/context.ts'
import type { ModuleRecord } from '../loader.ts'
import { matchesPluginFilter, supportsPluginFilter } from '../filter.ts'
import { permits, toolFeature } from '../../config/permissions.ts'

export const loaderName = withAuraToolPrefix('load_tools')
const deferredByLoader = new WeakMap<object, ToolDefinition[]>()

export function deferredChatTools(tools: readonly { name: string }[]): readonly ToolDefinition[] {
  const loader = tools.find(tool => tool.name === loaderName)
  return (loader && deferredByLoader.get(loader)) ?? []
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

type Entry = { rec: ModuleRecord; tool: any }
type Choice = { rec: ModuleRecord; last: number; at: number }
interface Room {
  turn: symbol
  index: number
  actor: string
  selected: Map<string, Choice>
}
interface Options {
  turn: symbol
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

function identity(where) {
  return JSON.stringify([where.selfId, where.level, where.session?.authority,
    where.session?.platformTurn, [...(where.actors?.() || [])].sort()])
}

function touch(room: Room, rec: ModuleRecord) {
  room.selected.delete(rec.key)
  room.selected.set(rec.key, { rec, last: room.index, at: Date.now() })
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

export function createChatTools(getConfig, collect, note) {
  const rooms = new Map<string, Room>()
  const samples = new Map<string, ToolCounts>()
  function remember<T>(map: Map<string, T>, key: string, value: T) {
    map.delete(key)
    map.set(key, value)
    if (map.size > maxRooms) map.delete(map.keys().next().value!)
  }
  function chatTools(where, native = false, options?: Options) {
    const permitted = (rec: ModuleRecord) => {
      if (rec.stopped) return false
      const filter = getConfig().pluginFilters?.[rec.moduleId]
      if (!filter || !supportsPluginFilter(rec.source === 'builtin', rec.def.filter)) return true
      const t = where.target
      if (native) return matchesPluginFilter(filter, where.session)
      const senders = where.actors?.() || []
      const users = senders.length ? senders : [where.session?.userId]
      return users.every((userId) =>
        matchesPluginFilter(filter, {
          platform: t?.platform,
          bot: { id: t?.botId, selfId: where.selfId },
          type: t?.type,
          channelId: t?.id,
          isPrivate: t?.type === 'private',
          guildId: where.chat?.groupId,
          userId,
          authority: where.session?.authority,
        }),
      )
    }
    const read = (only?: ModuleRecord): Entry[] => {
      const cfg = getConfig()
      const participants = where.session?.participantRanks
      const ranks = participants?.length ? participants : [where.session?.authority]
      const entries: Entry[] = collect(
        where,
        native,
        (rec) => (!only || rec === only) && permitted(rec),
      )
      if (
        where.chat?.kind === 'system' ||
        ranks[0] == null ||
        (participants?.length === 0 && where.session?.platformTurn === false)
      )
        return entries
      // Independently edited levels are not necessarily cumulative.
      return entries.filter(({ tool }) => {
        const name = stripAuraToolPrefix(tool.name)
        const feature = toolFeature(name)
        return ranks.every(
          (rank) =>
            permits(cfg, rank, feature) ||
            (name === 'persona_supplement' && permits(cfg, rank, 'teaching')),
        )
      })
    }
    const entries = read()
    if (where.chat?.kind === 'system') return entries.map(e => e.tool)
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
    const deferred = ({ rec, tool }: Entry) =>
      !tool.always && Boolean(rec.toolSummary ?? rec.def.toolSummary)
    function guarded({ rec, tool }: Entry, mode: 'resident' | 'loaded' | 'direct') {
      if (typeof tool.execute !== 'function') return tool
      return {
        ...tool,
        async execute(args, exec) {
          if (!current() || (mode === 'loaded' && room.selected.get(rec.key)?.rec !== rec))
            return { ok: false, message: '当前回合已改变，请重新加载工具。' }
          const live = read(rec).find(e => e.tool.name === tool.name)
          if (!live || deferred(live) !== (mode !== 'resident')) return { ok: false, message: '工具已不可用。' }
          if (mode === 'direct') {
            const error = invalidArgument(live.tool, args)
            if (error) return { ok: false, message: error + '，请用 ' + loaderName + ' 加载 ' + rec.key + ' 查看用法。' }
          }
          const result = await live.tool.execute(args, exec)
          if (mode === 'loaded' && current() && result?.ok !== false && room.selected.get(rec.key)?.rec === rec)
            touch(room, rec)
          return result
        },
      }
    }
    for (const entry of entries) {
      if (!deferred(entry)) visible.push(guarded(entry, 'resident'))
      else {
        const key = entry.rec.key
        if (!lazy.has(key)) lazy.set(key, [])
        lazy.get(key)!.push(entry)
      }
    }
    const resident = visible.length
    let hiddenCost = 0
    const catalog: string[] = []
    const waiting = new Map<string, ModuleRecord>()
    const direct: ToolDefinition[] = []
    for (const [id, choice] of room.selected)
      if (lazy.get(id)?.[0].rec !== choice.rec) room.selected.delete(id)
    for (const [id, group] of lazy) {
      const { rec } = group[0]
      if (room.selected.has(id)) {
        for (const entry of group) visible.push(guarded(entry, 'loaded'))
        continue
      }
      const tools = group.map(e => stripAuraToolPrefix(e.tool.name))
      const summary = rec.toolSummary ?? rec.def.toolSummary
      let brief = ''
      try {
        brief = line(typeof summary === 'function' ? summary({ ...where, tools }) : summary)
      } catch (error) {
        note(id, '生成工具概览', error)
      }

      if (!brief) brief = line(group.map(e => line(e.tool.description).slice(0, 32) || stripAuraToolPrefix(e.tool.name)).join('、'))
      catalog.push(id + '：' + brief)
      waiting.set(id, rec)
      for (const entry of group) {
        hiddenCost += estimateDefinition(entry.tool)
        if (options && typeof entry.tool.execute === 'function') direct.push(guarded(entry, 'direct'))
      }
    }
    const loaded = visible.length - resident
    const overview = catalog.join('\n')
    let overhead = 0
    if (waiting.size) {
      const loader = defineTool({
        name: loaderName,
        description: '优先使用以下扩展。已知准确工具名和参数可直接调用。需要查看用法时传插件 ID 加载工具，加载本身不执行操作。\n' + overview,
        properties: { plugins: { type: 'array', items: { type: 'string' }, minItems: 1,
          uniqueItems: true, description: '上面列出的插件 ID，可一次传多个' } },
        required: ['plugins'],
        execute: ({ plugins }) => {
          const refused = { ok: false, message: '请使用当前可用的插件 ID。' }
          if (!options || !current() || !Array.isArray(plugins) || !plugins.length || plugins.length > waiting.size ||
              new Set(plugins).size !== plugins.length || plugins.some(id => !waiting.has(id))) return refused
          let count = 0
          for (const id of plugins) {
            const available = read(waiting.get(id)).filter(deferred)
            if (!available.length) return refused
            count += available.length
          }
          if (!current()) return refused
          for (const id of plugins) touch(room, waiting.get(id)!)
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
    return visible
  }
  return { chatTools, toolCounts: (sid: string) => samples.get(sid) }
}
