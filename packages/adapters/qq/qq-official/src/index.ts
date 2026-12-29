import { emitAdapterMessage } from '../../../../../src/core/message/satori/event.ts'
import type {
  AdapterRuntime,
  AdapterSpec,
  InboundMessage,
} from '../../../../../src/types/adapter/adapter.ts'
import type { BotLike } from '../../../../../src/types/adapter/bot.ts'
import { AccessTokenProvider } from './common/access-token.ts'
import { retryNotice } from '../../../heartbeat.ts'
import { QQGateway, type GatewaySocket } from './common/gateway.ts'
import { QQOpenApi } from './common/openapi.ts'
import { QQOfficialBot } from './bot.ts'

export { QQOfficialBot }
export type { QQOfficialBotInit } from './bot.ts'
export type { QQOfficialMessageParams } from './bot.ts'

export interface QQOfficialBotSpecOptions {
  voiceData?: (source: string) => Promise<string>
  appId?: string
  clientSecret?: string

  intents?: number
  name?: string
  wsUrl?: string
  apiBase?: string
  tokenEndpoint?: string
  fetchImpl?: typeof fetch
  socketFactory?: (url: string) => GatewaySocket
}

export const QQ_OFFICIAL_DEFAULT_INTENTS = 1 << 25

const disconnectOf = new WeakMap<BotLike, () => void>()

export function createQQOfficialBotSpec(defaults: QQOfficialBotSpecOptions = {}): AdapterSpec {
  return {
    platform: 'qq',
    events: [
      'message-created',
      'guild-member-added',
      'guild-member-updated',
      'guild-member-removed',
    ],
    name: defaults.name || 'QQ 官方机器人',

    async connect(rawConfig, runtime: AdapterRuntime): Promise<BotLike> {
      const config = { ...defaults, ...((rawConfig ?? {}) as QQOfficialBotSpecOptions) }
      const appId = String(config.appId ?? '')
      const clientSecret = String(config.clientSecret ?? '')
      if (!appId || !clientSecret) throw new Error('QQ 官方机器人适配器要填 appId 和 clientSecret')

      const token = new AccessTokenProvider({
        appId,
        clientSecret,
        endpoint: config.tokenEndpoint,
        fetchImpl: config.fetchImpl,
      })
      const api = new QQOpenApi({
        token: () => token.get(),
        baseUrl: config.apiBase,
        fetchImpl: config.fetchImpl,
        log: runtime.log,
      })
      const bot = new QQOfficialBot({
        api,
        voiceData: defaults.voiceData,
        log: { warn: (...args) => runtime.log(args.map(String).join(' ')) },
      })

      const gatewayUrl = config.wsUrl ?? (await api.request<{ url: string }>('GET', '/gateway')).url
      if (!gatewayUrl || new URL(gatewayUrl).protocol !== 'wss:')
        throw new Error('QQ 开放平台未返回有效的 WSS 网关')
      const gateway = new QQGateway({
        timers: runtime.timers,
        url: gatewayUrl,
        intents: config.intents ?? QQ_OFFICIAL_DEFAULT_INTENTS,
        token: () => token.get(),
        socketFactory: config.socketFactory,
        log: runtime.log,
        invalidateToken: () => token.invalidate(),
        onDown(reason, retryMs) {
          const detail = retryMs ? retryNotice(reason, retryMs) : reason
          bot.markOffline(detail)
          runtime.statusChanged?.(detail)
        },
        onDispatch: (type, data, sn) => {
          if (type === 'READY') {
            const selfId = String((data.user as { id?: string } | undefined)?.id ?? '')
            if (!selfId || (bot.selfId && selfId !== bot.selfId)) {
              bot.markOffline('网关登录账号不匹配')
              runtime.statusChanged?.('网关登录账号不匹配')
              gateway.close()
              return
            }
            bot.setSelfId(selfId, data.user)
          }
          if (type === 'READY' || (type === 'RESUMED' && bot.selfId)) {
            bot.markOnline()
            runtime.statusChanged?.()
            return
          }
          if (bot.status !== 'online') return
          const message = inboundOf(type, data)
          if (message) {
            bot.dispatch(message, () => emitAdapterMessage(runtime, { ...message, sn }))
            return
          }
          const memberEvents = {
            GUILD_MEMBER_ADD: 'guild-member-added',
            GUILD_MEMBER_UPDATE: 'guild-member-updated',
            GUILD_MEMBER_REMOVE: 'guild-member-removed',
          }
          const event = memberEvents[type]
          if (event && data.guild_id && data.user?.id) {
            const user = { id: String(data.user.id), name: data.user.username }
            runtime.emitEvent?.(event, {
              type: event,
              sn,
              timestamp: Date.now(),
              guild: { id: String(data.guild_id) },
              user,
              member: { user, nick: data.nick },
              operator: data.op_user_id ? { id: String(data.op_user_id) } : undefined,
            })
          }
          runtime.emitEvent?.(type, data)
        },
      })

      const cancel = () => gateway.close()
      runtime.signal?.throwIfAborted()
      runtime.signal?.addEventListener('abort', cancel, { once: true })
      try {
        await gateway.connect()
      } catch (error) {
        gateway.close()
        throw error
      } finally {
        runtime.signal?.removeEventListener('abort', cancel)
      }
      if (!bot.selfId || bot.status !== 'online') {
        gateway.close()
        throw new Error('QQ 官方机器人网关 READY 里没有 user.id')
      }
      runtime.log(`QQ 官方机器人适配器上线：qq/${bot.selfId}`)
      disconnectOf.set(bot, () => {
        gateway.close()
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

export function inboundOf(type: string, data: Record<string, any>): InboundMessage | null {
  if (type !== 'GROUP_AT_MESSAGE_CREATE' && type !== 'C2C_MESSAGE_CREATE') return null
  const author = (data.author ?? {}) as {
    id?: string
    member_openid?: string
    user_openid?: string
  }
  const group = type === 'GROUP_AT_MESSAGE_CREATE'
  const userId = String(
    group ? (author.member_openid ?? author.id ?? '') : (author.user_openid ?? author.id ?? ''),
  )
  const channelId = group ? String(data.group_openid ?? '') : userId
  if (!userId || !channelId) return null
  return {
    type: group ? 'group' : 'private',
    channelId,
    userId,
    userName: userId,
    content: String(data.content ?? '').trim(),
    messageId: data.id === undefined ? undefined : String(data.id),
    timestamp: Date.parse(String(data.timestamp ?? '')) || Date.now(),
    raw: data,
  }
}
