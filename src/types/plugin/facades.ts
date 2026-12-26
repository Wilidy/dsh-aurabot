import type { BotLike } from '../adapter/bot.ts'
import type { Element } from '../core/element.ts'
import type { Target } from '../core/target.ts'
import type { ChatModelChoice } from '../../../packages/sdk/types/services.js'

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
