import { actionName } from './action-tools.ts'
import { existsSync } from 'node:fs'
import { rootSingleton } from '../../config/canvas/placement.ts'
import { join } from 'node:path'
import { dependencyEntries } from '../dependency-declaration.ts'
import { withAuraToolPrefix } from '../../../tools/index.ts'
import type { ModuleDef, ModuleRecord, ModuleError, UserModule } from '../loader.ts'
import { rendererInfo } from './renderers.ts'
import type { BotLike } from '../../../types/adapter/bot.ts'

interface CatalogOptions {
  configured?: (id: string) => boolean
  configError?: (key: string) => string | undefined
  bots?: () => readonly BotLike[]
  instanceOf?: (platform: string, id: string) => string | undefined
  installedDefinition: (id: string, source?: UserModule) => ModuleDef
  panelFile: (id: string, rec?: ModuleRecord, source?: UserModule) => unknown
  serviceState?: (id: string) => string | undefined
  serviceError?: (id: string) => string | undefined
  builtinDefs: ReadonlyMap<string, ModuleDef>
  live: ReadonlyMap<string, ModuleRecord>
  errors: ReadonlyMap<string, ModuleError>
  routes: ReadonlyMap<string, { id: string }>
  userSeen: ReadonlyMap<string, unknown>
  installed: ReadonlyMap<string, UserModule>
  panelRevision: (id: string) => number | undefined
  discover: () => UserModule[]
  isUserOn: () => boolean
  routesAtRoot: (id: string) => boolean
  modCfg: (id: string) => {
    enabled?: boolean
    baseEnabled?: boolean
    baseDisabled?: boolean
    configured?: boolean
    useBuiltin?: boolean
    forkedFrom?: string
    removed?: boolean
  }
  isCoreModule?: (id: string) => boolean
  revision: () => number
  publishedName?: (rec: ModuleRecord, name: string) => string
  registeredToolNames?: (rec: ModuleRecord, builder: unknown) => ReadonlySet<string> | undefined
  servicesOf?: (id: string) => string[]
  commandsOf: (id: string) => string[]
}

export function createModuleCatalog({
  installedDefinition,
  panelFile,
  serviceState,
  serviceError,
  builtinDefs,
  live,
  errors,
  routes,
  userSeen,
  installed,
  panelRevision,
  discover,
  isUserOn,
  routesAtRoot,
  modCfg,
  isCoreModule = () => false,
  revision,
  commandsOf,
  servicesOf = () => [],
  bots,
  instanceOf,
  registeredToolNames,
  publishedName = (_, name) => name,
  configured = () => true,
  configError,
}: CatalogOptions) {
  function health(id: string, kind?: string) {
    const state = serviceState?.(id) ?? (kind === 'service' ? 'untested' : undefined)
    const startupError = !live.has(id) && errors.get(id)?.message
    return {
      configError: configError?.(id) ?? (errors.get(id)?.invalidConfig ? startupError : undefined),
      serviceState: state && startupError ? 'failed' : state,
      serviceError: startupError || serviceError?.(id) || undefined,
    }
  }

  function instancesByModule() {
    const groups = new Map<string, ModuleRecord[]>()
    for (const record of live.values()) {
      if (record.key === record.moduleId) continue
      const group = groups.get(record.moduleId)
      if (group) group.push(record)
      else groups.set(record.moduleId, [record])
    }
    return groups
  }
  function status() {
    const users = new Map(discover().map((source) => [source.id, source]))
    const instances = instancesByModule()
    const connected = bots?.() ?? []

    const moduleIds = [...live.values()].map((rec) => rec.moduleId)
    const ids = [
      ...builtinDefs.keys(),
      ...[...new Set([...users.keys(), ...moduleIds])].filter((id) => !builtinDefs.has(id)).sort(),
    ]
    return ids
      .filter((id) => configured(id) && !modCfg(id).removed)
      .map((id) => {
        const b = builtinDefs.get(id)
        const u = users.get(id)
        const rec = live.get(id)

        const instanceRecs = instances.get(id) ?? []
        const def: ModuleDef = rec?.def ?? instanceRecs[0]?.def ?? installedDefinition(id, u)
        const defaults =
          def.defaults ??
          Object.fromEntries(
            (def.settings || [])
              .filter((field) => field.key && field.default !== undefined)
              .map((field) => [field.key, field.default]),
          )
        const m = modCfg(id)
        const err = errors.get(id)
        return {
          id,
          name: def.name || id,
          description: def.description || '',
          usage: def.usage || '',
          configUnavailable: def.configUnavailable === true,
          configSections: def.configSections,
          version: def.version || u?.manifest?.version || '',
          usesSubscriptions: Boolean(
            u?.manifest?.requires?.includes('subscriptions') ||
              dependencyEntries(def.inject).some(([service]) => service === 'subscriptions'),
          ),
          kind: def.kind || 'plugin',
          sidebarIcon: def.sidebarIcon || u?.manifest?.sidebarIcon,
          navigationKind: (b ? def.kind : u?.manifest?.kind) || 'plugin',
          ...health(id, def.kind),
          reusable: !rootSingleton(id) && def.reusable === true,
          scoped: def.scoped === true,
          databaseBackend:
            typeof def.openDatabaseBackend === 'function' || id === 'shangxueink/database-jsonl',
          builtin: Boolean(b),
          locked: isCoreModule(id),
          configured: m.configured !== false,
          builtinVersion: b?.version || '',
          hasUser: Boolean(u),
          localDevelopment: Boolean(u?.localDevelopment),
          community: Boolean(u && !u.localDevelopment && existsSync(join(u.dir, '.aurabot-source.json'))),
          userDir: u?.dir || '',
          safeSkipped: Boolean(u && !isUserOn()),
          running: rec ? rec.source : null,

          instances: [
            ...instanceRecs.map((item) => ({
              id: item.instance,
              key: item.key,
              running: item.source,
              ...health(item.key, def.kind),
              startedAt: item.startedAt,
              error: errors.get(item.key)?.message || '',
              errors: item.errors,
              tools: toolNames(item),
              services: servicesOf(item.key),
              commands: commandsOf(item.key),
              renderers: rendererInfo(item, connected, instanceOf),
              routes: [...routes]
                .filter(([, route]) => route.id === item.key)
                .map(([p]) => p.replace('/aurabot/api', '')),
            })),
            ...[...errors]
              .filter(([key]) => key.startsWith(id + '@') && !live.has(key))
              .map(([key, error]) => ({
                id: key.slice(id.length + 1),
                key,
                running: null,
                startedAt: null,
                ...health(key, def.kind),
                error: error.message,
                startupFailed: error.startupFailed,
                conflictWith: error.conflictWith,
                errors: [],
                tools: [],
                commands: [],
                routes: [],
              })),
          ],
          fallback: Boolean(rec?.fallback),
          enabled: m.enabled !== false,
          baseEnabled: m.baseEnabled !== false,
          baseDisabled: Boolean(m.baseDisabled),
          useBuiltin: Boolean(m.useBuiltin),
          forkedFrom: m.forkedFrom || '',
          outdated: Boolean(
            b && rec?.source === 'user' && m.forkedFrom && m.forkedFrom !== b.version,
          ),
          error: err ? err.message : '',
          startupFailed: err?.startupFailed,
          conflictWith: err?.conflictWith,
          errors: rec ? rec.errors : [],
          tools: rec ? toolNames(rec) : [],
          services: rec ? servicesOf(id) : [],
          commands: commandsOf(id),
          renderers: rec && rendererInfo(rec, connected, instanceOf),
          routes: [...routes]
            .filter(([, r]) => r.id === id)
            .map(([p]) => p.replace('/aurabot/api', '')),
          settings: (def.settings || []).map((field) =>
            field.type === 'password' ? { ...field, default: '' } : field,
          ),
          defaults: Object.fromEntries(
            Object.entries(defaults).map(([key, value]) => [
              key,
              def.settings?.some((field) => field.key === key && field.type === 'password')
                ? ''
                : value,
            ]),
          ),

          ...(panelRevision(id) && { panelRevision: panelRevision(id) }),
          panel: Boolean(panelFile(id, rec || instanceRecs[0], u)),

          routesAtRoot: routesAtRoot(id),
          tab: typeof def.tab === 'string' ? def.tab : '',
          navGroup: typeof def.navGroup === 'string' ? def.navGroup : '',
          flag:
            typeof def.flag === 'string'
              ? def.flag
              : (def.settings || []).some((f) => f?.key === 'enabled')
                ? 'enabled'
                : '',
          keepPanel: Boolean(def.keepPanel),
          startedAt: rec?.startedAt || 0,
        }
      })
  }
  function toolNames(rec: ModuleRecord) {
    const names = new Set<string>()
    if (rec.tools.length && Array.isArray(rec.def.toolNames))
      for (const name of rec.def.toolNames) names.add(withAuraToolPrefix(name))
    const probePlatform =
      (Array.isArray(rec.def.platforms) && rec.def.platforms.find((p) => p !== '*')) || 'sandbox'
    for (const b of rec.tools) {
      if (typeof b?.declaredNames === 'function') {
        try {
          for (const name of b.declaredNames() || []) names.add(withAuraToolPrefix(name))
        } catch {}
        continue
      }
      for (const name of b?.declaredNames || []) names.add(withAuraToolPrefix(name))
      const registered = registeredToolNames?.(rec, b)
      for (const name of registered || []) names.add(withAuraToolPrefix(name))
      if (b.declaredNames?.length || registered?.size) continue
      try {
        const r =
          typeof b === 'function'
            ? b({
                chat: { chatId: 'private:0', kind: 'private', userId: '0' },
                target: {
                  platform: probePlatform,
                  botId: 'sandbox-bot',
                  type: 'private',
                  id: '0',
                },
                level: 'full',
                sessionId: '',
                images: [],
                actors: () => [],
              })
            : b
        for (const t of [].concat(r || [])) if (t?.name) names.add(withAuraToolPrefix(t.name))
      } catch (error) {}
    }
    return [...new Set([...names].map(name => publishedName(rec, actionName(rec, name))))]
  }

  function summarizeModules() {
    const instances = instancesByModule()
    const liveIds = [...live.values()].map((rec) => rec.moduleId)
    const ids = new Set([
      ...builtinDefs.keys(),
      ...installed.keys(),
      ...userSeen.keys(),
      ...liveIds,
    ])
    const modules = [...ids]
      .filter((id) => configured(id) && !modCfg(id).removed)
      .sort()
      .map((id) => {
        const b = builtinDefs.get(id)
        const u = installed.get(id)
        const seen = u || userSeen.get(id)
        const rec = live.get(id)
        const instanceRecs = instances.get(id) ?? []
        const def: ModuleDef = rec?.def ?? instanceRecs[0]?.def ?? installedDefinition(id, u)
        const m = modCfg(id)
        const err = errors.get(id)
        const enabled = m.enabled !== false
        const availability = rec
          ? 'ready'
          : err
            ? 'error'
            : !enabled
              ? 'disabled'
              : b || seen
                ? 'stopped'
                : 'unloaded'
        return {
          id,
          name: def.name || id,
          tab: typeof def.tab === 'string' ? def.tab : '',
          navGroup: typeof def.navGroup === 'string' ? def.navGroup : '',
          hasSettings: Array.isArray(def.settings) && def.settings.length > 0,
          localDevelopment: Boolean(u?.localDevelopment),
          hasPanel: Boolean(def.panel),
          kind: def.kind || 'plugin',
          sidebarIcon: def.sidebarIcon || u?.manifest?.sidebarIcon,
          navigationKind: (b ? def.kind : u?.manifest?.kind) || 'plugin',
          ...health(id, def.kind),
          reusable: !rootSingleton(id) && def.reusable === true,
          scoped: def.scoped === true,
          databaseBackend:
            typeof def.openDatabaseBackend === 'function' || id === 'shangxueink/database-jsonl',
          enabled,
          baseDisabled: Boolean(m.baseDisabled),
          locked: isCoreModule(id),
          configured: m.configured !== false,
          running: rec ? rec.source : null,
          instanceCount: instanceRecs.length,
          platforms: Array.isArray(def.platforms) ? def.platforms.map(String) : [],
          availability,
          error: err && !rec ? err.message : '',
          conflictWith: err?.conflictWith,
        }
      })
    return { navigationRevision: revision(), modules }
  }

  return { status, summarizeModules }
}
