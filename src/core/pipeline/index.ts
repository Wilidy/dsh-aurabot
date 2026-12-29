import { hasFullAccess } from '../config/permissions.ts'
import { isSendReceipt } from '../bot/send-events.ts'
import type { SessionLike } from '../../types/core/session.ts'
import { deliverMessage, runInteractiveCommand } from './prompt.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import type {
  CommandGrant,
  CommandInfo,
  CommandOverrideConfig,
  LlmHandler,
  Middleware,
  MiddlewareOptions,
  Next,
  PipelineConfig,
  PipelineErrorInfo,
  PipelineResult,
  PipelineSession,
} from '../../types/plugin/pipeline.ts'
import { splitWord, CommandRegistry } from './command-registry.ts'

export { normalizeCommandName } from './command-registry.ts'

export type {
  CommandGrant,
  CommandHandler,
  CommandInfo,
  CommandOverrideConfig,
  LlmHandler,
  Middleware,
  MiddlewareOptions,
  Next,
  PipelineConfig,
  PipelineErrorInfo,
  PipelineResult,
  PipelineSession,
  StageName,
} from '../../types/plugin/pipeline.ts'

export interface PipelineOptions extends Partial<PipelineConfig> {
  allowCommand?: CommandGrant
  onError?: (info: PipelineErrorInfo) => void

  grant?: CommandGrant

  getCommandOverrides?: () => Record<string, CommandOverrideConfig> | undefined
}

export const DEFAULT_CONFIG: PipelineConfig = {
  commandPrefixes: [null, '/'],
  middlewareAfterCommand: false,
}

function matchesPrefix(text: string, prefix: string): boolean {
  return text.startsWith(prefix) || (prefix === '/' && text.startsWith('／'))
}

interface Entry {
  name: string
  kind: 'middleware'
  fn: Middleware
  options: MiddlewareOptions
}

const NOT_CONSUMED: PipelineResult = { handled: false, by: null }

export class Pipeline extends CommandRegistry {
  private readonly entries: Entry[] = []
  private llmHandler: LlmHandler | null = null
  private readonly onError?: (info: PipelineErrorInfo) => void
  private seq = 0
  private readonly executing = new AsyncLocalStorage<boolean>()

  config: PipelineConfig = { ...DEFAULT_CONFIG }

  constructor(options: PipelineOptions = {}) {
    const { onError, grant, allowCommand, getCommandOverrides, ...config } = options
    super(grant, allowCommand, getCommandOverrides)
    this.config = { ...DEFAULT_CONFIG, ...config }
    this.onError = onError
  }

  use(fn: Middleware, options: MiddlewareOptions = {}): () => void {
    const name = options.name || `mw-${++this.seq}`
    if (this.entries.some((e) => e.name === name)) throw new Error(`中间件名「${name}」重复了`)
    const entry: Entry = { name, kind: 'middleware', fn, options }
    const at = options.prepend ? 0 : this.positionOf(options.before, options.after)
    if (at < 0) throw new Error(`before / after 指向的「${options.before || options.after}」不存在`)
    this.entries.splice(at, 0, entry)
    return () => {
      const i = this.entries.indexOf(entry)
      if (i >= 0) this.entries.splice(i, 1)
    }
  }

  onLlm(handler: LlmHandler): () => void {
    this.llmHandler = handler
    return () => {
      if (this.llmHandler === handler) this.llmHandler = null
    }
  }

  order(): string[] {
    return ['command', ...this.entries.map((e) => e.name), 'llm']
  }

  parseCommand(content: string): {
    prefix: string | null
    command: string
    args: string
  } {
    const text = String(content ?? '').trimStart()
    for (const prefix of this.config.commandPrefixes) {
      if (prefix === null) continue
      if (prefix && matchesPrefix(text, prefix)) {
        const rest = text.slice(prefix.length).trimStart()
        const path = this.findPath(rest, { content: text }, false)
        return { prefix, ...(path ? { command: path.trigger, args: path.args } : splitWord(rest)) }
      }
    }

    const resolved = this.findPath(text, { content: text }, false)
    if (this.config.commandPrefixes.includes(null) && resolved)
      return { prefix: null, command: resolved.trigger, args: resolved.args }
    return { prefix: null, command: '', args: '' }
  }

  private async runMatchedCommand(
    session: PipelineSession,
    parsed: {
      command: string
      trigger: string
      args: string
      prefixed: boolean
    },
  ): Promise<PipelineResult | null> {
    const entry = this.commands.get(parsed.command)
    if (!entry) {
      const value = this.childHelp(parsed.command, session)
      if (!value) return null
      if ('send' in session && typeof session.send === 'function') {
        await session.send(value)
        return { handled: true, by: 'command' }
      }
      return { handled: true, by: 'command', value }
    }
    const info = this.infoOf(parsed.command)
    if (!this.allowed(session, info)) {
      if (parsed.prefixed || info.silentUnpermitted || Array.isArray(info.override?.authorities)) {
        return { handled: true, by: 'command' }
      }
      return null
    }
    if (!this.checkCooldown(session, info)) {
      return { handled: true, by: 'command' }
    }
    try {
      const { waiting, value } = await runInteractiveCommand(
        () => entry.handler(session, parsed.args, parsed.trigger),
        (error) => this.report('command', error),
      )
      if (waiting || this.ownerOnly.has(session) || !this.config.middlewareAfterCommand)
        return {
          handled: true,
          by: 'command',
          value: isSendReceipt(value) ? undefined : value,
        }
      return null
    } catch (error) {
      this.report('command', error)
      return { handled: true, by: 'command', error: messageOf(error) }
    }
  }

  async dispatchOwnerCommand(
    session: PipelineSession,
    revalidate: () => Promise<boolean>,
  ): Promise<PipelineResult | null> {
    if (!hasFullAccess(session.authority)) return null

    this.ownerOnly.add(session)
    const parsed = this.findCommand(session)
    if (!parsed) return null
    const entry = this.commands.get(parsed.command)
    if (!entry?.builtinOwnerCommand) return null
    if (!(await revalidate()) || this.commands.get(parsed.command) !== entry) return NOT_CONSUMED
    return (await this.runMatchedCommand(session, parsed)) ?? NOT_CONSUMED
  }

  async dispatch(session: PipelineSession): Promise<PipelineResult> {
    if (!this.executing.getStore() && deliverMessage(this, session as SessionLike))
      return { handled: true, by: 'middleware' }

    const parsed = this.findCommand(session)
    if (parsed) {
      const handled = await this.runMatchedCommand(session, parsed)
      if (handled) return handled
    }

    const result = await this.run(0, session)
    if (result.handled) return result

    if (!this.llmHandler) return NOT_CONSUMED
    try {
      return {
        handled: true,
        by: 'llm',
        value: await this.llmHandler(session),
      }
    } catch (error) {
      this.report('llm', error)
      return { handled: true, by: 'llm', error: messageOf(error) }
    }
  }

  async execute(session: PipelineSession, text: string): Promise<PipelineResult> {
    if (this.executing.getStore())
      return { handled: false, by: null, error: 'execute 不允许递归调用' }
    return this.executing.run(true, () => this.dispatch(forkSession(session, String(text ?? ''))))
  }

  resolve(content: string): CommandInfo | null {
    const found = this.findCommand({ content: String(content ?? '') }, false)
    return found ? this.infoOf(found.command) : null
  }

  resolveSession(session: PipelineSession, filtered = false): CommandInfo | null {
    const found = this.findCommand(session, filtered)
    return found ? this.infoOf(found.command) : null
  }

  private extractCommandText(session: PipelineSession): string {
    const elements = session.elements
    const selfId = String(session.selfId ?? session.bot?.selfId ?? '')
    if (Array.isArray(elements) && elements.length) {
      let index = 0
      let strippedAt = false
      while (index < elements.length) {
        const el = elements[index]
        if (el.type === 'text' && !String(el.attrs?.content ?? '').trim()) {
          index++
          continue
        }
        if (el.type === 'quote' && !strippedAt) {
          index++
          continue
        }
        if (el.type === 'at') {

          if (!selfId || el.attrs?.type === 'all' || String(el.attrs?.id ?? '') !== selfId) return ''
          strippedAt = true
          index++
          continue
        }
        break
      }
      if (strippedAt) {
        const rest = elements
          .slice(index)
          .filter((el) => el.type === 'text')
          .map((el) => String(el.attrs?.content ?? ''))
          .join('')
          .trimStart()
        return rest
      }
    }
    let raw = String(session.content ?? '').trimStart()
    while (raw.startsWith('<at ')) {
      const match = raw.match(/^<at\b([^>]*?)\/>/)
      if (!match) break
      const attrs = match[1] || ''
      if (/\btype\s*=\s*["']all["']/i.test(attrs)) break
      const idMatch = attrs.match(/\bid\s*=\s*["']([^"']+)["']/i)
      if (!selfId || !idMatch || idMatch[1] !== selfId) return ''
      raw = raw.slice(match[0].length).trimStart()
    }
    return raw
  }

  private findCommand(
    session: PipelineSession,
    filtered = true,
  ): {
    command: string
    trigger: string
    args: string
    prefixed: boolean
  } | null {
    const text = this.extractCommandText(session)

    for (const prefix of this.config.commandPrefixes) {
      if (!prefix) continue
      if (!matchesPrefix(text, prefix)) continue
      const found = this.lookup(text.slice(prefix.length).trimStart(), session, filtered)
      if (found) return { ...found, prefixed: true }
    }

    if (this.config.commandPrefixes.includes(null)) {
      const resolved = this.findPath(text, session, filtered)
      if (resolved) return { ...resolved, prefixed: false }
    }
    return null
  }

  private async run(index: number, session: PipelineSession): Promise<PipelineResult> {
    if (index >= this.entries.length) return NOT_CONSUMED
    const entry = this.entries[index]
    let downstream: Promise<PipelineResult> | undefined
    let active = true
    const next: Next = () =>
      (downstream ??= active ? this.run(index + 1, session) : Promise.resolve(NOT_CONSUMED))

    try {
      const value = await withTimeout(entry.fn(session, next), entry.options.timeoutMs)

      if (!downstream) return { handled: true, by: 'middleware', value }
      return downstream
    } catch (error) {
      this.report(entry.name, error)
      if (entry.options.onError === 'throw') throw error

      if (hasSent(session)) return { handled: true, by: 'middleware', error: messageOf(error) }
      return downstream ?? this.run(index + 1, session)
    } finally {
      active = false
    }
  }

  private report(stage: string, error: unknown): void {
    try {
      this.onError?.({ stage, error })
    } catch {}
  }

  private positionOf(before?: string, after?: string): number {
    if (before) {
      if (before === 'middleware') return 0
      if (before === 'llm') return this.entries.length
      const i = this.entries.findIndex((e) => e.name === before)
      return i
    }
    if (after) {
      if (after === 'command') return 0
      if (after === 'middleware') return this.entries.length
      const i = this.entries.findIndex((e) => e.name === after)
      return i < 0 ? -1 : i + 1
    }
    return this.entries.length
  }
}

function messageOf(error: unknown): string {
  return String((error as { message?: string })?.message ?? error).slice(0, 300)
}

function hasSent(session: PipelineSession): boolean {
  return Number((session as { sentCount?: number }).sentCount) > 0
}

function forkSession(session: PipelineSession, content: string): PipelineSession {
  if (typeof session.withContent === 'function') return session.withContent(content)
  return Object.assign(Object.create(Object.getPrototypeOf(session)) as PipelineSession, session, {
    content,
  })
}

function withTimeout<T>(value: T | Promise<T>, timeoutMs?: number): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return Promise.resolve(value)
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`中间件超时（${timeoutMs}ms）`)), timeoutMs)
    Promise.resolve(value)
      .then(resolve, reject)
      .finally(() => clearTimeout(timer))
  })
}
