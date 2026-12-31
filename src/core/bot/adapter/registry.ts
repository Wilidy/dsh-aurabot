import { adapterMessage, inboundFromEvent, messageEvent } from '../../message/satori/event.ts'
import type { AdapterMessageContext, SatoriMessageInput } from '../../../types/adapter/satori.ts'
import type { MessageEvent } from '../../../types/core/session.ts'
import type {
  AdapterHandle,
  AdapterInfo,
  AdapterRuntime,
  AdapterSpec,
  InboundMessage,
} from '../../../types/adapter/adapter.ts'
import { sandboxAdapterId } from '../sandbox.ts'
import { loginSnapshot, rememberBotUser } from '../instance/protocol.ts'
import type { Login } from '../../../types/adapter/protocol.ts'
import type { AdapterBot } from '../../../types/adapter/protocol.ts'
import type { ConnectedBot as BotLike } from '../../../types/adapter/protocol.ts'
import { redact } from '../../support/log/redact.ts'
import { adapterSetupHint } from './setup-error.ts'
import { startAdapter } from './contract.ts'
import type { BotRegistry } from '../instance/registry.ts'
import { botKey, findBot } from '../instance/registry.ts'

export interface AdapterRegistryDeps {
  bots: BotRegistry
  log: (message: string) => void

  onLogin?: (type: LoginEvent, bot: BotLike, login: Login) => void
  onSatori?: (bot: BotLike, event: MessageEvent, context: AdapterMessageContext) => void
  onMessage?: (bot: BotLike, message: InboundMessage) => void

  onEvent?: (platform: string, event: string, payload: unknown, bot: BotLike) => void

  wrapBot?: (bot: AdapterBot, spec: AdapterSpec, instanceId?: string) => BotLike

  speak?: (text: string) => Promise<string>
}

interface ConnectionInfo {
  protocol?: string
  nativeActions?: readonly string[]
  instance: string
  platform: string
  id: string
  selfId: string
  nickname?: string
  avatar?: string
  status: string
  reason?: string
}

type LoginEvent = 'login-added' | 'login-updated' | 'login-removed'

interface Entry {
  announce: (removed?: boolean) => void
  reason?: string
  instance?: string
  platform: string
  name: string
  bot: BotLike
  startedAt: number
  handle: AdapterHandle
}

export class AdapterRegistry {
  private readonly deps: AdapterRegistryDeps
  private readonly entries = new Map<string, Entry>()
  private readonly connecting = new Map<
    symbol,
    { instance: string; platform: string; signal: AbortSignal; reason?: string }
  >()
  private readonly failures = new Map<string, ConnectionInfo>()
  private lifetime = new AbortController()
  private readonly listeners = new Set<() => void>()

  constructor(deps: AdapterRegistryDeps) {
    this.deps = deps
  }

  async start(
    spec: AdapterSpec,
    config?: unknown,
    owner?: AbortSignal,
    instance?: string,
    scoped = false,
    timers?: AdapterRuntime['timers'],
  ): Promise<AdapterHandle> {
    const resolved = spec?.resolvePlatform?.(config)
    const platform = String(resolved || spec?.platform || '').trim()
    if (!platform) throw new Error('适配器要声明 platform')

    const signal = owner ? AbortSignal.any([owner, this.lifetime.signal]) : this.lifetime.signal
    signal.throwIfAborted()
    const pending: Array<(bot: BotLike) => void> = []
    let entry: Entry | undefined
    let closed = false
    const deliver = (action: (bot: BotLike) => void) => {
      if (closed || signal.aborted) return
      if (!entry) {
        if (pending.length < 100) pending.push(action)
        return
      }
      if (this.entries.get(botKey(platform, entry.bot.id)) === entry) action(entry.bot)
    }
    let lastLogin: Login | undefined
    let metadata: Pick<Login, 'sn' | 'features' | 'adapter'> = {}
    let upstreamRemoved = false
    let initialLogin: Login | undefined
    let profileRevision = 0
    const applyLogin = (resource?: Login) => {
      if (!resource || !entry || (resource.user?.id && resource.user.id !== entry.bot.selfId))
        return
      if (resource.sn != null) metadata.sn = resource.sn
      if (resource.features) metadata.features = [...resource.features]
      if (resource.adapter) metadata.adapter = resource.adapter
      if (resource.user) {
        profileRevision++
        rememberBotUser(entry.bot, resource.user)
      }
    }
    const announce = (removed = false) => {
      if (!entry) return
      const login = { ...metadata, ...loginSnapshot(entry.bot) }
      if (removed) {
        if (!lastLogin) return
        const previous = lastLogin
        lastLogin = undefined
        this.deps.onLogin?.('login-removed', entry.bot, { ...previous, status: 0 })
      } else if (!upstreamRemoved && JSON.stringify(login) !== JSON.stringify(lastLogin)) {
        const event = lastLogin ? 'login-updated' : 'login-added'
        lastLogin = login
        this.deps.onLogin?.(event, entry.bot, structuredClone(login))
      }
    }
    const emitSatori = (input: SatoriMessageInput, context: AdapterMessageContext = {}) => {
      deliver((bot) => {
        if (
          input?.type !== 'message-created' || !input.message ||
          typeof input.user?.id !== 'string' || !input.user.id ||
          typeof input.channel?.id !== 'string' || !input.channel.id ||
          (input.channel.type !== 0 && input.channel.type !== 1)
        ) return
        if ((input.login?.platform && input.login.platform !== bot.platform) ||
          (input.login?.user?.id && input.login.user.id !== bot.selfId)) return
        const event = messageEvent(bot, input, context, metadata.sn)
        if (this.deps.onSatori) this.deps.onSatori(bot, event, context)
        else this.deps.onMessage?.(bot, inboundFromEvent(event, context))
      })
    }
    const runtime: AdapterRuntime = {
      signal,
      timers,
      platform,
      log: this.deps.log,
      speak: this.deps.speak,
      emitSatori,
      emitMessage: (message) => {
        if (!this.deps.onSatori) return deliver((bot) => this.deps.onMessage?.(bot, message))
        const { event, context } = adapterMessage(message)
        emitSatori(event, context)
      },
      emitEvent: (event, payload) => {
        const lifecycle =
          event === 'login-added' || event === 'login-updated' || event === 'login-removed'
        const resource = lifecycle ? (payload as { login?: Login })?.login : undefined
        if (!entry && event === 'login-added') initialLogin ??= resource
        deliver((bot) => {
          if (lifecycle) {
            upstreamRemoved = event === 'login-removed'
            applyLogin(resource)
            announce(upstreamRemoved)
          }
          this.deps.onEvent?.(platform, event, payload, bot)
        })
      },
    }
    const attempt = Symbol()
    if (instance) {
      this.failures.delete(instance)
      this.connecting.set(attempt, { instance, platform, signal })
    }
    const refreshProfile = () => {
      const current = entry
      const revision = ++profileRevision
      if (!current || current.bot.status !== 'online') return
      void Promise.resolve()
        .then(() => current.bot.getSelf())
        .then((user) => {
          if (
            closed ||
            revision !== profileRevision ||
            signal.aborted ||
            !user ||
            upstreamRemoved ||
            this.entries.get(botKey(platform, current.bot.id)) !== current
          )
            return
          if (user.id !== current.bot.selfId) return
          announce()
          this.changed()
        })
        .catch(() => {})
    }

    const instanceIdentity = scoped || (platform === 'sandbox' && instance !== sandboxAdapterId)
    const wrapBot = this.deps.wrapBot
    const connection = await startAdapter(this.deps.bots, spec, config, runtime, {
      platform,
      wrapBot:
        wrapBot && ((bot, spec) => wrapBot(bot, spec, instanceIdentity ? instance : undefined)),
      active: () => !signal.aborted,
      statusChanged: (reason) => {
        if (!entry) {
          const pending = this.connecting.get(attempt)
          if (pending && reason && !signal.aborted) {
            pending.reason = redact(reason).slice(0, 400)
            this.changed()
          }
          return
        }
        announce()
        refreshProfile()
        entry.reason = reason ? redact(reason).slice(0, 400) : undefined
        this.changed()
      },
    })
      .catch((error) => {
        if (instance && !signal.aborted) {
          this.deps.log(
            '适配器 ' + instance + ' 连接失败：' + redact(error?.message ?? error).slice(0, 400),
          )
          const failure = {
            instance,
            platform,
            id: '',
            selfId: '',
            status: 'error',
            reason: redact(adapterSetupHint(error)).slice(0, 400) || '连接失败，请查看适配器日志',
          }
          this.failures.set(instance, failure)
          signal.addEventListener(
            'abort',
            () => {
              if (this.failures.get(instance) === failure) this.failures.delete(instance)
            },
            { once: true },
          )
        }
        throw error
      })
      .finally(() => this.connecting.delete(attempt))
    const bot = connection.bot
    if (signal.aborted) {
      await connection.dispose()
      throw new Error(`适配器 ${platform} 已停止`)
    }
    const key = botKey(platform, bot.id)
    const previous = this.entries.get(key)
    const handle: AdapterHandle = {
      bot,
      dispose: async () => {
        if (closed) return
        closed = true
        if (this.entries.get(key) === entry) {
          announce(true)
          this.entries.delete(key)
          this.changed()
        }
        await connection.dispose()
      },
    }
    previous?.announce(true)
    entry = {
      announce,
      platform,
      bot,
      instance,
      handle,
      name: spec.name || platform,
      startedAt: Date.now(),
    }
    this.entries.set(key, entry)
    applyLogin(initialLogin)
    announce()
    refreshProfile()
    this.changed()
    try {
      for (const action of pending.splice(0)) deliver(action)
    } catch (error) {
      await handle.dispose()
      throw error
    } finally {
      await previous?.handle?.dispose()
    }
    return handle
  }

  list(): AdapterInfo[] {
    return [...this.entries.values()].map((entry) => ({
      platform: entry.platform,
      name: entry.name,
      id: entry.bot.id,
      selfId: String(entry.bot.selfId || ''),
      status: entry.bot.status,
    }))
  }

  instanceOf(platform: string, botId: string): string | undefined {
    return this.entries.get(botKey(platform, botId))?.instance
  }

  connections(): ConnectionInfo[] {
    const online = [...this.entries.values()].map(({ instance, platform, bot, reason }) => {
      const user = bot.user
      return {
        nickname: user?.nick || user?.name,
        avatar: user?.avatar,
        nativeActions: bot.nativeActions,
        protocol: bot.protocol,
        instance: instance || '',
        platform,
        id: bot.id,
        selfId: bot.selfId,
        status: bot.status,
        ...(reason && { reason }),
      }
    })
    const pending = [...this.connecting.values()]
      .filter((row) => !row.signal.aborted)
      .map(({ instance, platform, reason }) => ({
        instance,
        platform,
        ...(reason && { reason }),
        id: '',
        selfId: '',
        status: 'connecting',
      }))
    return [...online, ...pending, ...this.failures.values()]
  }

  get(id: string, platform?: string): BotLike | undefined {
    if (platform !== undefined) return this.entries.get(botKey(platform, id))?.bot
    return findBot(
      Array.from(this.entries.values(), (entry) => entry.bot),
      id,
    )
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async stopAll(): Promise<void> {
    this.lifetime.abort()
    this.lifetime = new AbortController()
    const handles = [...this.entries.values()].map((entry) => entry.handle)
    for (const handle of handles) await handle.dispose().catch(() => {})
  }

  private changed(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {}
    }
  }
}
