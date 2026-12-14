import type { Target } from './platform.js'
import type { Session } from './session.js'

export interface CommandInfo {
  name: string
  aliases: string[]
  description: string
  examples?: string[]
  usage?: string
  authority: number
  module: string
}

export interface CommandActionContext {
  session: Session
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
  subcommand(def: string, config?: import('./platform.js').RuntimeCommandConfig): CommandBuilder
  subcommand(
    def: string,
    description: string,
    config?: import('./platform.js').RuntimeCommandConfig,
  ): CommandBuilder
  shortcut(pattern: string | RegExp, config?: import('./platform.js').RuntimeShortcut): this
  before(fn: (context: CommandActionContext, ...values: any[]) => unknown, append?: boolean): this
  authority(level: number): this
  description(text: string): this
  usage(text: string): this
  alias(...names: string[]): this
  option(name: string, syntax: string, config?: import('./platform.js').RuntimeOption): this
  check(fn: (context: CommandActionContext, ...values: any[]) => unknown, append?: boolean): this
  example(text: string): this
  action(fn: (context: CommandActionContext, ...values: any[]) => unknown, prepend?: boolean): this
  dispose(): void
}

export interface ToolSourceMessage {
  readonly mentionIds?: readonly string[]
  readonly userId: string
  readonly text: string
  readonly authority: number
  readonly replyId?: string
  readonly verifiedBotQuote?: string
}

export interface ToolContext {

  readonly actors?: () => string[]
  readonly sourceMessage?: (id: string) => ToolSourceMessage | undefined
  readonly session?: {
    readonly authority: number
    readonly messageId?: string
    readonly userId?: string
    readonly platformTurn?: boolean
    readonly bot?: { readonly platform: string; readonly id: string; readonly selfId: string }

    readonly sourceMessage?: ToolContext['sourceMessage']
  }
  sessionId: string
  level: string
  target?: Target

  readonly selfId?: string
}

export interface ToolSpec {

  always?: boolean
  outputSchema?: Record<string, unknown>
  name: string
  description: string

  properties?: Record<string, any>
  required?: string[]
  parameters?: { type: 'object'; properties?: Record<string, unknown>; required?: string[] }
  execute(args: any, exec?: any): unknown
}
