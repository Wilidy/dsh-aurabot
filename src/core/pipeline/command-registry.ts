import { hasFullAccess } from '../config/permissions.ts'
import { RegistrationConflict } from '../module/conflict.ts'
import { defaultAuthoritiesFor } from './overrides.ts'
import type {
  CommandGrant,
  CommandHandler,
  CommandInfo,
  CommandOptions,
  CommandOverrideConfig,
  PipelineSession,
} from '../../types/plugin/pipeline.ts'

export function normalizeCommandName(raw: unknown): string {
  return String(raw ?? '').trim()
}

export function splitWord(source: string): { command: string; args: string } {
  const match = source.match(/^(\S+)(?:\s+([\s\S]*))?$/)
  if (!match) return { command: '', args: '' }
  return { command: match[1], args: (match[2] ?? '').trim() }
}

export class CommandRegistry {
  protected readonly commands = new Map<string, CommandOptions & { handler: CommandHandler }>()
  private grant?: CommandGrant
  private readonly allowCommand?: CommandGrant
  private getCommandOverrides?: () => Record<string, CommandOverrideConfig> | undefined
  private readonly cooldowns = new Map<string, number>()
  protected readonly ownerOnly = new WeakSet<PipelineSession>()

  constructor(
    grant?: CommandGrant,
    allowCommand?: CommandGrant,
    getCommandOverrides?: () => Record<string, CommandOverrideConfig> | undefined,
  ) {
    this.grant = grant
    this.allowCommand = allowCommand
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

  protected infoOf(name: string): CommandInfo {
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

  protected allowed(session: PipelineSession, info: CommandInfo): boolean {
    if (this.allowCommand && !this.allowCommand(session, info)) return false
    if (hasFullAccess(session.authority)) return true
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

  protected checkCooldown(session: PipelineSession, info: CommandInfo): boolean {
    if (hasFullAccess(session.authority)) return true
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

  protected childHelp(parent: string, session: PipelineSession) {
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

  protected findPath(rest: string, session: PipelineSession, filtered: boolean) {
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

  protected lookup(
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

}
