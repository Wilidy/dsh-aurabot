import type { ChatLogFacade, ModuleSendOptions } from '../../../types/plugin/ctx.ts'
import type { ElementSource } from '../../../types/core/element.ts'
import type { Target } from '../../../types/core/target.ts'
import { type BotScopeMatcher } from '../context/bot-scope.ts'
import type { ModuleRoutes } from './routes.ts'
import type { ModuleDef, ModuleRecord } from '../loader.ts'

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
