import { runPlugin } from './execution.ts'
import { linkServices } from './application.ts'
import { Context as RuntimeContext } from './runtime.ts'
import type { ElementSource } from '../../../types/core/element.ts'
import type { RouteOptions } from '../kernel/routes.ts'
import type {
  PluginContext,
  PluginContextExtras,
  ThinkOptions,
  ChatLogFacade,
  HttpHelpers,
  ModuleSendOptions,
  TextHelpers,
} from '../../../types/plugin/ctx.ts'
import type { Target } from '../../../types/core/target.ts'
import { createPluginScope } from './scope.ts'
import { type BotScopeMatcher } from './bot-scope.ts'

export interface KernelApi {
  source?: string
  signal?: AbortSignal
  legacySend?: boolean
  assertActive?: () => void
  id: string
  instanceId?: string
  instanceUuid?: string
  displayName?: string
  version: string
  apiVersion: number
  dir?: string
  log: Pick<PluginContext['logger'], 'info' | 'warn' | 'error' | 'debug'>
  core: Record<string, any>
  dsh: Record<string, any>
  settings: () => Record<string, any>
  saveSettings: (patch: any) => Record<string, any>
  setConfig: (patch: any) => unknown
  config: () => Record<string, any>
  adapterInstanceOf?: (platform: string, botId: string) => string | undefined
  registerScopeDisposer?: (fn: (matcher?: BotScopeMatcher) => void) => () => void
  use: (id: string) => Record<string, any> | null
  lazy: (id: string) => Record<string, any>
  has: (id: string) => boolean
  defineTool: (spec: any) => any
  tool: (builder: any, names?: readonly string[]) => () => void
  toolSummary: (entry: string | ((where: any) => string)) => () => void
  on: (
    event: string,
    fn: (...args: any[]) => unknown,
    options?: boolean | { prepend?: boolean },
  ) => () => void
  emit: (event: string, ...args: any[]) => void
  scheduler?: PluginContext['scheduler']
  every: (ms: number, fn: () => unknown, label?: string) => () => void
  later: (ms: number, fn: () => unknown) => () => void
  onDispose: (fn: () => unknown) => () => void
  context: (kind: import('../../../types/plugin/ctx.ts').PromptKind, id: string, entry: import('../../../types/plugin/ctx.ts').PromptEntry) => () => void
  turnReminder: (chatId: string, text: string) => () => void
  rule: (fn: any) => () => void
  pluginHome?: () => string
  tempDir: (...parts: string[]) => string
  dataDir: (...parts: string[]) => string
  deliver?: (
    target: Target,
    content: ElementSource,
    transmit: () => Promise<unknown>,
    options?: ModuleSendOptions,
  ) => Promise<unknown>
  proactive: PluginContext['proactive']
  ask: (options: any) => Promise<any>
  scopedThink?: (target: Target, prompt: string, options?: ThinkOptions) => Promise<string>
  scopedCooldown?: (target: Target, key?: string) => { retryAt: number; message?: string } | null
  think: (prompt: string, options?: ThinkOptions) => Promise<string>
  thinkCooldown: (key?: string) => { retryAt: number; message?: string } | null
  chatLog: ChatLogFacade
  http: Pick<HttpHelpers, 'body' | 'raw' | 'query' | 'send'>
  media: PluginContext['media']
  turnFromOwner: (sessionId: string) => boolean
  text: TextHelpers
  route: (
    path: string,
    handler: (req: any, res: any) => unknown,
    options: RouteOptions,
  ) => () => void
}

export function contextBindings(api: KernelApi, extras: PluginContextExtras, existing?: RuntimeContext) {
  const host = extras.hostContext ?? new RuntimeContext()
  let native = existing
  if (!native) {
    const unlink = !extras.hostContext && extras.services && linkServices(host, extras.services)
    const fork = host.plugin(() => {})
    native = fork.ctx
    api.onDispose(() => {
      fork.dispose()
      if (!extras.hostContext) {
        unlink?.()
        return host.stop()
      }
    })
  }
  const ctx = {} as PluginContext
  const value = (key: string, v: unknown) =>
    Object.defineProperty(ctx, key, {
      enumerable: true,
      configurable: true,
      writable: true,
      value: v,
    })
  const getter = (key: string, get: () => unknown) =>
    Object.defineProperty(ctx, key, {
      enumerable: true,
      configurable: true,
      get,
    })

  const lifetime = api.signal ?? new AbortController().signal
  const scope = createPluginScope(lifetime)
  const readRoot = () => (extras.rootConfig ? extras.rootConfig() : api.config())
  const runHere = <T>(fn: () => T) => extras.record ? runPlugin(extras.record, fn) : fn()
  const sessionFilter = extras.groupFilter
    ? (session: any) => extras.groupFilter(session) && (!extras.sessionFilter || extras.sessionFilter(session))
    : extras.sessionFilter
  return {
    api, extras, existing, host, native, ctx, value, getter, lifetime, scope, readRoot, runHere, sessionFilter,
  }
}

export type ContextBindings = ReturnType<typeof contextBindings>
