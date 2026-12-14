import type { ElementSource, ElementFactory, Target } from './platform.js'
import type { BotsAccessor } from './bot.js'
import type { ConnectedBot as Bot, Login } from './platform.js'
import type {
  Session,
  MessageDraft,
  SendEvent,
  NoticeName,
  PlatformNotice,
  Middleware,
  MiddlewareOptions,
} from './session.js'
import type { CommandInfo, CommandBuilder, ToolContext, ToolSpec } from './commands.js'
import type {
  Logger,
  PageOptions,
  HostedPageOptions,
  LlmFacade,
  TtsFacade,
  ServerFacade,
  Services,
  ManagedBrowser,
} from './services.js'
import type { AdapterSpec } from './adapter.js'
import type { ChatFacade, ProactiveFacade } from './chat.js'
import type { SchemaField } from './schema.js'

export type Context = Ctx

export type BotRef =
  | string
  | null
  | undefined
  | {
      platform?: string
      botId?: string
      id?: string
      selfId?: string
      adapterInstance?: string
      chatId?: string
      bot?: {
        platform?: string
        botId?: string
        id?: string
        selfId?: string
        adapterInstance?: string
      }
      target?: { platform?: string; botId?: string }
      chat?: { chatId?: string }
    }

export interface BotScope<C extends Record<string, any> = Record<string, any>> {
  readonly platform: string
  readonly botId: string
  readonly key: string
  readonly adapterInstance?: string
  readonly signal: AbortSignal
  readonly config: C
  readonly ctx: Ctx
  enqueue<T>(
    task: (scope: BotScope<C>) => T | PromiseLike<T>,
    options?: { queue?: string },
  ): Promise<T>
  state<T>(name: string, init: (scope: BotScope<C>) => T, dispose?: (value: T) => unknown): T
  dataDir(...parts: string[]): string
  tempDir(...parts: string[]): string
  onDispose(fn: () => unknown): () => void
  dispose(): void
}

export declare function defineTool<T>(spec: {
  always?: boolean
  outputSchema?: Record<string, unknown>
  name: string
  description: string
  args: SchemaField<T>
  run(args: T): unknown
}): ToolSpec

export interface SubscriptionSelection {
  ok: true
  target: Target
  selfId: string
  request: import('./commands.js').ToolSourceMessage
  valid(): boolean
  label: string
}
export declare const subscriptionTargetFields: Record<
  'messageId' | 'destination' | 'groupId',
  Record<string, unknown>
>
export declare function resolveSubscriptionTarget(
  ctx: Ctx,
  turn: ToolContext,
  args: Record<string, unknown>,
): Promise<SubscriptionSelection | { ok: false; message: string }>

export type SubscriptionDecision = (
  label: string,
  snapshot: string,
  multiple: boolean,
) => 'one' | 'all' | 'replace' | undefined
export declare function subscriptionReply(ctx: Ctx, session: Session): boolean
export declare function subscriptionStrategyFields(
  ctx: Ctx,
  turn: ToolContext,
): Record<'strategy' | 'confirmation', Record<string, unknown>>
export declare function subscriptionChange<T>(
  ctx: Ctx,
  turn: ToolContext,
  args: Record<string, unknown>,
  apply: (
    turn: ToolContext,
    args: Record<string, unknown>,
    decide: SubscriptionDecision,
  ) => Promise<T>,
): Promise<T | { ok: false; message: string; needsStrategy?: boolean; confirmation?: string }>
export interface SubscriptionFeature {
  id: string
  identity?: string
  name: string
  description?: string
}
export interface SubscriptionSubject extends SubscriptionFeature {
  origins: Array<
    Target & { selfId: string; binding?: string; mode?: 'one' | 'all'; memberId?: string }
  >
}
export interface SubscriptionCancellation {
  feature: string
  target: Target & { selfId: string }
  binding: string
  valid(): boolean
}
export interface SubscriptionDeduplication extends Omit<SubscriptionCancellation, 'binding'> {
  bindings: string[]
}
export interface SubscriptionSource {
  deduplicate?(request: SubscriptionDeduplication): Promise<{ ok: boolean; removed: number }>
  cancel?(request: SubscriptionCancellation): Promise<{ ok: boolean; message: string }>
  name: string
  emptyHint?: string
  features:
    | SubscriptionFeature[]
    | ((id?: string) => SubscriptionSubject[] | Promise<SubscriptionSubject[]>)
  origins?(): Promise<SubscriptionSubject['origins']> | SubscriptionSubject['origins']
}
export interface SubscriptionNotice {
  distribution?: { event: string; candidates: string[] }
  key: string
  feature: string
  source: Target & { selfId: string }
  content: ElementSource
  expiresAt?: number
}
export interface SubscriptionDelivery {
  ok: boolean
  receipts: { target: Target & { selfId: string }; ids: string[] }[]
}
export interface SubscriptionDispatcher {
  register(plugin: string, source: SubscriptionSource): () => void
  configured(plugin: string, feature: string): boolean | undefined
  publish(
    plugin: string,
    notice: SubscriptionNotice,
    signal?: AbortSignal,
  ): Promise<SubscriptionDelivery>
}
export type ScheduledWork = (signal: AbortSignal) => unknown
export interface ScheduleOptions {
  timeoutMs?: number
}
export interface Scheduler {
  every(
    name: string,
    interval: number | string,
    fn: ScheduledWork,
    options?: ScheduleOptions,
  ): () => void
  cron(name: string, expression: string, fn: ScheduledWork, options?: ScheduleOptions): () => void
  at(name: string, when: Date | number, fn: ScheduledWork, options?: ScheduleOptions): () => void
}
export interface Ctx extends AuraContext {}

interface AuraContext {
  toolSummary(
    summary: string | ((where: ToolContext & { readonly tools: readonly string[] }) => string),
  ): () => void
  tools: { define(tool: ToolSpec): () => void }
  readonly scope: Omit<import('./platform.js').RuntimeServices['scope'], 'run' | 'isActive'> & {
    readonly isActive: boolean
    run<T>(
      work: (signal: AbortSignal) => T | PromiseLike<T>,
      cancellation?: AbortSignal,
    ): Promise<T>
  }

  readonly signal: AbortSignal
  readonly instanceId: string
  readonly id: string
  readonly version: string
  readonly apiVersion: number

  theme(
    id: string,
    theme: {
      name: string
      mode: 'light' | 'dark'
      colors: string
      dots: string
      styles?: Partial<
        Record<
          | 'sidebar'
          | 'sidebarHeader'
          | 'breadcrumb'
          | 'card'
          | 'activeEntry'
          | 'headerDecoration'
          | 'breadcrumbDecoration',
          Record<string, string>
        >
      >
    },
  ): () => void
  readonly baseDir: string
  readonly pluginDir: string

  readonly config: Record<string, any>

  configForBot<C extends Record<string, any> = Record<string, any>>(bot?: BotRef): C

  botScope<C extends Record<string, any> = Record<string, any>>(bot?: BotRef): BotScope<C>

  forBot<T, C extends Record<string, any> = Record<string, any>>(
    bot: BotRef,
    factory: (scope: BotScope<C>) => T,
    options?: { key?: string; dispose?: (value: T) => unknown },
  ): T

  botScopes(): BotScope[]

  disposeBotScope(bot: BotRef): boolean

  readonly app: this['root']
  readonly options: Record<string, any>
  readonly root: Ctx & { update(patch: any): unknown }
  updateConfig(
    patch: Record<string, any> | ((current: Record<string, any>) => Record<string, any>),
    scope?: 'plugin' | 'root',
  ): Record<string, any>

  readonly logger: Logger & ((name: string) => import('./platform.js').RuntimeLogger)

  readonly subscriptions?: {
    register(source: SubscriptionSource): void
    configured(feature: string): boolean | undefined
    publish(notice: SubscriptionNotice): Promise<SubscriptionDelivery>
  }
  readonly scheduler: Scheduler
  setInterval(fn: () => unknown, ms: number, label?: string): () => void
  setTimeout(fn: () => unknown, ms: number): () => void
  readonly schema: import('./schema.js').SchemaFactory & {
    set(
      name: string,
      provider:
        | import('./schema.js').SchemaField<any>
        | ((
            draft: Record<string, unknown>,
          ) =>
            | import('./schema.js').SchemaField<any>
            | Promise<import('./schema.js').SchemaField<any>>),
    ): void
  }
  readonly permissions: import('./platform.js').RuntimeServices['permissions']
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

  requestTurn(session: Session): boolean
  middleware(fn: Middleware, options?: boolean | MiddlewareOptions): () => void

  command(signature: string, config: import('./platform.js').RuntimeCommandConfig): CommandBuilder
  command(
    signature: string,
    description?: string,
    config?: import('./platform.js').RuntimeCommandConfig,
  ): CommandBuilder
  command(signature: string, handler: (session: Session, args: string) => unknown): () => void

  commands(session?: Session): CommandInfo[]

  tool(
    builder: ToolSpec | ((where: ToolContext) => ToolSpec | ToolSpec[] | null),
    names?: readonly string[] | (() => readonly string[]),
  ): () => void

  reminder: {
    add(entry: string | ((where: ToolContext) => string | string[] | null | undefined)): () => void
    push(entry: string | ((where: ToolContext) => string | string[] | null | undefined)): () => void
    turn(chatId: string, text: string): () => void
  }

  prompt(fn: string | ((where: ToolContext) => string | string[] | null | undefined)): () => void

  rule(
    fn: (kind: string, config: Record<string, any>) => string | string[] | null | undefined,
  ): () => void
  defineTool(spec: ToolSpec): any

  server: ServerFacade
  page(options: HostedPageOptions): Promise<{ url: string; dispose: () => void }>
  page(options: PageOptions): () => void

  emit(event: string, ...args: any[]): void
  emit(session: object, event: string, ...args: any[]): void
  component(
    name: string,
    render: (
      attrs: Record<string, any>,
      children: import('./platform.js').Element[],
      session: Session,
    ) => unknown,
    options?: { session?: boolean },
  ): () => void
  match(
    pattern: string | RegExp,
    response: ElementSource | ((session: Session, captures: [string, ...string[]]) => unknown),
    options?: import('./platform.js').RuntimeMatchOptions,
  ): () => void
  readonly registry: import('./platform.js').RuntimeServices['registry']
  readonly lifecycle: import('./platform.js').RuntimeServices['lifecycle']
  readonly timer: import('./platform.js').RuntimeServices['timer']
  readonly reflect: import('./platform.js').RuntimeServices['reflect']
  collect(label: string, dispose: () => void): () => void
  extend(meta?: object): this
  isolate(name: string, label?: symbol): this
  intercept(name: string, config: any): this
  set(name: string, service?: unknown): () => void
  inject(deps: Dependencies, apply: (ctx: this) => unknown): import('./platform.js').PluginFiber
  plugin<C = Record<string, any>>(
    plugin:
      | ((ctx: this, config: C) => unknown)
      | (new (ctx: Ctx, config: C) => object)
      | {
          name?: string
          reusable?: boolean
          inject?: Dependencies
          apply: (ctx: Ctx, config: C) => unknown
        },
    config?: C,
  ): import('./platform.js').PluginFiber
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
  on(
    event: 'login-added' | 'login-updated' | 'login-removed',
    fn: (notice: {
      bot: Bot
      botId: string
      platform: string
      selfId: string
      login: Login
      timestamp: number
      event: { type: string; timestamp: number; login: Login }
    }) => unknown,
  ): () => void
  on(
    event: 'bilibili/feed-update',
    fn: (update: import('./bilibili.js').BilibiliFeedUpdate) => unknown,
  ): () => void
  on(event: 'message' | 'message-created', fn: (session: Session) => unknown): () => void
  on(event: 'before-parse', fn: (draft: MessageDraft) => unknown): () => void
  on(
    event: 'chat/quote-source',
    fn: (request: {
      target: Target
      selfId: string
      messageId: string
    }) => { text: string; at: number } | undefined,
  ): () => void

  on(
    event: 'before-send' | 'send',
    fn: (event: SendEvent) => unknown,
    options?: boolean | { prepend?: boolean },
  ): () => void
  on(event: NoticeName, fn: (notice: PlatformNotice) => unknown): () => void
  on(
    event: string,
    fn: (...args: any[]) => unknown,
    options?: boolean | { prepend?: boolean },
  ): () => void

  filter(session: Session): boolean
  any(): Ctx
  never(): Ctx
  user(...values: string[]): Ctx
  self(...values: string[]): Ctx
  channel(...values: string[]): Ctx
  platform(...values: string[]): Ctx
  guild(...values: string[]): Ctx
  private(...values: string[]): Ctx
  union(filter: ((session: Session) => boolean) | Ctx): Ctx
  intersect(filter: ((session: Session) => boolean) | Ctx): Ctx
  exclude(filter: ((session: Session) => boolean) | Ctx): Ctx

  get<T = unknown>(id: string): T | null

  lazy<T = unknown>(id: string): T
  has(id: string): boolean
  provide(name: string, impl: any): () => void
  require<T = unknown>(name: string): T
  readonly services: Services
  readonly voice: any
  readonly sing: any
  readonly model: import('minato').Database
  readonly database: import('minato').Database | undefined

  readonly puppeteer: {
    executablePath(): string
    launch<B = ManagedBrowser>(options?: object): Promise<B>
    touch(page: object): void
  } | null
  readonly silk: import('./platform.js').SilkService | null
  readonly python: {
    ensureUv(options?: { executable?: string; signal?: AbortSignal }): Promise<string>
    detect(options?: {
      executable?: string
      userSite?: boolean
      modules?: string[]
      force?: boolean
    }): { path: string; version: string; modules: Record<string, boolean> } | null
    prepare(
      directory: string,
      options?: {
        version?: string
        uv?: string
        env?: Record<string, string>
        signal?: AbortSignal
      },
    ): Promise<string>
  } | null
  readonly ffmpeg: {
    path(): string
    run(
      args: string[],
      options?: { timeoutMs?: number; signal?: AbortSignal; cwd?: string },
    ): Promise<{ stdout: Uint8Array; stderr: Uint8Array }>
  } | null

  readonly h: ElementFactory
  readonly llm: LlmFacade

  readonly tts?: TtsFacade

  readonly chat: ChatFacade

  readonly proactive: ProactiveFacade

  readonly harness: Record<string, any>
  readonly platformAccounts?: import('./platform-accounts.js').PlatformAccounts
  readonly bilibili?: import('./bilibili.js').BilibiliService
  readonly bots: BotsAccessor
  broadcast(
    channels: readonly string[],
    content: ElementSource,
    forced?: boolean,
  ): Promise<string[]>
  broadcast(content: ElementSource, forced?: boolean): Promise<string[]>
  broadcastTo(
    targets: Target[],
    content: ElementSource,
    options?: { timeoutMs?: number },
  ): Promise<Array<{ target: Target; ok: boolean; error?: string }>>
  broadcastTo(
    bot: Bot,
    channels: readonly string[],
    content: ElementSource,
    options?: { timeoutMs?: number },
  ): Promise<Array<{ target: Target; ok: boolean; error?: string }>>
  adapter(spec: AdapterSpec, config?: unknown): Promise<{ bot: Bot; dispose(): Promise<void> }>

  ask(options: any): Promise<any>

  readonly background: {
    think(
      prompt: string,
      options?: {
        title?: string
        key?: string
        timeoutMs?: number
        noTools?: boolean
        level?: string
      },
    ): Promise<string>
    cooldown(key?: string): { retryAt: number; message?: string } | null
  }
  think(
    bot: Bot,
    channel: string | Pick<Target, 'type' | 'id'>,
    prompt: string,
    options?: {
      title?: string
      key?: string
      timeoutMs?: number
      noTools?: boolean
      level?: string
    },
  ): Promise<string>

  thinkCooldown(
    bot: Bot,
    channel: string | Pick<Target, 'type' | 'id'>,
    key?: string,
  ): Promise<{ retryAt: number; message?: string } | null>
  readonly chatLog: {
    read(
      target: Target,
      day: string,
    ): Promise<
      Array<{
        t: number
        target: Target
        who: string
        text: string
        userId?: string
        forgottenAt?: number
      }>
    >
    append(target: Target, who: string, text: string, userId?: string): Promise<boolean>
  }

  turnFromOwner(sessionId: string): boolean
  readonly text: {
    clean(value: unknown, label?: string): string
    isSilence(value: unknown): boolean
    sent(receipt: unknown): boolean
  }
  readonly http:
    | (import('./platform.js').PluginHttp & {
        request: import('./platform.js').PluginHttp
        fetch(url: string | URL, init?: RequestInit): Promise<Response>
        body(req: any): Promise<Record<string, any>>
        raw(req: any, maxBytes: number): Promise<Buffer>
        query(req: any): Record<string, string>
        send(res: any, status: number, body: unknown, type?: string): void
      })
    | undefined
  readonly media: {
    download(url: string, maxBytes: number): Promise<Buffer>
    inspect(bytes: Buffer): { width: number; height: number; mime: string }
  }
  accessOf(
    session: Pick<Session, 'authority' | 'bot' | 'type' | 'channelId' | 'userId'>,
  ): 'owner' | 'blacklisted' | 'whitelisted' | 'ordinary'

  dataDir(...parts: string[]): string

  tempDir(...parts: string[]): string
}

export interface PluginModule<C = any> {
  name?: string
  version?: string
  description?: string

  usage?: string

  kind?: 'plugin' | 'adapter' | 'service'

  reusable?: boolean
  inject?: Dependencies
  reloadOnConfig?: boolean
  config?: unknown
  Config?: unknown
  apply(ctx: Ctx, config: C): unknown
}

export type Dependencies =
  readonly string[] | Record<string, { required: boolean } | readonly string[]>
