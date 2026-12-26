import { runPlugin } from '../context/execution.ts'
import { instanceHome, instanceUuid } from '../../store/instance-data.ts'
import { promptBlock } from './prompts.ts'
import { cacheDirectory } from '../../store/temp.ts'
import { compareVersions } from '../../runtime/update.ts'
import { createHash } from 'node:crypto'
import { roomKey } from '../../bot/room.ts'
import { boundPersona } from '../../../persona/bindings.ts'
import { withAuraToolPrefix } from '../../../tools/index.ts'
import type { ChatLogFacade, ModuleSendOptions } from '../../../types/plugin/ctx.ts'
import type { ElementSource } from '../../../types/core/element.ts'
import type { Target } from '../../../types/core/target.ts'
import { pluginSettings } from './settings.ts'
import { resolveBotRef } from '../../bot/ref.ts'
import { withActiveBot, type BotScopeMatcher } from '../context/bot-scope.ts'
import type { ModuleRoutes, RouteOptions } from './routes.ts'

import {
  existsSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
  readlinkSync,
  lstatSync,
  unlinkSync,
} from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { organized, storageRoot } from '../../store/layout.ts'
import { API_VERSION, BUILTIN_DIR, INSTANCE_RE } from '../loader.ts'
import type { ModuleDef, ModuleRecord } from '../loader.ts'
import { deepMerge, isObj, lazyProxy } from './util.ts'
import { scopeCoreForModule } from '../governance.ts'
import { dataDir, pluginDataDir } from '../../store/index.ts'
import { defineTool } from '../../../tools/index.ts'
import { personaScope, personaNow } from '../../../persona/personas.ts'
import { PERSONA_MEMORY_MODULE } from '../privileged.ts'
import { sessionOwner } from '../../llm/session-turn.ts'
import { cleanOutboundText, isSilence, stripMarkdown } from '../../../chat/reply/index.ts'
import { reallySent } from '../../message/receipt.ts'
import { fetchImage } from '../../net/index.ts'
import { imageSize, mimeOf } from '../../message/media/inspect.ts'

export interface ThinkOptions {
  title?: string
  key?: string
  timeoutMs?: number
  noTools?: boolean
  level?: string
}

export interface ApiDeps {
  scheduler: ReturnType<typeof import('./scheduler.ts').createScheduler>
  chatLog?: ChatLogFacade
  deliverModule?: (
    id: string,
    target: Target,
    content: ElementSource,
    send: () => Promise<unknown>,
    options?: ModuleSendOptions,
  ) => Promise<unknown>
  logger: { child(name: string): any }
  core: Record<string, any>
  getConfig: () => Record<string, any>
  allows: (owner: string, input: unknown) => boolean
  isEnabled: (id: string) => boolean
  isUserOn: () => boolean
  ctx: Record<string, any>
  setConfig: (patch: Record<string, any>) => unknown
  version: string
  live: Map<string, ModuleRecord>
  routes: ModuleRoutes
  subscribe: (
    owner: string,
    event: string,
    listener: (...args: unknown[]) => unknown,
    options?: boolean | { prepend?: boolean },
  ) => () => void
  builtinDefs: Map<string, ModuleDef>
  personaMemoryRuntime?: {
    forModule(active: () => boolean, track: (off: () => void) => unknown): unknown
  } | null
  isDisposed: () => boolean
  note: (key: string, label: string, error: unknown) => void
  cleanup: (fn: () => void) => void
  remove: (list: unknown[], item: unknown) => void
  exportsOf: (id: string, caller: string) => Record<string, any> | null
  hasModule: (id: string) => boolean
  routesAtRoot: (id: string) => boolean
  emit: (event: string, ...args: unknown[]) => unknown
  registerScopeDisposer?: (fn: (matcher?: BotScopeMatcher) => void) => () => void
  addTurnReminder?: (owner: string, chatId: string, text: string) => () => void
}

function freezeTree(value: unknown) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return
  for (const child of Object.values(value)) freezeTree(child)
  Object.freeze(value)
}

function thoughtKey(instance: string, room: string, persona: string, key = '') {
  return createHash('sha256')
    .update(JSON.stringify([instance, room, persona, key]))
    .digest('hex')
    .slice(0, 32)
}

export function createApi(deps: ApiDeps) {
  const snapshots = new WeakMap<object, Record<string, any>>()
  const snapshot = (cfg: Record<string, any>) => {
    let view = snapshots.get(cfg)
    if (!view) {
      view = structuredClone(cfg)
      if (view.ext) delete view.ext.filter
      freezeTree(view)
      snapshots.set(cfg, view)
    }
    return view
  }
  const {
    logger,
    core,
    getConfig,
    setConfig,
    version,
    live,
    routes,
    subscribe,
    builtinDefs,
    personaMemoryRuntime,
    isDisposed,
    note,
    cleanup,
    remove,
    exportsOf,
    hasModule,
    routesAtRoot,
    emit,
    isEnabled,
    isUserOn,
    ctx,
  } = deps

  function makeApi(id: string, source: string, rec: ModuleRecord) {
    const mlog = logger.child(id)
    const active = () => !isDisposed() && !rec.stopped && live.get(rec.key) === rec
    const writable =
      (label, fn, allowed = active) =>
      (...args) => {
        if (!allowed()) {
          const error = new Error(`模块「${rec.key}」已停止，不能调用 ${label}`)
          mlog.warn(error.message)
          throw error
        }
        return fn(...args)
      }
    const guard = (label, fn) =>
      function (this: unknown, ...args) {
        if (!active()) return
        try {
          const r = runPlugin(rec, () => fn.apply(this, args))
          if (r && typeof r.then === 'function')
            return r.catch((error) => {
              note(rec.key, label, error)
              throw error
            })
          return r
        } catch (error) {
          note(rec.key, label, error)
          throw error
        }
      }
    const track = (off) => {
      if (typeof off !== 'function') return off
      let pending = true
      const release = () => {
        if (!pending) return
        pending = false
        remove(rec.offs, release)
        return off()
      }
      if (active()) rec.offs.push(release)
      else cleanup(release)
      return release
    }

    const tasks = new Set<Promise<unknown>>()
    const runTimer = (fn: () => unknown, label: string) => {
      if (!active()) return
      const task = personaScope.run(personaNow(getConfig()), () =>
        Promise.resolve()
          .then(() => (active() ? runPlugin(rec, fn) : undefined))
          .catch((error) => {
            if (active()) note(rec.key, label, error)
            throw error
          }),
      )
      tasks.add(task)
      void task.then(
        () => tasks.delete(task),
        () => tasks.delete(task),
      )
      return task
    }
    const scheduler = deps.scheduler.bind(rec.key, track, runTimer)
    const delays = deps.scheduler.bind(rec.key, track, runTimer, true)
    track(() => (tasks.size ? Promise.allSettled(tasks) : undefined))

    const prefix = rec.instance
      ? `/ext/${id}/i/${rec.instance}`
      : routesAtRoot(id)
        ? ''
        : `/ext/${id}`
    const def = rec.def
    const config = pluginSettings(
      def,
      rec.instance,
      () => getConfig().ext?.[id] ?? {},
      (message) => mlog.warn(`模块「${rec.key}」配置无效，沿用上次有效配置：${message}`),
    )
    const canUpdateConfig = () => active() || Boolean(rec.cleaning && !live.has(rec.key))
    const updateRoot = (patch) => {
      const current = getConfig()
      const next =
        typeof patch === 'function' ? patch(structuredClone(snapshot(current))) : deepMerge(current, patch)
      const ext = { ...next.ext }
      if (current.ext?.filter !== undefined) ext.filter = current.ext.filter
      else delete ext.filter
      setConfig({ ...next, ext, enabled: current.enabled, modules: current.modules })
      return snapshot(getConfig())
    }
    const setModuleConfig = writable('setConfig', updateRoot, canUpdateConfig)

    const setCoreConfig = writable(
      'core.setConfig',
      (patch) => {
        if (!isObj(patch)) throw new TypeError('core.setConfig 需要配置对象')
        return updateRoot(patch)
      },
      canUpdateConfig,
    )

    const bridgeActive = () => active() && isUserOn() && isEnabled(id)
    const personaMemoryBridge =
      id === PERSONA_MEMORY_MODULE && bridgeActive()
        ? personaMemoryRuntime?.forModule(bridgeActive, track)
        : undefined
    const scopedCore = scopeCoreForModule(core, id, setCoreConfig, {
      get personaMemoryBridge() {
        return bridgeActive() ? personaMemoryBridge : undefined
      },
    })
    const suffix = rec.instance ? [id, 'instances', rec.instance] : [id]
    const profile = storageRoot()
    const uuid = instanceUuid(profile, id, rec.instance)
    let home: string
    const pluginHome = () => {
      if (home) return home
      const root = uuid ? instanceHome(profile, id, uuid) : dataDir('module-homes', ...suffix)
      if (!uuid) mkdirSync(root, { recursive: true })
      const link = (path: string, destination: string) => {
        const oldRoot = storageRoot()
        const target = relative(oldRoot, destination).split(/[\\/]/)
        if (
          organized() &&
          target[0] === 'data' &&
          ['plugins', 'modules'].includes(target[1]) &&
          lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()
        ) {
          const old = join(
            oldRoot,
            target[1] === 'plugins' ? 'modules-data' : 'modules',
            ...target.slice(2),
          )
          const previousData = join(oldRoot, 'data/plugins', ...suffix)
          const priorLayout = join(oldRoot, 'modules-data', ...suffix)
          const localData = join(oldRoot, 'data/plugins', '@local', ...suffix)
          const actual = resolve(readlinkSync(path))
          if (
            actual !== resolve(destination) &&
            (actual === old ||
              actual === previousData ||
              actual === priorLayout ||
              actual === localData)
          )
            unlinkSync(path)
        }
        if (!existsSync(path))
          symlinkSync(destination, path, process.platform === 'win32' ? 'junction' : 'dir')
        if (realpathSync(path) !== realpathSync(destination)) throw Error('插件目录映射不一致')
      }
      if (!uuid) {
        const legacy = pluginDataDir(id, rec.instance)
        mkdirSync(legacy, { recursive: true })
        link(join(root, 'data'), legacy)
      }

      const assets = join(rec.dir || join(BUILTIN_DIR, id), 'dist')
      const dist = join(root, 'dist')
      if (source === 'user' && lstatSync(dist, { throwIfNoEntry: false })?.isSymbolicLink()) {
        const previous = resolve(root, readlinkSync(dist))
        if (basename(previous) === 'dist' && previous !== resolve(assets)) unlinkSync(dist)
      }
      if (existsSync(assets)) link(dist, assets)
      return (home = root)
    }
    const api = {
      signal: rec.lifetime.signal,
      assertActive: writable('插件接口', () => {}),
      id,
      instanceId: rec.key,
      instanceUuid: uuid,
      displayName: def.name || id,
      source,

      dir: rec.dir || join(BUILTIN_DIR, id),
      legacySend:
        source === 'user' &&
        typeof def.minPluginVersion === 'string' &&
        Boolean(def.minPluginVersion) &&
        compareVersions(def.minPluginVersion, '2.0.0-beta.20') <= 0,
      apiVersion: API_VERSION,
      version,
      log: mlog,

      config: () => snapshot(getConfig()),
      setConfig: setModuleConfig,
      settings: config.settings,
      adapterInstanceOf: (platform: string, botId: string) =>
        core.adapters?.instanceOf?.(platform, botId),
      registerScopeDisposer: deps.registerScopeDisposer,
      saveSettings: writable('saveSettings', (patch) => {
        const cfg = getConfig()
        const next = config.update(patch)
        setConfig({ ...cfg, ext: { ...cfg.ext, [id]: next } })
        return config.settings()
      }),
      pluginHome,
      dataDir: (...parts) => {
        const root = join(pluginHome(), 'data')
        const path = join(root, ...parts)
        const rel = relative(root, path)
        if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep))
          throw Error('路径超出当前插件实例的数据目录')
        return path
      },
      tempDir: (...parts) => join(cacheDirectory('plugins', ...suffix), ...parts),

      use: (other) => exportsOf(other, rec.key),
      lazy: (other) => lazyProxy(() => exportsOf(other, rec.key)),
      has: (other) => hasModule(other),
      core: scopedCore,
      dsh: ctx,

      toolSummary: (entry: string | ((where: any) => string)) => {
        if (typeof entry !== 'function' && !(typeof entry === 'string' && entry.trim()))
          throw Error('工具概览需要一句话或返回一句话的函数')
        const summary =
          typeof entry === 'function' ? (where) => withActiveBot(where, () => entry(where)) : entry
        rec.toolSummary = summary
        return () => {
          if (rec.toolSummary === summary) delete rec.toolSummary
        }
      },
      tool: (builder, names?: readonly string[] | (() => readonly string[])) => {
        if (
          names !== undefined &&
          typeof names !== 'function' &&
          (!Array.isArray(names) || names.some((name) => typeof name !== 'string' || !name.trim()))
        )
          throw new Error('工具名称声明需要非空字符串数组或返回字符串数组的函数')
        const wrapTool = (item: any, where: any) => {
          if (!item || typeof item !== 'object' || typeof item.execute !== 'function') return item
          return new Proxy(item, {
            get(target, prop, receiver) {
              if (prop === 'execute') {
                return function (this: unknown, ...args: any[]) {
                  if (!deps.allows(rec.key, where))
                    return { ok: false, message: '当前会话不在工具所属分组的范围内。' }
                  const botRef = resolveBotRef(where) ?? resolveBotRef(args[1])
                  return runPlugin(rec, () => botRef
                    ? withActiveBot(botRef, () => target.execute.apply(target, args))
                    : target.execute.apply(target, args))
                }
              }
              const val = Reflect.get(target, prop, receiver)
              return typeof val === 'function' ? val.bind(target) : val
            },
          })
        }

        const declaredNames =
          typeof names === 'function'
            ? () =>
                [...(names() || [])]
                  .filter((n) => typeof n === 'string' && n.trim())
                  .map(withAuraToolPrefix)
            : names
              ? [...names].map(withAuraToolPrefix)
              : undefined
        const registration = Object.assign(
          (where) => {
            const built = withActiveBot(where, () =>
              typeof builder === 'function' ? builder(where) : builder,
            )
            return Array.isArray(built)
              ? built.map((item) => wrapTool(item, where))
              : wrapTool(built, where)
          },
          { declaredNames },
        )
        rec.tools.push(registration)
        return () => remove(rec.tools, registration)
      },
      defineTool,
      context: (kind, id, entry) => {
        const block = promptBlock(rec.key, kind, id, typeof entry === 'function'
          ? (args) => withActiveBot(args, () => entry(args))
          : entry)
        if (rec.contexts.some((item) => item.name === block.name))
          throw Error('提示词分区重复：' + block.name)
        rec.contexts.push(block)
        return track(() => remove(rec.contexts, block))
      },
      turnReminder: (chatId: string, text: string) =>
        deps.addTurnReminder?.(rec.key, chatId, text) ?? (() => {}),
      rule: (fn) => {
        const wrapped =
          typeof fn === 'function'
            ? (kind: any, cfg: any) => withActiveBot(kind, () => fn(kind, snapshot(cfg)))
            : fn
        rec.rules.push(wrapped)
        return () => remove(rec.rules, wrapped)
      },
      on: (event, fn, options?) => {
        const handler =
          event === 'config'
            ? (next, previous) =>
                fn(
                  isObj(next) ? snapshot(next) : next,
                  isObj(previous) ? snapshot(previous) : previous,
                )
            : fn
        return track(subscribe(rec.key, event, guard(`事件 ${event}`, handler), options))
      },
      emit: writable('emit', (event, ...args) => emit(event, ...args)),

      scheduler,
      every: (ms, fn, label = '定时任务') =>
        scheduler.every(label, Math.max(1, Number(ms) || 1), () => fn()),
      later: (ms, fn) =>
        delays.at('延时任务', Date.now() + Math.max(0, Number(ms) || 0), () => fn()),
      route: (path, handler, options: RouteOptions) => {
        if (!active()) return () => {}
        if (options.access != null && options.access !== 'panel')
          throw new Error('路由 access 只支持 panel')
        const full = '/aurabot/api' + prefix + (String(path).startsWith('/') ? path : '/' + path)
        return track(
          routes.register(full, rec.key, options.method, {
            handler: guard(`接口 ${path}`, handler),
            access: options.access ?? null,
          }),
        )
      },
      onDispose: (fn) => track(fn),
      deliver: writable('sendTo', (target, content, transmit, options) =>
        deps.deliverModule
          ? deps.deliverModule(id, target, content, transmit, options)
          : transmit(),
      ),

      ask: writable('ask', (opts) =>
        core.ask(typeof opts === 'string' ? { text: opts, module: id } : { ...opts, module: id }),
      ),
      think: writable('think', (prompt, opts: ThinkOptions = {}) =>
        core.hub.runSystemTurn(`ext-${id}`, opts.title || def.name || id, String(prompt), opts),
      ),
      scopedThink: writable(
        'think',
        (target: Target, prompt: string, options: ThinkOptions = {}) => runPlugin(rec, async () => {
          const scope = core.hub.backgroundScope?.(target)
          if (core.hub.backgroundScope && !scope) throw Error('当前分组不能访问目标会话')
          const persona = scope?.persona ?? boundPersona(getConfig(), target)
          const room = roomKey(target)
          const key = thoughtKey(rec.key, room, scope?.identity ?? persona, options.key)
          const out = await personaScope.run(persona, () =>
            core.hub.runRoomSystemTurn(room, 'ext-' + id, options.title || def.name || id, prompt, {
              ...options,
              key,
              roomTarget: target,
            }),
          )
          if (!active() || (scope ? core.hub.backgroundScope(target)?.identity !== scope.identity :
            boundPersona(getConfig(), target) !== persona))
            throw Error('插件或会话人格已更改')
          await personaScope.run(persona, () =>
            deps.chatLog?.append(
              target,
              'bot',
              '【' + (def.name || id) + ' 后台记录】' + [prompt, out].filter(Boolean).join('\n'),
            ),
          )
          return String(out ?? '')
        }),
      ),
      scopedCooldown: (target: Target, subkey?: string) => runPlugin(rec, () => {
        const scope = core.hub.backgroundScope?.(target)
        if (core.hub.backgroundScope && !scope) return null
        const room = roomKey(target)
        return core.hub.roomSystemCooldown(room, 'ext-' + id, {
          key: thoughtKey(rec.key, room, scope?.identity ?? boundPersona(getConfig(), target), subkey),
        })
      }),
      thinkCooldown: (key = '') => core.hub.systemSessionCooldown?.(`ext-${id}`, { key }) ?? null,
      chatLog: deps.chatLog && {
        read: (target, day) => runPlugin(rec, () => deps.chatLog!.read(target, day)),
        append: (target, who, text, userId) => runPlugin(rec, () => deps.chatLog!.append(target, who, text, userId)),
      },
      http: core.http,
      media: {
        download: (url: string, maxBytes: number) => {
          if (!/^https?:\/\//i.test(url)) throw new Error('图片需要 HTTP 地址')
          return fetchImage(url, { maxBytes, allowLocal: false, signal: rec.lifetime.signal })
        },
        inspect: (bytes: Buffer) => ({ ...imageSize(bytes), mime: mimeOf(bytes) }),
      },
      turnFromOwner: (sessionId) =>
        sessionOwner(sessionId) ?? Boolean(core.hub.turnSendersAllOwner?.(String(sessionId || ''))),
      text: {
        clean: (value, label = id) =>
          stripMarkdown(
            cleanOutboundText(value, { warn: (message) => mlog.warn(`${label}：${message}`) }),
          ).trim(),
        isSilence,
        sent: reallySent,
      },

      proactive: {
        get available() {
          return Boolean(core.outbound && typeof core.outbound.submit === 'function')
        },
        submit: writable('proactive.submit', (input = {}) => {
          const svc = core.outbound
          if (!svc || typeof svc.submit !== 'function')
            return { deliveryId: null, state: 'unsupported' }
          return svc.submit({ ...(input || {}), moduleId: id })
        }),
        statusOf: writable('proactive.statusOf', (deliveryId) => {
          const svc = core.outbound
          if (!svc || typeof svc.statusOf !== 'function') return null
          return svc.statusOf(deliveryId)
        }),
      },
      dshTool: (tool) => {
        if (!active()) return () => {}
        rec.dshTools.push(tool)
        core.bridge?.refresh()
        return () => {
          remove(rec.dshTools, tool)
          core.bridge?.refresh()
        }
      },
    }
    return api
  }

  return makeApi
}
