import { inboundFromEvent } from '../../../../src/core/message/satori/event.ts'
import type {
  AdapterRuntime,
  AdapterSpec,
  InboundMessage,
  SatoriMessageInput,
} from '../../../../src/types/adapter/adapter.ts'
import type { BotLike, Capability, ReplyElements } from '../../../../src/types/adapter/bot.ts'
import { LEGACY_SATORI_PLATFORMS } from '../../../../src/core/config/state/satori-platform.ts'
import { standardMessageElements } from '../../../../src/core/message/satori/satori.ts'
import { SatoriClient, type SatoriEvent, type SatoriLogin } from './client.ts'
import { SatoriBot } from './bot.ts'
import { CHANNEL_DIRECT, mapUser } from './mapping.ts'
import { heartbeatMs } from '../../heartbeat.ts'

export interface SatoriAdapterConfig {
  heartbeatSeconds?: number
  endpoint: string
  token?: string
  selfId?: string
  loginPlatform?: string

  platform?: string
}

function messageInput(
  event: SatoriEvent,
  bot: { rememberDirect(userId: string, channelId: string): void },
): SatoriMessageInput | null {
  if (event.type !== 'message-created' || !event.message) return null
  const user = mapUser(event.user)
  const id = String(event.channel?.id ?? '')
  if (!user.id || !id) return null
  const direct = event.channel?.type === CHANNEL_DIRECT
  if (direct) bot.rememberDirect(user.id, id)
  return {
    type: 'message-created',
    id: event.id == null ? undefined : String(event.id),
    sn: event.sn,
    timestamp: Number(event.timestamp) || Date.now(),
    user,
    channel: { ...event.channel, id, type: direct ? 1 : 0 },
    guild: event.guild?.id == null ? undefined : { ...event.guild, id: String(event.guild.id) },
    member: direct ? undefined : event.member,
    message: {
      content: event.message.content,
      created_at: event.message.created_at,
      id: event.message.id == null ? undefined : String(event.message.id),
    },
  }
}

export function inboundOf(
  event: SatoriEvent,
  bot: { rememberDirect(userId: string, channelId: string): void },
): InboundMessage | null {
  const input = messageInput(event, bot)
  return input && inboundFromEvent(input, { raw: event })
}

export function satoriAdapter(
  prepareContent?: (body: string) => string | Promise<string>,
  webSocketImpl?: typeof WebSocket,
  replyElements?: ReplyElements,
  capabilities: readonly Capability[] = standardMessageElements.map(([cap]) => cap),
): AdapterSpec {
  const messageCapabilities = new Set(capabilities)
  return {
    platform: 'satori',

    resolvePlatform: (config) =>
      String((config as SatoriAdapterConfig | undefined)?.platform || 'satori'),
    name: 'Satori 协议',

    async connect(config, runtime: AdapterRuntime): Promise<BotLike> {
      const cfg = (config ?? {}) as SatoriAdapterConfig
      if (!cfg.endpoint) throw new Error('Satori 适配器要填 endpoint')
      const platform = runtime.platform

      let selected: SatoriLogin | undefined
      let singleLogin = false
      let bound = false
      let bot: SatoriBot | null = null
      const client = new SatoriClient({
        timers: runtime.timers,
        webSocketImpl,
        endpoint: cfg.endpoint,
        heartbeatMs: heartbeatMs(cfg.heartbeatSeconds),
        token: cfg.token,
        platform,
        log: {
          debug: (...args) => runtime.log(args.map(String).join(' ')),
          info: (...args) => runtime.log(args.map(String).join(' ')),
          warn: (...args) => runtime.log(args.map(String).join(' ')),
          error: (...args) => runtime.log(args.map(String).join(' ')),
        },
        onReady: (logins) => {
          singleLogin = logins.length === 1
          const generic =
            !selected &&
            !cfg.loginPlatform &&
            (cfg.platform === 'satori' || LEGACY_SATORI_PLATFORMS.includes(cfg.platform || ''))
          const platform = selected?.platform || cfg.loginPlatform || cfg.platform
          const selfId = selected?.user?.id || cfg.selfId
          const matches = logins.filter(
            (login) =>
              login.user?.id &&
              (generic ||
                !platform ||
                login.platform === platform ||
                (!cfg.loginPlatform &&
                  !selected &&
                  platform === 'qq' &&
                  login.platform === 'onebot')) &&
              (!selfId || login.user.id === selfId),
          )
          bound = matches.length === 1
          if (!bound) {
            bot.markOffline(
              matches.length
                ? '存在多个匹配账号，请读取账号并选择要接入的机器人'
                : '服务端没有匹配的账号，请重新读取账号并选择机器人',
            )
            runtime.statusChanged?.(bot.lastError)
            return
          }
          selected = matches[0]
          client.bindLogin(selected)
          bot.setLogin(selected)
          if (selected.status != null && selected.status !== 1)
            bot.markOffline('已连接服务端，等待账号上线或收到该账号的消息')
          else bot.markOnline()
          runtime.emitEvent?.('login-added', { login: selected })
          runtime.statusChanged?.(bot.lastError || undefined)
        },
        onEvent: (event) => {
          const eventPlatform = event.login?.platform ?? event.platform
          const eventAccount = event.login?.user?.id ?? event.self_id
          if (
            (eventPlatform != null && eventPlatform !== selected?.platform) ||
            (eventAccount != null && String(eventAccount) !== selected?.user?.id) ||
            (!singleLogin && (eventPlatform == null || eventAccount == null))
          )
            return
          if (!selected) return
          if (
            event.type === 'login-added' ||
            event.type === 'login-updated' ||
            event.type === 'login-removed'
          ) {
            bound = event.type !== 'login-removed'
            if (event.login) {
              selected = {
                ...selected,
                ...event.login,
                user: { ...selected.user, ...event.login.user },
              }
              bot.setLogin(selected)
              client.bindLogin(selected)
            }
            if (
              event.type === 'login-removed' ||
              (event.login?.status != null && event.login.status !== 1)
            )
              bot.markOffline('服务端报告该账号离线')
            else if (event.login?.status === 1) bot.markOnline()
            runtime.emitEvent?.(event.type, event)
            runtime.statusChanged?.(bot.lastError || undefined)
            return
          }
          if (!bound) return
          if (
            bot.status !== 'online' &&
            event.type === 'message-created' &&
            eventPlatform === selected.platform &&
            String(eventAccount) === selected.user.id
          ) {
            bot.markOnline()
            runtime.statusChanged?.()
          }
          if (bot.status !== 'online') return
          if (event.type === 'message-created') {
            const input = messageInput(event, bot)
            if (!input) return
            if (runtime.emitSatori) runtime.emitSatori(input, { raw: event })
            else runtime.emitMessage(inboundFromEvent(input, { raw: event }))
            return
          }
          runtime.emitEvent?.(event.type, event)
        },
        onDown(reason) {
          bound = false
          bot?.markOffline(reason)
          runtime.statusChanged?.(reason)
        },
      })

      bot = new SatoriBot(
        platform,
        client,
        runtime.log,
        messageCapabilities,
        prepareContent,
        replyElements,
      )
      const cancel = () => client.close()
      runtime.signal?.throwIfAborted()
      runtime.signal?.addEventListener('abort', cancel, { once: true })
      try {
        await client.connect()
        if (!bound) throw new Error(bot.lastError || 'Satori 没有可用的登录账号')
      } catch (error) {
        cancel()
        throw error
      } finally {
        runtime.signal?.removeEventListener('abort', cancel)
      }
      disconnectOf.set(bot, () => {
        client.close()
        bot.markOffline('适配器断开')
      })
      return bot
    },

    async disconnect(bot: BotLike): Promise<void> {
      const close = disconnectOf.get(bot)
      disconnectOf.delete(bot)
      close?.()
    },
  }
}

const disconnectOf = new WeakMap<BotLike, () => void>()
