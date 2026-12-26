import type { BotsAccessor, BotLike } from '../adapter/bot.ts'
import type { AdapterHandle, AdapterSpec } from '../adapter/adapter.ts'
import type { Element, ElementFactory, ElementSource } from '../core/element.ts'
import type {
  CommandInfo,
  CommandOptions,
  Middleware,
  MiddlewareOptions,
  PipelineSession,
  SessionFilter,
} from './pipeline.ts'
import type { SessionLike } from '../core/session.ts'
import type { Target } from '../core/target.ts'
import type { PluginTheme } from '../../core/config/plugin-themes.ts'

import type { ModuleSendOptions } from '../../../packages/sdk/types/bot.js'
export type { ModuleSendOptions }
import type { Dependencies } from '../../core/module/dependency-declaration.ts'

export interface BroadcastResult {
  target: Target
  ok: boolean
  error?: string
}

import type {
  GenerateImageOptions,
  GenerateVideoOptions,
  GenerateImage,
  GenerateVideo,
  ChatModelChoice,
  ChatModelConfig,
  LlmFacade,
  TtsFacade,
  LlmTextOptions,
  LlmSummaryOptions,
} from '../../../packages/sdk/types/services.js'
export type {
  GenerateImageOptions,
  GenerateVideoOptions,
  GenerateImage,
  GenerateVideo,
  ChatModelChoice,
  ChatModelConfig,
  LlmFacade,
  TtsFacade,
  LlmTextOptions,
  LlmSummaryOptions,
}

export interface CommandArg {
  name: string

  type: string
  required: boolean
}

export interface CommandActionContext {
  session: any

  command: CommandBuilder

  callTool?: (name: string, args?: Record<string, unknown>) => Promise<any>
  rawArgs: string
  args: any[]
  next(): unknown
  options: Record<string, any>
}

export interface CommandBuilder {
  readonly name: string
  readonly displayName: string
  subcommand(def: string, config?: import('./runtime-api.ts').RuntimeCommandConfig): CommandBuilder
  subcommand(
    def: string,
    description: string,
    config?: import('./runtime-api.ts').RuntimeCommandConfig,
  ): CommandBuilder
  shortcut(pattern: string | RegExp, config?: import('./runtime-api.ts').RuntimeShortcut): this
  before(fn: (context: CommandActionContext, ...values: any[]) => unknown, append?: boolean): this
  authority(level: number): this
  description(text: string): this
  usage(text: string): this
  alias(...names: string[]): this
  option(name: string, syntax: string, config?: import('./runtime-api.ts').RuntimeOption): this
  check(fn: (context: CommandActionContext, ...values: any[]) => unknown, append?: boolean): this
  example(text: string): this
  action(fn: (context: CommandActionContext, ...values: any[]) => unknown, prepend?: boolean): this

  dispose(): void
}

export type RouteHandler = (req: any, res: any) => unknown

export interface ServerFacade extends Pick<HttpHelpers, 'body' | 'raw' | 'query' | 'send'> {
  get(path: string, handler: RouteHandler, options?: { access?: 'panel' | null }): () => void
  post(path: string, handler: RouteHandler, options?: { access?: 'panel' | null }): () => void
  put(path: string, handler: RouteHandler, options?: { access?: 'panel' | null }): () => void
  patch(path: string, handler: RouteHandler, options?: { access?: 'panel' | null }): () => void
  delete(path: string, handler: RouteHandler, options?: { access?: 'panel' | null }): () => void
}

export interface ThinkOptions {
  title?: string

  key?: string
  timeoutMs?: number
  noTools?: boolean
  level?: string
}

export interface ChatLogRow {
  t: number
  target: Target
  who: string
  text: string
  userId?: string
  forgottenAt?: number
}

export interface ChatLogFacade {
  read(target: Target, day: string): Promise<ChatLogRow[]>
  append(target: Target, who: string, text: string, userId?: string): Promise<boolean>
}

export interface BackgroundScope {
  chat: string
  persona: string
  identity: string
  selfId: string
}

export interface ChatPolicyDefaults {
  personaId?: string | null
  model?: (ChatModelChoice & { reasoningEffort?: string }) | null
}

export interface ChatFacade {
  providePolicy(defaults: ChatPolicyDefaults): void
  matchingPersonas?(target: Target, selfId: string, sender?: string): string[]
  backgroundScope?(target: Target): BackgroundScope | undefined
  readonly available: boolean
  readonly lastOwnerChatAt: number
  readonly lastBotToOwner: { at: number; text: string }
  lastPrivateAt(userId: string): number
  memoryResetAt(userId: string, account?: { platform: string; botId: string }): number
  logChat(
    room: string,
    who: string,
    text: string,
    userId?: string,
    options?: { via?: string; at?: number },
  ): Promise<boolean>
  deleteChatLog(
    day: string,
    account?: { platform: string; botId: string; selfId?: string },
  ): Promise<void>
  forgetChatLog(userId: string, query?: string, room?: string): Promise<number | undefined>
  chatLogRevision(): number
  chatLogDays(account?: { platform: string; botId: string; selfId?: string }): string[]
  chatLogOf(
    day: string,
    account?: { platform: string; botId: string; selfId?: string },
  ): Array<{
    t: number
    chatId: string
    who: string
    text: string
    uid?: string
    mid?: string
    selfId?: string
    personaId?: string
    personaName?: string
    forgottenAt?: number
  }>
  resetPersonChat(userId: string, account?: { platform: string; botId: string }): any
  resetChat(room: string): unknown
  joinTopic(room: string): void
  leaveTopic(room: string): void
  stats(): { received?: number; sent?: number; [key: string]: unknown }
  chatCooldown(room: string): { retryAt: number; message?: string } | null
  systemSessionCooldown(
    key: string,
    options?: Record<string, unknown>,
  ): { retryAt: number; message?: string } | null
  runTurnInChat(room: string, prompt: string, options?: Record<string, unknown>): Promise<any>
  noteSaid(room: string, text: string): void
  sessions(): Record<string, { sessionId?: string; [key: string]: unknown }>
  chatOfSession(sessionId: string): string
  turnSenders(sessionId: string): string[]
  turnDirectFromOwner(sessionId: string): boolean
  speakersOf(sessionId: string): string[]
  personaOf(sessionId: string): string
  lastTextOf(sessionId: string): string
  modelFor(chat: unknown): (ChatModelChoice & { reasoningEffort?: string }) | null | undefined
  markSlowNotice(sessionId: string): void
  recentFiles(room: string): Array<{ id?: string; name: string; [key: string]: unknown }>
  recentMedia(room: string): any
  inspectRecentImage(
    room: string,
    userId: string,
  ): Promise<{ raw: Buffer; messageId: string; description: string; hash: string } | undefined>
  recentImages(room: string): any
  referenceImage(chat: unknown, ref: string): Promise<Buffer | null>
  stickerElement(room: string, index: number): Element | null
  filterHistory(room: string, rows: any[]): any[]
  deliver(room: string, text: string, options?: Record<string, unknown>): Promise<any>
  sendText(room: string, text: string, ...rest: any[]): Promise<any>
  sendSegments(room: string, elements: Element[], ...rest: any[]): Promise<any>
  sendImage(room: string, file: string, ...rest: any[]): Promise<any>
  sendFile(room: string, file: string, name?: string): Promise<any>
  sendSticker(room: string, name: string): Promise<boolean>
  checkSendableFile(
    config: Record<string, any>,
    file: string,
  ): { src: string; external: boolean; size: number; maxBytes: number }
  runSystemTurn(
    key: string,
    title: string,
    prompt: string,
    options?: Record<string, unknown>,
  ): Promise<string>
  remountAll(): void
  transcribe(element: Element): Promise<string>
  owner(): string
  readonly modules: {
    dir(): string
    status(): Array<{ id: string; running?: boolean; [key: string]: unknown }>
  }
  connections(): Array<{ platform: string; [key: string]: unknown }>
  canReadMedia(bot: BotLike, draft: unknown): boolean
  muted(room: string): boolean
  mutedUntil(room: string): number | undefined
  readonly persona: {
    current(): string
    look(sessionId?: string): { image: Buffer | null; references: unknown[]; appearance: string }
  }
}

export type HttpHelpers = import('./runtime-api.ts').PluginHttp & {
  request: import('./http.ts').PluginHttp
  fetch(url: string | URL, init?: RequestInit): Promise<Response>
  apifox(input: string | URL | Request, init?: RequestInit): Promise<Response>
  body(req: any): Promise<Record<string, any>>
  raw(req: any, maxBytes: number): Promise<Buffer>
  query(req: any): Record<string, string>
  send(res: any, status: number, body: unknown, type?: string): void
}

export type PromptKind = 'section' | 'context' | 'turn'
export type PromptEntry = string | ((args: any) => string | string[] | null | undefined)

export interface PromptFacade {
  section(id: string, entry: PromptEntry): () => void
  context(id: string, entry: PromptEntry): () => void
  turn(id: string, entry: PromptEntry): () => void
  append(chatId: string, text: string): () => void
}

export interface TextHelpers {
  clean(value: unknown, label?: string): string

  isSilence(value: unknown): boolean

  sent(receipt: unknown): boolean
}

export interface PipelineLike {
  execute?(session: PipelineSession, text: string): Promise<import('./pipeline.ts').PipelineResult>
  use(fn: Middleware, options?: MiddlewareOptions): () => void
  command(name: string, handler: (...args: any[]) => unknown, options?: CommandOptions): () => void
  list?(session?: PipelineSession): CommandInfo[]
}

export interface ScopeFactory {
  filter(session: SessionLike): boolean
  any(): this
  never(): this
  user(...values: string[]): this
  self(...values: string[]): this
  channel(...values: string[]): this
  platform(...values: string[]): this
  guild(...values: string[]): this
  private(...values: string[]): this
  union(filter: ((session: SessionLike) => boolean) | this): this
  intersect(filter: ((session: SessionLike) => boolean) | this): this
  exclude(filter: ((session: SessionLike) => boolean) | this): this
}

export interface PluginContextExtras {
  inRootGroup?: boolean
  components?: Map<symbol, string>
  record?: import('../../core/module/loader.ts').ModuleRecord
  renderers?: ReturnType<typeof import('../../core/module/context/renderer.ts').createRenderers>
  hostContext?: import('../../core/module/context/runtime.ts').Context
  dispatch?: (
    mode: 'emit' | 'parallel' | 'serial' | 'bail' | 'waterfall' | 'chain',
    caller: unknown,
    event: string,
    args: unknown[],
  ) => unknown
  bots?: BotsAccessor
  bot?: BotLike

  rootConfig?: () => Record<string, any>
  Schema?: unknown
  h?: ElementFactory
  pipeline?: PipelineLike
  llm?: Omit<LlmFacade, 'generateImage' | 'generateVideo'>
  tts?: TtsFacade
  startAdapter?: (
    spec: AdapterSpec,
    config: unknown,
    signal?: AbortSignal,
  ) => Promise<AdapterHandle>

  registerPage?: (page: PluginPage, onRemove?: () => void) => () => void

  nativePreview?: (read: any) => () => void

  commandTool?: (session: SessionLike, name: string, args: Record<string, unknown>) => Promise<any>
  subscriptionAccess?: (plugin: string, input: unknown) => boolean
  groupFilter?: (session: any) => boolean
  sessionFilter?: (session: any) => boolean

  services?: {
    onChange?(fn: (name: string, present: boolean) => void): () => void
    provide(name: string, impl: any, provider: string): () => void
    get<T = any>(name: string): T | null
    has(name: string): boolean
    require<T = any>(name: string): T
    names(): string[]
  }
}

export interface PluginPage {
  followConsoleNetwork?: boolean

  path: string

  name: string

  icon?: string

  order?: number

  group?: 'home' | 'self' | 'express' | 'platform' | 'system' | 'market'

  url?: string
}

export interface HostedPluginPage extends Omit<PluginPage, 'url' | 'followConsoleNetwork'> {
  createServer: () => import('node:http').Server

  entry?: string

  localOnly?: boolean
  url?: never
}

export interface FfmpegService {
  path(): string
  run(
    args: string[],
    options?: { timeoutMs?: number; signal?: AbortSignal; cwd?: string },
  ): Promise<{ stdout: Uint8Array; stderr: Uint8Array }>
}

export interface PluginContext extends ScopeFactory {
  readonly background: {
    think(prompt: string, options?: ThinkOptions): Promise<string>
    cooldown(key?: string): { retryAt: number; message?: string } | null
  }
  readonly scope: Omit<import('./runtime-api.ts').RuntimeServices['scope'], 'run' | 'isActive'> & {
    readonly isActive: boolean
    run<T>(
      work: (signal: AbortSignal) => T | PromiseLike<T>,
      cancellation?: AbortSignal,
    ): Promise<T>
  }

  readonly signal: AbortSignal
  tools: { define(tool: { name: string; execute: Function }): () => void }
  readonly puppeteer: {
    executablePath(): string
    launch(
      options?: import('puppeteer-core').LaunchOptions,
    ): Promise<import('puppeteer-core').Browser>
    touch(page: import('puppeteer-core').Page): void
  } | null
  readonly database: import('minato').Database | undefined
  readonly model: import('minato').Database
  createPlatformAccountBackend?(): ReturnType<typeof import('../../../packages/modules/bilibili/protocol-client.ts').createPlatformAccountBackend>
  readonly platformAccounts?: import('../../../packages/sdk/types/platform-accounts.js').PlatformAccounts
  readonly bilibili?: import('../../../packages/sdk/types/bilibili.js').BilibiliService
  readonly ffmpeg: FfmpegService | null
  readonly instanceId: string
  readonly inRootGroup: boolean
  readonly instanceUuid?: string
  readonly id: string
  readonly version: string
  readonly apiVersion: number

  theme(id: string, theme: PluginTheme): () => void
  readonly baseDir: string
  readonly pluginDir: string

  readonly config: Record<string, any>

  readonly app: this['root']
  readonly options: Record<string, any>
  readonly root: PluginContext & { update(patch: any): unknown }

  updateConfig(
    patch: Record<string, any> | ((current: Record<string, any>) => Record<string, any>),
    scope?: 'plugin' | 'root',
  ): Record<string, any>

  readonly imageProviders: import('../../../packages/sdk/types/context.js').Ctx['imageProviders']
  readonly subscriptions?: import('../../../packages/sdk/types/context.js').Ctx['subscriptions']
  readonly scheduler: import('../../../packages/sdk/types/context.js').Scheduler
  setInterval: (fn: () => unknown, ms: number, label?: string) => () => void
  setTimeout: (fn: () => unknown, ms: number) => () => void
  readonly schema: import('./runtime-api.ts').RuntimeServices['schema']
  readonly permissions: import('./runtime-api.ts').RuntimeServices['permissions']
  sleep(delay: number): Promise<void>
  throttle<A extends unknown[]>(
    callback: (...args: A) => unknown,
    delay: number,
    noTrailing?: boolean,
  ): ((...args: A) => void) & { dispose(): void }
  debounce<A extends unknown[]>(
    callback: (...args: A) => unknown,
    delay: number,
  ): ((...args: A) => void) & { dispose(): void }
  effect<T extends { dispose(): unknown } | (() => unknown)>(
    setup: (ctx: this, config?: any) => T,
    config?: any,
  ): T

  requestTurn(session: PipelineSession): boolean
  middleware: (fn: Middleware, options?: boolean | MiddlewareOptions) => () => void

  command: {
    (signature: string, config: import('./runtime-api.ts').RuntimeCommandConfig): CommandBuilder
    (
      signature: string,
      description?: string,
      config?: import('./runtime-api.ts').RuntimeCommandConfig,
    ): CommandBuilder
    (signature: string, handler: (...args: any[]) => unknown): () => void
  }

  commands: (session?: SessionLike) => CommandInfo[]

  tool: (builder: unknown, names?: readonly string[] | (() => readonly string[])) => () => void

  defineTool: (spec: any) => any

  server: ServerFacade

  page(page: HostedPluginPage): Promise<{ url: string; dispose: () => void }>
  page(page: PluginPage): () => void

  logger: ((name: string) => import('./runtime-api.ts').RuntimeLogger) & {
    info: (...args: any[]) => void
    warn: (...args: any[]) => void
    error: (...args: any[]) => void
    debug: (...args: any[]) => void
  }

  harness: Record<string, any>

  get: <T = unknown>(id: string) => T | null

  provide: (name: string, impl: any) => () => void

  require: <T = unknown>(name: string) => T

  services: {
    get<T = any>(name: string): T | null
    has(name: string): boolean
    require<T = any>(name: string): T
    names(): string[]
  }

  lazy: <T = unknown>(id: string) => T

  has: (id: string) => boolean

  accessOf(
    session: Pick<SessionLike, 'authority' | 'bot' | 'type' | 'channelId' | 'userId'>,
  ): 'owner' | 'blacklisted' | 'whitelisted' | 'ordinary'

  prompt: PromptFacade

  rule: (fn: any) => () => void

  proactive: { available: boolean; submit(input?: any): any; statusOf(id: any): any }

  ask: (options: any) => Promise<any>

  think(
    bot: BotLike,
    channel: string | Pick<Target, 'type' | 'id'>,
    prompt: string,
    options?: ThinkOptions,
  ): Promise<string>
  think(prompt: string, options?: ThinkOptions): Promise<string>

  thinkCooldown(
    bot: BotLike,
    channel: string | Pick<Target, 'type' | 'id'>,
    key?: string,
  ): Promise<{ retryAt: number; message?: string } | null>
  thinkCooldown(key?: string): { retryAt: number; message?: string } | null
  chatLog: ChatLogFacade
  chat: ChatFacade
  readonly tasks: {
    handoffs(room: string, userId: string, taskId?: string): Array<{ id: string, description: string, receipt: string }>
  }
  readonly assets: {
    list(room: string, mid?: string, uid?: string, before?: number, id?: string): Array<{ id: string, mid: string, uid: string, kind: string, slot: number, name: string, at: number, size: number }>
    read(room: string, id: string): Promise<Buffer | undefined>
  }
  http: HttpHelpers | undefined
  media: {
    download(url: string, maxBytes: number): Promise<Buffer>
    inspect(bytes: Buffer): { width: number; height: number; mime: string }
  }

  turnFromOwner: (sessionId: string) => boolean
  text: TextHelpers

  adapter: (spec: AdapterSpec, config?: unknown) => Promise<AdapterHandle>

  bots: BotsAccessor
  broadcast(
    channels: readonly string[],
    content: ElementSource,
    forced?: boolean,
  ): Promise<string[]>
  broadcast(content: ElementSource, forced?: boolean): Promise<string[]>
  broadcastTo(
    bot: BotLike,
    channels: readonly string[],
    content: ElementSource,
    options?: { timeoutMs?: number },
  ): Promise<BroadcastResult[]>

  broadcastTo(
    targets: Target[],
    content: ElementSource,
    options?: { timeoutMs?: number },
  ): Promise<BroadcastResult[]>

  emit(event: string, ...args: any[]): void
  emit(session: object, event: string, ...args: any[]): void

  readonly renderer: {
    has(tag: string): boolean
    register: PluginContext['component']
    renderOnly(source: ElementSource, options?: { singleVoice?: boolean }): Promise<import('../core/element.ts').Element[]>
  }
  component(
    name: string,
    render: (
      attrs: Record<string, any>,
      children: import('../core/element.ts').Element[],
      session: SessionLike,
    ) => unknown,
    options?: { session?: boolean },
  ): () => void
  match(
    pattern: string | RegExp,
    response: ElementSource | ((session: SessionLike, captures: [string, ...string[]]) => unknown),
    options?: import('./runtime-api.ts').RuntimeMatchOptions,
  ): () => void
  readonly registry: import('./runtime-api.ts').RuntimeServices['registry']
  readonly lifecycle: import('./runtime-api.ts').RuntimeServices['lifecycle']
  readonly timer: import('./runtime-api.ts').RuntimeServices['timer']
  readonly reflect: import('./runtime-api.ts').RuntimeServices['reflect']
  collect(label: string, dispose: () => void): () => void
  extend(meta?: object): this
  isolate(name: string, label?: symbol): this
  intercept(name: string, config: any): this
  set(name: string, service?: unknown): () => void
  inject(deps: Dependencies, apply: (ctx: this) => unknown): import('./runtime-api.ts').PluginFiber
  plugin<C = Record<string, any>>(
    plugin:
      | ((ctx: this, config: C) => unknown)
      | (new (ctx: PluginContext, config: C) => object)
      | {
          name?: string
          reusable?: boolean
          inject?: Dependencies
          apply: (ctx: PluginContext, config: C) => unknown
        },
    config?: C,
  ): import('./runtime-api.ts').PluginFiber
  before(event: string, listener: (...args: any[]) => unknown, append?: boolean): () => void
  parallel(event: string, ...args: any[]): Promise<void>
  parallel(session: object, event: string, ...args: any[]): Promise<void>
  serial(event: string, ...args: any[]): Promise<unknown>
  serial(session: object, event: string, ...args: any[]): Promise<unknown>
  bail(event: string, ...args: any[]): unknown
  bail(session: object, event: string, ...args: any[]): unknown
  chain(event: string, value: any, ...args: any[]): any
  chain(session: object, event: string, value: any, ...args: any[]): any
  waterfall(event: string, value: any, ...args: any[]): Promise<any>
  waterfall(session: object, event: string, value: any, ...args: any[]): Promise<any>
  once: this['on']
  on: (
    event: string,
    fn: (...args: any[]) => unknown,
    options?: boolean | { prepend?: boolean },
  ) => () => void

  dataDir: (...parts: string[]) => string

  tempDir: (...parts: string[]) => string
  Schema?: unknown
  h?: ElementFactory
  readonly llm: LlmFacade
  tts?: TtsFacade
  [key: string]: any
}
