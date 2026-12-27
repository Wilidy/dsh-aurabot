import type { Element, Target } from './platform.js'

export interface Logger {
  info(...args: any[]): void
  warn(...args: any[]): void
  error(...args: any[]): void

  debug(...args: any[]): void
}

export interface PageOptions {
  path: string
  name: string
  icon?: string
  order?: number

  group?: 'home' | 'self' | 'express' | 'platform' | 'system' | 'market'

  followConsoleNetwork?: boolean

  url?: string
}

export interface HostedPageOptions extends Omit<PageOptions, 'url' | 'followConsoleNetwork'> {
  createServer: () => import('node:http').Server

  entry?: string

  localOnly?: boolean
  url?: never
}

export interface GenerateImageOptions {
  shape?: 'square' | 'portrait' | 'landscape' | 'wide'
  size?: string
  count?: number
  format?: 'static' | 'gif'
  references?: Uint8Array[]
}

export interface GenerateVideoOptions {
  seconds?: number
  firstFrame?: Uint8Array
}

export type GenerateImage = (prompt: string, options?: GenerateImageOptions) => Promise<Element[]>
export type GenerateVideo = (prompt: string, options?: GenerateVideoOptions) => Promise<Element>

export interface ChatModelChoice {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface ChatModelConfig {
  list(): Promise<
    Array<
      ChatModelChoice & { name: string; reasoning?: { efforts: string[]; default?: string } | null }
    >
  >
  get(target: Target, selfId: string): ChatModelChoice | null
  set(target: Target, selfId: string, choice: ChatModelChoice | null): void
  setEffort(target: Target, selfId: string, choice: ChatModelChoice, effort: string): void
}

export interface LlmTextOptions {
  signal?: AbortSignal
  instruction?: string

  maxTokens?: number
  temperature?: number

  model?: ChatModelChoice
}

export interface LlmSummaryOptions extends LlmTextOptions {
  maxLength?: number
}

export interface LlmFacade {
  readonly generateImage: GenerateImage
  readonly generateVideo: GenerateVideo
  readonly config: { readonly model: ChatModelConfig }
  generate(options: {
    signal?: AbortSignal
    usageContext?: { target: Target; task?: string; persona?: string }
    text: string
    system?: string
    sessionId?: string
    maxTokens?: number
    temperature?: number
    model?: ChatModelChoice
  }): Promise<string>
  polish(text: string, options?: LlmTextOptions): Promise<string>

  rewrite(text: string, options?: LlmTextOptions): Promise<string>

  summarize(text: string, options?: LlmSummaryOptions): Promise<string>
}

export interface TtsFacade {
  render(text: string): Promise<Element[]>
  say(text: string): Promise<Element>
}

export interface ServerFacade {
  body(req: any): Promise<Record<string, any>>
  raw(req: any, maxBytes: number): Promise<Buffer>
  query(req: any): Record<string, string>
  send(res: any, status: number, body: unknown, type?: string): void
  get(
    path: string,
    handler: (req: any, res: any) => unknown,
    options?: { access?: 'panel' | null },
  ): () => void
  post(
    path: string,
    handler: (req: any, res: any) => unknown,
    options?: { access?: 'panel' | null },
  ): () => void
  put(
    path: string,
    handler: (req: any, res: any) => unknown,
    options?: { access?: 'panel' | null },
  ): () => void
  patch(
    path: string,
    handler: (req: any, res: any) => unknown,
    options?: { access?: 'panel' | null },
  ): () => void
  delete(
    path: string,
    handler: (req: any, res: any) => unknown,
    options?: { access?: 'panel' | null },
  ): () => void
}

export interface Services {
  get<T = any>(name: string): T | null
  has(name: string): boolean
  require<T = any>(name: string): T
  names(): string[]
}

export interface BrowserPage {
  goto(url: string, options?: object): Promise<unknown>
  setContent(html: string, options?: object): Promise<void>
  evaluate<T>(fn: () => T): Promise<Awaited<T>>
  screenshot(options?: object): Promise<Uint8Array | string>
  title(): Promise<string>
  url(): string
  close(): Promise<void>
}

export interface ManagedBrowser {
  readonly connected: boolean
  newPage(): Promise<BrowserPage>
  pages(): Promise<BrowserPage[]>
  version(): Promise<string>
  close(): Promise<void>
}
