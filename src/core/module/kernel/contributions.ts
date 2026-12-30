import { modelAction, actionName, actionEntries, actionCatalog, actionPreview, type ToolInfo } from './action-tools.ts'
import { policyContributor } from './chat-policy.ts'
import { originalToolName } from '../../../tools/instance.ts'
import { inspectName, instanceToolName, toolConfigPath } from './tool-instance.ts'
import { roomKey } from '../../bot/room.ts'
import {
  createChatTools, loaderName, directoryHelp, deferredTool, toolDirectoryLine, canInspectTools,
  inspectionHelp, inspectionParameters, directoryParameters,
} from './chat-tools.ts'
import { mainTool } from '../../../tools/chat-visibility.ts'
import { isSchema } from '../../config/shape/schema.ts'
import { RegistrationConflict } from '../conflict.ts'
import { defineTool, toolResultSchema, withAuraToolPrefix, stripAuraToolPrefix } from '../../../tools/index.ts'
import { permits, permitsTool, toolFeature } from '../../config/permissions.ts'
import type { ModuleRecord } from '../loader.ts'
import type { AurabotConfig } from '../../config/shape/defaults.ts'

type CatalogBot = { platform: string; id: string; status: string; selfId?: string }
type ChatPreview = (room: string, user: string) => { utilities: ToolInfo[]; task?: ToolInfo } | undefined

export function createContributions(
  live: ReadonlyMap<string, ModuleRecord>,
  getConfig: () => AurabotConfig,
  onConflict: (rec: ModuleRecord, error: RegistrationConflict) => void,
  note: (key: string, label: string, error: unknown) => void,
  allows: (owner: string, input: unknown) => boolean = () => true,
  uuidOf: (key: string) => string | undefined = () => undefined,
) {
  const claims = new WeakMap<ModuleRecord, Map<unknown, Set<string>>>()
  const collisions = new WeakMap<ModuleRecord, Set<string>>()
  function mark(rec: ModuleRecord, name: string) {
    if (!collisions.has(rec)) collisions.set(rec, new Set())
    collisions.get(rec)!.add(name)
  }
  function publishedName(rec: ModuleRecord, name: string) {
    return collisions.get(rec)?.has(name) ? instanceToolName(name, rec, uuidOf(rec.key)) : name
  }
  function actionToolName(rec: ModuleRecord, name: string) {
    return publishedName(rec, actionName(rec, withAuraToolPrefix(name)))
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
      summary: tool.summary,
      always: tool.always,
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

  function catalogSources(bots: readonly CatalogBot[], model = false, preview?: ChatPreview) {
    const config = getConfig()
    const accounts = bots.filter(bot => bot.status === 'online')
    const offline = accounts.length === 0
    // A fresh preview only counts definitions actually returned by a builder. A declared name
    // may require a live account or belong to a different mode. Keep those in the full catalog.
    const targets: readonly CatalogBot[] = offline && model
      ? [{ platform: 'sandbox', id: 'sandbox-bot', status: 'offline' }] : accounts
    const sessions = targets.flatMap((bot) => {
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
        const chatId = roomKey(target)
        const extra = !offline ? preview?.(chatId, userId) : undefined
        return {
          target, selfId: bot.selfId, extra,
          level: 'full',
          chat: {
            chatId,
            kind,
            userId,
            groupId: kind === 'group' ? target.id : '',
          },
          sessionId: '',
          session: { authority: 5, userId, participantRanks: [5], participantIds: [userId],
            bot: { id: bot.id, platform: bot.platform, selfId: bot.selfId },
            platformTurn: true, privateOwner: kind === 'private' && userId !== '0', separateTasks: config.separateTasks },
          actors: () => [userId],
          images: [],
        }
      })
    })
    const sources = [...live.values()].filter(rec => !rec.stopped).map((rec) => {
      const items = rec.tools.flatMap((builder) => {
        const available = new Map<string, ToolInfo>()
        const names = new Set(model ? [] : activeToolNames(rec, builder))
        for (const { extra, ...where } of sessions) {
          const platforms = rec.def.platforms
          if (Array.isArray(platforms) && !platforms.includes('*') && !platforms.includes(where.target.platform)) continue
          let specs
          try {
            const context = rec.moduleId === 'chat' && extra ? { ...where, chatUtilities: extra.utilities } : where
            specs = typeof builder === 'function' ? builder(context) : builder
          } catch {
            continue
          }
          for (const tool of [].concat(specs || [])) {
            if (!tool?.name) continue
            const name = withAuraToolPrefix(tool.name)
            if (model && (!mainTool(name, where.session, true) ||
              !permitsTool(config, where.session.authority, stripAuraToolPrefix(name),
                where.target, where.session.userId))) continue
            names.add(name)
            if (model) available.set(name, { name, summary: tool.summary, description: tool.description, always: tool.always })
            else if (rec.moduleId === 'chat' && extra) available.set(name, tool)
            else rememberDefinition(builder, tool)
          }
        }
        return [...names].map(name => ({ ...(available.get(name) ?? information.get(builder)?.get(name)), name }))
      })
      return { rec, items }
    })
    return { sources, sessions, offline }
  }

  function frameworkTools({ sources, sessions }: ReturnType<typeof catalogSources>, hasDirectory: boolean) {
    const tools: ToolInfo[] = []
    if (sessions.some(where => canInspectTools(where, getConfig())) && sources.some(({ rec, items }) =>
      items.length && rec.moduleId !== 'filter' && uuidOf(rec.key) && isSchema(rec.def.config)))
      tools.push({ name: inspectName, description: inspectionHelp, input: inspectionParameters(), output: toolResultSchema() })
    if (hasDirectory)
      tools.push({ name: loaderName, description: directoryHelp, input: directoryParameters(), output: toolResultSchema() })
    const task = sessions.find(where => where.extra?.task)?.extra.task
    if (task) tools.push(task)
    return tools
  }

  function toolCatalog(bots: readonly CatalogBot[] = [], preview?: ChatPreview) {
    const sample = catalogSources(bots, false, preview)
    const tools = sample.sources.flatMap(({ rec, items }) =>
      actionCatalog(rec, items, publishedName).map(({ summary, always, ...item }) => ({
        moduleId: rec.moduleId, instance: rec.key, plugin: rec.def.name || rec.moduleId, ...item,
        ...(rec.moduleId === 'chat' && { readOnly: true }),
      })))
    if (!preview) return tools
    const hasDirectory = sample.sources.some(({ rec, items }) =>
      actionPreview(rec, items, publishedName).some(tool => deferredTool(rec, tool)))
    const runtime = frameworkTools(sample, hasDirectory).map(item =>
      ({ ...item, moduleId: '', instance: '', plugin: '框架', readOnly: true }))
    return [...tools, ...runtime]
  }

  function modelToolCatalog(bots: readonly CatalogBot[] = [], preview?: ChatPreview) {
    const sample = catalogSources(bots, true, preview)
    const { sources, sessions, offline } = sample
    const resident: Array<{ name: string; description: string; instance: string; plugin: string }> = []
    const groups: Array<{ instance: string; plugin: string; description: string; names: string[] }> = []
    for (const { rec, items } of sources) {
      const owner = { instance: rec.key, plugin: rec.def.name || rec.moduleId }
      const tools = actionPreview(rec, items, publishedName)
      const folded = tools.filter(tool => deferredTool(rec, tool))
      for (const item of tools) {
        if (deferredTool(rec, item)) continue
        resident.push({ ...owner, name: item.name, description: item.description || item.summary || '' })
      }
      if (!folded.length) continue
      const platforms = rec.def.platforms
      const where = sessions.find(({ target }) => !Array.isArray(platforms) ||
        platforms.includes('*') || platforms.includes(target.platform))
      groups.push({
        ...owner,
        description: toolDirectoryLine(rec, folded, where, note),
        names: [...new Set(folded.flatMap(t => [t.name, ...t.shortNames]))],
      })
    }
    for (const { name, description } of frameworkTools(sample, groups.length > 0)) {
      resident.push({ plugin: '框架', instance: '', name, description: description || '' })
    }
    return { resident, groups, offline }
  }

  function claim(rec: ModuleRecord, builder: unknown, name: string) {
    const shared = actionName(rec, name)
    const model = modelAction(rec, name)?.group ?? shared
    if ([name, shared].some(key => key === loaderName || key === inspectName || originalToolName(key) !== key))
      throw new RegistrationConflict('AI 工具', name, 'aurabot', rec.key)
    let entries = claims.get(rec)
    if (!entries) claims.set(rec, (entries = new Map()))
    if (entries.get(builder)?.has(name)) return
    for (const other of live.values()) {
      if (other !== rec && other.source === 'builtin' && rec.source === 'builtin' &&
          other.moduleId === rec.moduleId && (rec.moduleId === 'chat' || rec.moduleId === 'persona')) continue
      for (const [factory, names] of claims.get(other) ?? []) {
        if (!other.tools.includes(factory)) continue
        if (other === rec && [...names].some(key => key !== name && (key === shared || actionName(other, key) === name)))
          throw new RegistrationConflict('AI 工具', shared, other.key, rec.key)
        if (other !== rec && [...names].some(key => (modelAction(other, key)?.group ?? actionName(other, key)) === model)) {
          mark(other, model)
          mark(rec, model)
        }
        if (other !== rec && [...names].some(key => actionName(other, key) === shared)) {
          mark(other, shared)
          mark(rec, shared)
        }
        if ((other === rec && factory === builder) || !names.has(name)) continue
        if (other === rec) throw new RegistrationConflict('AI 工具', name, other.key, rec.key)
        mark(other, name)
        mark(rec, name)
      }
    }
    if (!entries.has(builder)) entries.set(builder, new Set())
    entries.get(builder)!.add(name)
  }
  function registeredToolNames(rec: ModuleRecord, builder): ReadonlySet<string> | undefined {
    return claims.get(rec)?.get(builder)
  }

  function activeToolNames(rec: ModuleRecord, builder): string[] {
    if (typeof builder.declaredNames === 'function') {
      try {
        return Array.from(builder.declaredNames(), withAuraToolPrefix)
      } catch {}
    }
    return [...registeredToolNames(rec, builder) ?? []]
  }

  function toolOwner(name: string) {
    const full = withAuraToolPrefix(name)
    for (const rec of live.values()) {
      if (
        rec.tools.some((builder) => [...registeredToolNames(rec, builder) ?? []].some(name => actionToolName(rec, name) === full || publishedName(rec, name) === full ||
          publishedName(rec, modelAction(rec, name)?.group ?? name) === full)) ||
        rec.dshTools?.some((tool) => withAuraToolPrefix(tool.name) === full) ||
        (rec.tools.length &&
          Array.isArray(rec.def.toolNames) &&
          rec.def.toolNames.some((tool) => actionToolName(rec, tool) === full))
      )
        return rec.moduleId
    }
  }

  function registeredNames() {
    const names = new Set<string>()
    for (const rec of live.values()) {
      if (rec.tools.length && Array.isArray(rec.def.toolNames))
        for (const name of rec.def.toolNames) names.add(actionToolName(rec, name))
      for (const builder of rec.tools) {
        for (const name of activeToolNames(rec, builder)) {
          names.add(actionToolName(rec, name))
          const model = modelAction(rec, name)
          if (model) names.add(publishedName(rec, model.group))
        }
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
    records: for (const rec of live.values()) {
      if (!policyContributor(rec, where)) continue
      if (!allows(rec.key, where) || allow && !allow(rec)) continue
      const platform = where.target?.platform
      const platforms = Array.isArray(rec.def.platforms)
        ? rec.def.platforms
        : rec.source === 'user' || !sessionNative
          ? ['*']
          : []
      if (platform && !platforms.includes('*') && !platforms.includes(platform)) continue
      const seen = new Set<string>()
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
            if (seen.has(name)) throw new RegistrationConflict('AI 工具', name, rec.key, rec.key)
            seen.add(name)
            claim(rec, b, name)
          } catch (error) {
            if (!(error instanceof RegistrationConflict)) throw error
            onConflict(rec, error)
            continue records
          }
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
    return out.filter(({ rec }) => live.get(rec.key) === rec).map(({ rec, tool }) => {
      const base = tool.name
      const name = publishedName(rec, base)
      const uuid = uuidOf(rec.key)
      const path = uuid && toolConfigPath(uuid)
      const active = () => live.get(rec.key) === rec && !rec.stopped && !rec.lifetime?.signal.aborted &&
        uuidOf(rec.key) === uuid && (!uuid || toolConfigPath(uuid) === path) &&
        publishedName(rec, base) === name && allows(rec.key, where)
      return { rec, base, uuid, active, tool: name === base ? tool : { ...tool, name } }
    })
  }
  function buildTools(where, sessionNative = false, allow?: (rec: ModuleRecord) => boolean) {
    const tools = collect(where, sessionNative, allow)
    const available = ({ base }) => where.session?.authority == null || where.chat?.kind === 'system' ||
      permits(getConfig(), where.session.authority, toolFeature(stripAuraToolPrefix(base)), where.target, where.session.userId)
    const filtered = tools.filter(available).map(entry => ({
      ...entry, active: () => entry.active() && available(entry),
    }))
    return (where.viaCommand ? filtered : actionEntries(filtered, publishedName)).map(entry => {
      const { rec, tool } = entry
      if (typeof tool.execute !== 'function') return tool
      return {
        ...tool,
        execute: (args, exec) =>
          entry.active() && (!allow || allow(rec))
            ? tool.execute(args, exec)
            : { ok: false, message: '工具已不可用或当前等级已无此工具权限。' },
      }
    })
  }
  const ordered = () => [...live.values()].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  function promptBlocks(kind: import('../../../types/plugin/ctx.ts').PromptKind) {
    return ordered().flatMap((rec) => rec.contexts
      .filter((block) => block.kind === kind)
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      .map((block) => ({
        name: block.name,
        read(args) {
          if (!policyContributor(rec, args)) return ''
          if (args?.task || !allows(rec.key, args)) return ''
          if (live.get(rec.key) !== rec || !rec.contexts.includes(block)) return ''
          try {
            return block.read(args)
          } catch (error) {
            note(rec.key, '提示词 ' + block.name, error)
            return ''
          }
        },
      })))
  }
  function contextFor(args) {
    return promptBlocks('context').map((block) => block.read(args)).filter(Boolean).join('\n\n')
  }
  function rules(kind) {
    const out = []
    for (const rec of ordered()) {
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
    ...createChatTools(getConfig, collect, note, publishedName),
    toolCatalog,
    modelToolCatalog,
    toolOwner,
    registeredNames,
    registeredToolNames,
    publishedName,
    validateTools,
    buildTools,
    promptBlocks,
    contextFor,
    addTurnReminder,
    clearTurnReminders,
    takeTurnReminders,
    rules,
    dshTools,
  }
}
