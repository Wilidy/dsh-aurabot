import { roomKey } from '../../bot/room.ts'
import { createChatTools, loaderName } from './chat-tools.ts'
import { RegistrationConflict } from '../conflict.ts'
import { defineTool, toolResultSchema, withAuraToolPrefix, stripAuraToolPrefix } from '../../../tools/index.ts'
import { permits, toolFeature } from '../../config/permissions.ts'
import type { ModuleRecord } from '../loader.ts'
import type { AurabotConfig } from '../../config/shape/defaults.ts'

export function createContributions(
  live: ReadonlyMap<string, ModuleRecord>,
  getConfig: () => AurabotConfig,
  onConflict: (rec: ModuleRecord, error: RegistrationConflict) => void,
  note: (key: string, label: string, error: unknown) => void,
) {
  const claims = new WeakMap<ModuleRecord, Map<unknown, Set<string>>>()
  interface ToolInfo {
    name: string
    description?: string
    input?: Record<string, unknown>
    output?: Record<string, unknown>
  }
  const information = new WeakMap<object, Map<string, ToolInfo>>()
  const turnReminders = new Map<string, Array<{ owner: string; text: string }>>()

  function addTurnReminder(owner: string, chatId: string, text: string) {
    const room = String(chatId || '').trim()
    const line = String(text || '').trim()
    if (!room || !line) return () => {}
    let list = turnReminders.get(room)
    if (!list) {
      if (turnReminders.size >= 128) turnReminders.delete(turnReminders.keys().next().value!)
      turnReminders.set(room, (list = []))
    }
    const entry = { owner, text: line }
    if (!list.some((item) => item.text === line)) {
      list.push(entry)
      if (list.length > 16) list.shift()
    }
    return () => {
      const cur = turnReminders.get(room)
      if (!cur) return
      const idx = cur.indexOf(entry)
      if (idx >= 0) cur.splice(idx, 1)
      if (!cur.length) turnReminders.delete(room)
    }
  }

  function clearTurnReminders(chatId?: string, owner?: string) {
    if (owner) {
      for (const [room, list] of turnReminders) {
        const rest = list.filter((item) => item.owner !== owner)
        if (rest.length) turnReminders.set(room, rest)
        else turnReminders.delete(room)
      }
      return
    }
    if (chatId) turnReminders.delete(String(chatId))
    else turnReminders.clear()
  }

  // 本轮已登记的提醒交给当轮消息带走：写进用户消息只出现一次，不再进运行时上下文快照，
  // 免得每轮内容一变，dsh 就把整份上下文快照重发一遍。轮内（工具执行期间）新登记的提醒
  // 仍按原样走 contextFor。
  function takeTurnReminders(chatId: string): string[] {
    const room = String(chatId || '').trim()
    const list = room ? turnReminders.get(room) : undefined
    if (!list) return []
    turnReminders.delete(room)
    return list.filter((entry) => live.has(entry.owner) && entry.text).map((entry) => entry.text)
  }

  function rememberDefinition(builder, tool) {
    if (!tool?.name) return
    const name = withAuraToolPrefix(tool.name)
    let entries = information.get(builder)
    if (!entries) information.set(builder, (entries = new Map()))
    entries.set(name, {
      name,
      description: tool.description || '',
      input: tool.parameters || {
        type: 'object',
        properties: tool.properties || {},
        required: tool.required || [],
      },
      output:
        tool.output?.schema ||
        tool.outputSchema ||
        (typeof tool.execute === 'function' ? toolResultSchema() : undefined),
    })
  }

  function toolCatalog(bots: ReadonlyArray<{ platform: string; id: string; status: string }> = []) {
    const config = getConfig()
    const sessions = bots
      .filter((bot) => bot.status === 'online')
      .flatMap((bot) => {
        const userId =
          config.owners?.find(
            (owner) => owner.platform === bot.platform && (!owner.botId || owner.botId === bot.id),
          )?.userId || '0'
        return (['private', 'group'] as const).map((kind) => {
          const target = {
            platform: bot.platform,
            botId: bot.id,
            type: kind,
            id: kind === 'private' ? userId : '0',
          }
          return {
            target,
            level: 'full',
            chat: {
              chatId: roomKey(target),
              kind,
              userId,
              groupId: kind === 'group' ? target.id : '',
            },
            sessionId: '',
            session: { authority: 5 },
            actors: () => [userId],
            images: [],
          }
        })
      })
    return [...live.values()].flatMap((rec) =>
      rec.tools.flatMap((builder) => {
        const names = new Set(registeredToolNames(rec, builder))
        if (typeof builder === 'function')
          for (const session of sessions) {
            const platforms = rec.def.platforms
            if (
              Array.isArray(platforms) &&
              !platforms.includes('*') &&
              !platforms.includes(session.target.platform)
            )
              continue
            let specs
            try {
              specs = builder(session)
            } catch {
              continue
            }
            for (const tool of [].concat(specs || [])) {
              if (!tool?.name) continue
              const prefixed = withAuraToolPrefix(tool.name)
              names.add(prefixed)
              rememberDefinition(builder, tool)
            }
          }
        return [...names].map((name) => ({
          moduleId: rec.moduleId,
          instance: rec.key,
          plugin: rec.def.name || rec.moduleId,
          ...(information.get(builder)?.get(name) || { name }),
        }))
      }),
    )
  }

  function claim(rec: ModuleRecord, builder: unknown, name: string) {
    if (name === loaderName) throw new RegistrationConflict('AI 工具', name, 'aurabot', rec.key)
    let entries = claims.get(rec)
    if (!entries) claims.set(rec, (entries = new Map()))
    for (const other of live.values()) {
      for (const [factory, names] of claims.get(other) ?? []) {
        if (
          (other === rec && factory === builder) ||
          !other.tools.includes(factory) ||
          !names.has(name)
        )
          continue
        throw new RegistrationConflict('AI 工具', name, other.key, rec.key)
      }
    }
    if (!entries.has(builder)) entries.set(builder, new Set())
    entries.get(builder)!.add(name)
  }
  function registeredToolNames(rec: ModuleRecord, builder): ReadonlySet<string> | undefined {
    return claims.get(rec)?.get(builder)
  }

  function toolOwner(name: string) {
    const full = withAuraToolPrefix(name)
    for (const rec of live.values()) {
      if (
        rec.tools.some((builder) => registeredToolNames(rec, builder)?.has(full)) ||
        rec.dshTools?.some((tool) => withAuraToolPrefix(tool.name) === full) ||
        (rec.tools.length &&
          Array.isArray(rec.def.toolNames) &&
          rec.def.toolNames.some((tool) => withAuraToolPrefix(tool) === full))
      )
        return rec.moduleId
    }
  }

  function registeredNames() {
    const names = new Set<string>()
    for (const rec of live.values()) {
      if (rec.tools.length && Array.isArray(rec.def.toolNames))
        for (const name of rec.def.toolNames) names.add(withAuraToolPrefix(name))
      for (const builder of rec.tools) {
        const declared = builder.declaredNames
        let active: Iterable<string> | undefined = registeredToolNames(rec, builder)
        if (typeof declared === 'function') {
          try {
            active = declared()
          } catch {

          }
        }
        for (const name of active || []) names.add(withAuraToolPrefix(name))
      }
      for (const tool of rec.dshTools || []) names.add(withAuraToolPrefix(tool.name))
    }
    return names
  }

  function validateTools(rec: ModuleRecord) {
    for (const builder of rec.tools) {
      const declared =
        typeof builder.declaredNames === 'function'
          ? builder.declaredNames()
          : builder.declaredNames
      if (declared) {
        for (const name of declared) claim(rec, builder, withAuraToolPrefix(name))
      }
      for (const kind of ['private', 'group']) {
        const target = {
          platform:
            (Array.isArray(rec.def.platforms) && rec.def.platforms.find((p) => p !== '*')) ||
            'sandbox',
          botId: 'sandbox-bot',
          type: kind,
          id: '0',
        }
        let tools
        try {
          tools =
            typeof builder === 'function'
              ? builder({
                  chat: { chatId: kind + ':0', kind, userId: '0' },
                  level: 'full',
                  target,
                  sessionId: '',
                  images: [],
                  actors: () => [],
                })
              : builder
        } catch {
          continue
        }
        const seen = new Set<string>()
        for (const tool of [].concat(tools || [])) {
          if (!tool?.name) continue
          const name = withAuraToolPrefix(tool.name)
          if (seen.has(name)) throw new RegistrationConflict('AI 工具', name, rec.key, rec.key)
          seen.add(name)
          claim(rec, builder, name)
          rememberDefinition(builder, tool)
        }
      }
    }
  }
  function collect(where, sessionNative = false, allow?: (rec: ModuleRecord) => boolean) {
    const out = []
    const owners = new Map<string, ModuleRecord>()
    records: for (const rec of live.values()) {
      if (allow && !allow(rec)) continue
      const platform = where.target?.platform
      const platforms = Array.isArray(rec.def.platforms)
        ? rec.def.platforms
        : rec.source === 'user' || !sessionNative
          ? ['*']
          : []
      if (platform && !platforms.includes('*') && !platforms.includes(platform)) continue
      for (const b of rec.tools) {
        let r
        try {
          r = typeof b === 'function' ? b(where) : b
        } catch (error) {
          note(rec.key, '生成工具', error)
          continue
        }
        for (const t of [].concat(r || [])) {
          if (!t || !t.name) continue
          const name = withAuraToolPrefix(t.name)
          try {
            const existing = owners.get(name)
            if (existing && live.has(existing.key))
              throw new RegistrationConflict('AI 工具', name, existing.key, rec.key)
            claim(rec, b, name)
          } catch (error) {
            if (!(error instanceof RegistrationConflict)) throw error
            const order = [...live.keys()]
            const other = live.get(error.owner)
            if (other && order.indexOf(other.key) > order.indexOf(rec.key)) {
              onConflict(other, new RegistrationConflict('AI 工具', name, rec.key, other.key))
              claim(rec, b, name)
            } else {
              onConflict(rec, error)
              continue records
            }
          }
          owners.set(name, rec)
          const tool =
            t.output || typeof t.execute !== 'function'
              ? t.name === name
                ? t
                : { ...t, name }
              : defineTool({
                  ...t,
                  name,
                  properties: t.parameters?.properties ?? t.properties,
                  required: t.parameters?.required ?? t.required,
                })
          rememberDefinition(b, tool)
          out.push({ rec, tool })
        }
      }
    }
    return out.filter((entry) => live.get(entry.rec.key) === entry.rec)
  }
  function buildTools(where, sessionNative = false, allow?: (rec: ModuleRecord) => boolean) {
    const tools = collect(where, sessionNative, allow).map((entry) => entry.tool)
    if (where.session?.authority == null || where.chat?.kind === 'system') return tools
    const available = (tool) =>
      permits(getConfig(), where.session.authority, toolFeature(stripAuraToolPrefix(tool.name)))
    return tools.filter(available).map((tool) =>
      typeof tool.execute !== 'function'
        ? tool
        : {
            ...tool,
            execute: (args, exec) =>
              available(tool)
                ? tool.execute(args, exec)
                : { ok: false, message: '当前等级已无此工具权限。' },
          },
    )
  }
  function contextFor(args) {
    const parts = []
    // 按模块 key 排序，插件重载后顺序也不变，运行时上下文才能保持一致。
    const recs = [...live.values()].sort((a, b) =>
      a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
    )
    for (const rec of recs) {
      for (const fn of rec.contexts) {
        try {
          const raw = typeof fn === 'function' ? fn(args) : fn
          for (const item of [].concat(raw || [])) {
            const text = String(item || '').trim()
            if (text) parts.push(text)
          }
        } catch (error) {}
      }
    }
    const room = String(args?.chat?.chatId || '').trim()
    if (room && turnReminders.has(room)) {
      for (const entry of turnReminders.get(room) || []) {
        if (live.has(entry.owner) && entry.text) parts.push(entry.text)
      }
    }
    return parts.join('\n\n')
  }
  function rules(kind) {
    const out = []
    for (const rec of live.values()) {
      for (const fn of rec.rules) {
        try {
          const t = typeof fn === 'function' ? fn(kind, getConfig()) : fn
          for (const line of [].concat(t || [])) if (line) out.push(String(line))
        } catch (error) {}
      }
    }
    return out
  }
  const dshTools = () =>
    [...live.values()].flatMap((r) =>
      r.dshTools.map((t) => ({
        ...t,
        name: withAuraToolPrefix(t.name),
        module: r.moduleId,
        instance: r.instance,
      })),
    )
  return {
    ...createChatTools(getConfig, collect, note),
    toolCatalog,
    toolOwner,
    registeredNames,
    registeredToolNames,
    validateTools,
    buildTools,
    contextFor,
    addTurnReminder,
    clearTurnReminders,
    takeTurnReminders,
    rules,
    dshTools,
  }
}
