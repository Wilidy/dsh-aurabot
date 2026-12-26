import { executingPlugin, runPlugin, withRenderTarget } from './execution.ts'
import { requestTurn } from '../../pipeline/turn-request.ts'
import { matchResponse } from './application.ts'
import { Argv } from './runtime.ts'
import { withCommandLifetime } from '../../pipeline/prompt.ts'
import type { CommandArg, CommandBuilder } from '../../../types/plugin/ctx.ts'
import type {
  CommandOptions,
  Middleware,
  MiddlewareOptions,
  SessionFilter,
} from '../../../types/plugin/pipeline.ts'
import { withActiveBot } from './bot-scope.ts'
import type { ContextBindings } from './context-bindings.ts'
import { filterSession } from './context-events.ts'

export function installContextCommands(bindings: ContextBindings) {
  const { api, extras, native, ctx, value, runHere, sessionFilter } = bindings
  const pipeline = extras.pipeline
  value(
    'requestTurn',
    (session) =>
      !api.signal.aborted &&
      (!sessionFilter || sessionFilter(session)) &&
      requestTurn(session),
  )
  value('middleware', (fn: Middleware, options?: boolean | MiddlewareOptions) => {
    if (!pipeline) return () => {}
    const off = pipeline.use(
      (session, next) => {
        if (sessionFilter && !sessionFilter(session)) return next()
        const previous = executingPlugin()
        return runHere(() => withRenderTarget(session, () => withCommandLifetime(api.signal, () =>
          withActiveBot(session, () => fn(session, () => runPlugin(previous, () => withCommandLifetime(undefined, next)))),
        )))
      },
      typeof options === 'boolean' ? { prepend: options } : options,
    )
    api.onDispose(off)
    return off
  })
  const composeSessionFilter = (filter?: SessionFilter): SessionFilter | undefined => {
    if (!sessionFilter) return filter
    if (!filter) return sessionFilter
    return (session) => Boolean(sessionFilter!(session) && filter(session))
  }
  const registerCommand = (
    signature: string,
    handler: (...args: any[]) => unknown,
    filter?: SessionFilter,
    meta: CommandOptions = {},
  ) => {
    if (!pipeline) return () => {}
    if (api.settings().registerCommands === false) return () => {}
    const parsed = parseSignature(signature)
    if (!meta.primary && !parsed.name.startsWith('/') && parsed.name.includes('/')) {
      const short = parsed.name.slice(parsed.name.lastIndexOf('/') + 1)
      parsed.name = parsed.name.replaceAll('/', '.')
      meta = { ...meta, aliases: [short] }
    }
    const off = pipeline.command(
      parsed.name,
      (...args) =>
        withCommandLifetime(api.signal, () =>
          runHere(() => withRenderTarget(args[0], () => withActiveBot(args[0], () => handler(...args)))),
        ) as any,
      {
        authority: 1,
        ...meta,
        filter: composeSessionFilter(filter),
        module: api.id,
        instance: api.instanceId,

        builtinOwnerCommand: api.source === 'builtin' && api.id === 'owner-commands',
      },
    )
    api.onDispose(off)
    return off
  }
  const commandTool = extras.commandTool
  const commandBuilder = (
    signature: string,
    filter: SessionFilter,
    description = '',
    config: CommandOptions = {},
  ): CommandBuilder => {
    const selected = native.intersect((session) => !filter || filter(filterSession(session)))
    const previous = new Set(selected.$commander._commandList)
    const cleanSignature = normalizeCommandSignature(signature)
    const command = selected.command(cleanSignature, description, config)
    const name = command.name
    const head = parseSignature(cleanSignature).name
    if (!head.startsWith('/') && head.includes('/'))
      command.alias(head.slice(head.lastIndexOf('/') + 1))
    const meta = {
      description,
      usage: '',
      aliases: Object.keys(command._aliases).filter((alias) => alias !== name),
      authority: config.authority ?? 1,
      ...(config.silentUnpermitted ? { silentUnpermitted: true } : {}),
    }
    const registrations = new Map<string, () => void>()
    const extras: (() => void)[] = []
    const invoke = async (session, raw: string, alias: string) => {
      const defaults = command._aliases[alias]
      const parsed = command.parse({
        ...Argv.parse(raw),
        session,
        args: [...(defaults?.args ?? [])],
        options: { ...defaults?.options },
      })
      if (parsed.error) return parsed.error
      for (const key of Object.keys(parsed.options)) {
        const option = command._options[key]
        if (!option) continue
        if ((session.authority ?? 1) < (option.authority ?? 0)) return '权限不足，无法使用该选项。'
        if (
          option.permissions?.length &&
          !(await native.permissions.test(option.permissions, session))
        )
          return '权限不足，无法使用该选项。'
      }
      let live = true
      const callTool = async (key: string, args = {}) => {
        if (!live || api.signal?.aborted || !commandTool)
          return { ok: false, message: '当前指令无法调用工具' }
        return commandTool(session, key, args)
      }
      try {
        return await command.execute({ ...parsed, command, rawArgs: raw, callTool } as any)
      } finally {
        live = false
      }
    }
    let active = false
    const register = () => {
      if (!active) return
      for (const key of [name, ...meta.aliases]) {
        if (!registrations.has(key))
          registrations.set(
            key,
            registerCommand(key, invoke, filter, {
              ...meta,
              examples: command._examples,
              primary: name,
            }),
          )
      }
    }
    const unregister = () => {
      for (const off of registrations.values()) off()
      registrations.clear()
    }
    const override = {
      authority(level: number) {
        if (!Number.isInteger(level) || level < 0 || level > 5)
          throw new Error('指令权限等级范围是 0 至 5')
        command.config.authority = meta.authority = level
        unregister()
        register()
        return builder
      },
      description(text: string) {
        meta.description = String(text || '')
        unregister()
        register()
        return builder
      },
      usage(text) {
        command.usage(text)
        meta.usage = typeof text === 'string' ? text : ''
        unregister()
        register()
        return builder
      },
      alias(...names) {
        const cleaned = names.map((item) =>
          typeof item === 'string' ? normalizeAliasName(item) : item,
        )
        Reflect.apply(command.alias, command, cleaned)
        meta.aliases = Object.keys(command._aliases).filter((alias) => alias !== name)
        unregister()
        register()
        return builder
      },
      subcommand(
        def: string,
        descriptionOrConfig?: string | CommandOptions,
        options?: CommandOptions,
      ) {
        const desc = typeof descriptionOrConfig === 'string' ? descriptionOrConfig : ''
        const child = commandBuilder(
          name + (/^[./]/.test(def) ? '' : '/') + def,
          filter,
          desc,
          typeof descriptionOrConfig === 'object' ? descriptionOrConfig : options,
        )
        extras.push(() => child.dispose())
        return child
      },
      shortcut(pattern, options) {
        const before = new Set(selected.$processor._matchers)
        command.shortcut(pattern, options)
        const matcher = [...selected.$processor._matchers].find((item) => !before.has(item))
        if (matcher)
          extras.push(
            ctx.middleware(async (session, next) => {
              const response = matchResponse(selected, filterSession(session), matcher)
              if (!response) return next()
              const nodes = await response()
              const text = nodes[0]?.children?.map((child) => child.attrs.content).join('')
              if (!text) return next()
              const result = await pipeline?.execute?.(session, text)
              return result?.value
            }),
          )
        return builder
      },
      action(fn, prepend) {
        command.action(fn, prepend)
        active = true
        register()
        return builder
      },
      dispose() {
        active = false
        unregister()
        for (const off of extras.splice(0)) off()
        if (!previous.has(command) && selected.$commander.get(name) === command) command.dispose()
      },
    }
    const builder = new Proxy(command, {
      get(target, key) {
        if (Object.hasOwn(override, key)) return Reflect.get(override, key)
        const value = Reflect.get(target, key, target)
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          const result = Reflect.apply(value, target, args)
          return result === target ? builder : result
        }
      },
    }) as unknown as CommandBuilder
    api.onDispose(() => builder.dispose())
    return builder
  }
  value(
    'command',
    (
      signature: string,
      handler?: Function | string | CommandOptions,
      config?: CommandOptions,
      filter?: SessionFilter,
    ) => {
      if (typeof signature !== 'string' || !signature.trim())
        throw new TypeError('ctx.command 只接受非空字符串签名')
      return typeof handler === 'function'
        ? registerCommand(signature, handler as (...args: any[]) => unknown, filter)
        : commandBuilder(
            signature.trim(),
            filter,
            typeof handler === 'string' ? handler : '',
            typeof handler === 'object' ? handler : config,
          )
    },
  )

  value('commands', (session?: unknown) => pipeline?.list?.(session as any) ?? [])

}
export function parseSignature(signature: string): {
  name: string
  args: CommandArg[]
} {
  const text = String(signature || '').trim()
  const match = text.match(/^(\S+)\s*([\s\S]*)$/)
  const name = match?.[1] || text
  const rest = match?.[2] || ''
  const args: CommandArg[] = []
  const token = /<([^>]+)>|\[([^\]]+)\]/g
  let hit: RegExpExecArray | null
  while ((hit = token.exec(rest))) {
    const body = String(hit[1] ?? hit[2] ?? '').trim()
    if (!body) continue
    const [argName, argType] = body.split(':')
    args.push({
      name: argName.trim(),
      type: String(argType || 'string').trim(),
      required: Boolean(hit[1]),
    })
  }
  return { name, args }
}

export function parseValues(args: CommandArg[], raw: string): any[] {
  if (!args.length) return []
  const out: any[] = []
  let rest = String(raw ?? '').trim()
  for (const arg of args) {
    if (!rest) {
      out.push(undefined)
      continue
    }
    if (arg.type === 'text') {
      out.push(rest)
      rest = ''
      continue
    }
    const match = rest.match(/^(\S+)\s*([\s\S]*)$/)
    const value = match?.[1] ?? ''
    rest = String(match?.[2] ?? '').trim()
    out.push(arg.type === 'number' ? (value === '' ? undefined : Number(value)) : value)
  }
  return out
}
function normalizeCommandSignature(signature: string): string {
  return String(signature ?? '').trim()
}

function normalizeAliasName(raw: string): string {
  return String(raw ?? '').trim()
}
