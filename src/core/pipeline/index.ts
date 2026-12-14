import { isSendReceipt } from '../bot/send-events.ts'
import { RegistrationConflict } from '../module/conflict.ts'
import { defaultAuthoritiesFor } from './overrides.ts'

import type { SessionLike } from '../../types/core/session.ts'
import { deliverMessage, runInteractiveCommand } from './prompt.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import type {
  CommandGrant,
  CommandHandler,
  CommandInfo,
  CommandOptions,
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

export function normalizeCommandName(raw: unknown): string {
  return String(raw ?? '').trim()
}

export class Pipeline {
  private readonly entries: Entry[] = []
  private readonly commands = new Map<string, CommandOptions & { handler: CommandHandler }>()
  private llmHandler: LlmHandler | null = null
  private readonly onError?: (info: PipelineErrorInfo) => void
  private grant?: CommandGrant
  private readonly allowCommand?: CommandGrant
  private getCommandOverrides?: () => Record<string, CommandOverrideConfig> | undefined
  private readonly cooldowns = new Map<string, number>()
  private seq = 0
  private readonly executing = new AsyncLocalStorage<boolean>()
  private readonly ownerOnly = new WeakSet<PipelineSession>()
  config: PipelineConfig = { ...DEFAULT_CONFIG }

  constructor(options: PipelineOptions = {}) {
    const { onError, grant, allowCommand, getCommandOverrides, ...config } = options
    this.allowCommand = allowCommand
    this.config = { ...DEFAULT_CONFIG, ...config }
    this.onError = onError
    this.grant = grant
    this.getCommandOverrides = getCommandOverrides
  }

  setGrant(grant: CommandGrant | undefined): void {
    this.grant = grant
  }

  setCommandOverrides(
    fn: (() => Record<string, CommandOverrideConfig> | undefined) | undefined,
  ): void {
    this.getCommandOverrides = fn
  }

  private overrideOf(primary: string): CommandOverrideConfig | undefined {
    const map = this.getCommandOverrides?.()
    return map?.[primary]
  }

  private primaryNames(): string[] {
    const out = new Set<string>()
    for (const [name, entry] of this.commands) {
      out.add(entry.primary || name)
    }
    return [...out]
  }

  private disabledSetOf(primary: string): Set<string> {
    const list = this.overrideOf(primary)?.disabledNames ?? []
    return new Set(list.map((item) => normalizeCommandName(item).toLowerCase()).filter(Boolean))
  }

  private triggerNamesOf(primary: string): string[] {
    const main = this.commands.get(primary)
    if (!main) return []
    const disabled = this.disabledSetOf(primary)
    const raw = [primary, ...(main.aliases ?? []), ...(this.overrideOf(primary)?.aliases ?? [])]
    const seen = new Set<string>()
    const out: string[] = []
    for (const item of raw) {
      const trimmed = normalizeCommandName(item)
      if (!trimmed) continue
      const lower = trimmed.toLowerCase()
      if (disabled.has(lower) || seen.has(lower)) continue
      seen.add(lower)
      out.push(trimmed)
    }
    return out
  }

  private resolveActiveCommand(
    candidate: string,
    session: PipelineSession,
    filtered: boolean,
  ): { primary: string; trigger: string } | null {
    if (!candidate) return null
    const lower = candidate.toLowerCase()
    for (const primary of this.primaryNames()) {
      const triggers = this.triggerNamesOf(primary)
      const exact = triggers.find((item) => item === candidate)
      const matched = exact ?? triggers.find((item) => item.toLowerCase() === lower)
      if (matched && this.matches(primary, session, filtered)) {
        return { primary, trigger: matched }
      }
    }
    return null
  }

  list(session?: PipelineSession, instance?: string): CommandInfo[] {
    const out = new Map<string, CommandInfo>()
    for (const [name, entry] of this.commands) {
      const primary = entry.primary || name
      if (out.has(primary)) continue
      const owner = this.commands.get(primary) ?? entry
      if (instance && (owner.instance ?? owner.module) !== instance) continue
      const info = this.infoOf(primary)
      if (
        session &&
        (!this.triggerNamesOf(primary).length ||
          !(this.matches(primary, session) && this.allowed(session, info)))
      )
        continue
      out.set(primary, info)
    }
    return [...out.values()]
  }

  private infoOf(name: string): CommandInfo {
    const entry = this.commands.get(name)
    if (!entry) return { name, aliases: [], description: '子指令目录', module: '', authority: 1 }
    const primary = entry.primary || name
    const main = this.commands.get(primary) ?? entry
    const override = this.overrideOf(primary)
    const declaredAliases = [...(main.aliases ?? [])]
    const disabled = this.disabledSetOf(primary)
    const mergedAliases = [
      ...new Set(
        [...declaredAliases, ...(override?.aliases ?? [])].filter(
          (alias) => alias && alias !== primary && !disabled.has(alias.toLowerCase()),
        ),
      ),
    ]
    const authorities = Array.isArray(override?.authorities)
      ? [...override.authorities]
      : defaultAuthoritiesFor(main.authority ?? 1)
    return {
      name: primary,
      aliases: mergedAliases,
      declaredAliases,
      disabledNames: override?.disabledNames ? [...override.disabledNames] : [],
      cooldownSec: override?.cooldownSec ?? 0,
      authorities,
      ...(override ? { override } : {}),
      description: main.description ?? '',
      ...(main.examples?.length && { examples: [...main.examples] }),
      ...(main.usage && { usage: main.usage }),
      authority: main.authority ?? 1,
      module: main.module ?? '',
      ...(main.instance ? { instance: main.instance } : {}),
      ...(main.silentUnpermitted ? { silentUnpermitted: true } : {}),
    }
  }

  private allowed(session: PipelineSession, info: CommandInfo): boolean {
    if (this.allowCommand && !this.allowCommand(session, info)) return false
    if (Array.isArray(info.override?.authorities)) {
      const level = session.authority ?? 1
      return info.override.authorities.includes(level)
    }
    if ((session.authority ?? 1) >= info.authority) return true
    try {
      return Boolean(this.grant?.(session, info))
    } catch {
      return false
    }
  }

  private checkCooldown(session: PipelineSession, info: CommandInfo): boolean {
    const sec = info.cooldownSec ?? 0
    if (sec <= 0) return true
    const key = `${info.name}\0${session.bot?.platform ?? ''}\0${session.channelId ?? ''}\0${session.userId ?? ''}`
    const now = Date.now()
    const last = this.cooldowns.get(key) ?? 0
    if (last > 0 && now - last < sec * 1000) return false
    if (this.cooldowns.size > 2000) {
      for (const [k, ts] of this.cooldowns) {
        if (now - ts > 86400 * 1000) this.cooldowns.delete(k)
      }
    }
    this.cooldowns.set(key, now)
    return true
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

  command(name: string, handler: CommandHandler, options: CommandOptions = {}): () => void {
    const cleanName = normalizeCommandName(name)
    if (!cleanName) throw new Error('指令名不能为空')
    const cleanPrimary = options.primary ? normalizeCommandName(options.primary) : undefined
    const cleanAliases = Array.isArray(options.aliases)
      ? [...new Set(options.aliases.map((item) => normalizeCommandName(item)).filter(Boolean))]
      : undefined
    for (const [registered, existing] of this.commands) {
      if (registered.toLowerCase() === cleanName.toLowerCase()) {
        throw new RegistrationConflict(
          '指令',
          cleanName,
          existing.instance || existing.module || 'core',
          options.instance || options.module || 'core',
        )
      }
    }
    const entry = {
      ...options,
      builtinOwnerCommand: options.module === 'owner-commands' && options.builtinOwnerCommand === true,
      ...(cleanPrimary ? { primary: cleanPrimary } : {}),
      ...(cleanAliases ? { aliases: cleanAliases } : {}),
      handler,
    }
    this.commands.set(cleanName, entry)
    return () => {
      if (this.commands.get(cleanName) === entry) this.commands.delete(cleanName)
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
    if (session.authority !== 5) return null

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

  private childHelp(parent: string, session: PipelineSession) {
    const children = new Map<string, string>()
    const prefix = parent.toLowerCase() + '.'
    for (const primary of this.primaryNames()) {
      if (
        !primary.toLowerCase().startsWith(prefix) ||
        !this.triggerNamesOf(primary).includes(primary) ||
        !this.matches(primary, session)
      )
        continue
      const info = this.infoOf(primary)
      if (!this.allowed(session, info)) continue
      const tail = primary.slice(prefix.length)
      const name = tail.split('.')[0]
      if (!children.has(name) || name === tail)
        children.set(name, name === tail ? info.description : '')
    }
    if (!children.size) return ''
    return [
      '当前子指令有：',
      ...Array.from(children, ([name, description]) =>
        description ? name + '：' + description : name,
      ),
    ].join('\n')
  }

  private findPath(rest: string, session: PipelineSession, filtered: boolean) {
    let { command, args } = splitWord(rest)
    if (!command) return null
    let match: { command: string; trigger: string; args: string } | null = null
    const names = this.primaryNames()
    while (command) {
      const resolved = this.resolveActiveCommand(command, session, filtered)
      const key = command.toLowerCase()
      const hasChildren = names.some((name) => name.toLowerCase().startsWith(key + '.'))
      if (resolved) match = { command: resolved.primary, trigger: resolved.trigger, args }
      else if (
        hasChildren &&
        !args &&
        !names.some((name) => name.toLowerCase() === key) &&
        this.childHelp(command, session)
      )
        return { command, trigger: command, args: '' }
      if (!args || !hasChildren) break
      const next = splitWord(args)
      command += '.' + next.command
      args = next.args
    }
    return match
  }

  private lookup(
    rest: string,
    session: PipelineSession,
    filtered: boolean,
  ): { command: string; trigger: string; args: string } | null {
    const path = this.findPath(rest, session, filtered)
    if (path) return path
    const { command } = splitWord(rest)
    const gluedCandidates: Array<{ primary: string; trigger: string }> = []
    for (const primary of this.primaryNames()) {
      if (!this.matches(primary, session, filtered)) continue
      for (const trigger of this.triggerNamesOf(primary)) {
        if (/[一-龥]/.test(trigger) && command.startsWith(trigger)) {
          gluedCandidates.push({ primary, trigger })
        }
      }
    }
    gluedCandidates.sort((a, b) => b.trigger.length - a.trigger.length)
    const glued = gluedCandidates[0]
    return glued
      ? {
          command: glued.primary,
          trigger: glued.trigger,
          args: rest.slice(glued.trigger.length).trim(),
        }
      : null
  }

  private matches(command: string, session: PipelineSession, filtered = true): boolean {
    const entry = this.commands.get(command)
    if (!entry || (this.ownerOnly.has(session) && !entry.builtinOwnerCommand)) return false
    const filter = entry.filter
    if (!filter || !filtered) return true
    try {
      return Boolean(filter(session))
    } catch {
      return false
    }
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

function splitWord(source: string): { command: string; args: string } {
  const match = source.match(/^(\S+)(?:\s+([\s\S]*))?$/)
  if (!match) return { command: '', args: '' }
  return { command: match[1], args: (match[2] ?? '').trim() }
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
