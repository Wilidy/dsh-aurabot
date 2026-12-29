import { emitAdapterMessage } from '../../../../src/core/message/satori/event.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { pollDelay, retryNotice, waitForPoll } from '../../heartbeat.ts'
import { Schema } from '../../../../src/core/config/shape/schema.ts'
import type {
  AdapterHandle,
  AdapterRuntime,
  InboundMessage,
} from '../../../../src/types/adapter/adapter.ts'
import type { PluginContext } from '../../../../src/types/plugin/ctx.ts'
import { Session } from '../../../../src/core/pipeline/session.ts'
import { telegramApi, TelegramError, type Api } from './api.ts'
import { TelegramBot } from './bot.ts'
import { attachmentOf, displayName, inbound, type Person, type Update } from './message.ts'

export const name = 'adapter-telegram'
export const usage =
  '填写从 **BotFather** 获取的 Bot Token。使用自建 Bot API 服务时，再修改接口地址。'
export const kind = 'adapter'
export const reusable = true
export const reloadOnConfig = true
export const config = Schema.object({
  token: Schema.string().role('secret').required().description('从 BotFather 获取的 Bot Token'),
  pollingTimeout: Schema.natural()
    .min(1000)
    .max(50000)
    .default(25000)
    .description('长轮询等待时间（毫秒）'),
  retryTimes: Schema.natural().default(6).description('首次轮询失败后的常规重试次数，超过后转为低频探测'),
  retryInterval: Schema.natural()
    .min(100)
    .default(5000)
    .description('轮询失败后的重试等待时间（毫秒）'),
  slash: Schema.boolean().default(true).description('同步斜线指令菜单'),
  endpoint: Schema.string()
    .default('https://api.telegram.org')
    .description('Telegram Bot API 地址'),
})
interface Settings {
  token: string
  endpoint: string
  slash?: boolean
  pollingTimeout?: number
  retryTimes?: number
  retryInterval?: number
}

async function dispatch(
  update: Update,
  bot: TelegramBot,
  runtime: AdapterRuntime,
  api: Api,
  deliver: (msg: InboundMessage, album?: string) => void,
) {
  const message =
    update.message ?? update.edited_message ?? update.channel_post ?? update.edited_channel_post
  if (!message) {
    const names = {
      callback_query: 'interaction/button',
      chat_join_request: 'guild-member-request',
      chat_member: 'guild-member-updated',
      my_chat_member: 'guild-updated',
      message_reaction: 'reaction-updated',
    }
    for (const key of Object.keys(update))
      if (key !== 'update_id') {
        const raw = update[key]
        const chat = raw.chat ?? raw.message?.chat
        const member = raw.new_chat_member
        const user = member?.user ?? raw.from ?? raw.user
        let name = names[key] || 'telegram/' + key
        if (member) {
          const present = (row) =>
            row.status === 'restricted' ? row.is_member : !['kicked', 'left'].includes(row.status)
          const changed = present(member) !== present(raw.old_chat_member)
          if (changed)
            name =
              (key === 'my_chat_member' ? 'guild-' : 'guild-member-') +
              (present(member) ? 'added' : 'removed')
        }
        runtime.emitEvent?.(name, {
          raw,
          sn: update.update_id,
          user: user && { id: String(user.id), name: displayName(user) },
          channel: chat && { id: String(chat.id) },
          guild: chat && chat.type !== 'private' ? { id: String(chat.id) } : undefined,
          ...(key === 'chat_join_request' && { message: { id: chat.id + '@' + user.id } }),
          ...(key === 'callback_query' && {
            button: { id: raw.data },
            message: { id: String(raw.message?.message_id || raw.id) },
          }),
        })
        if (key === 'callback_query')
          await api('answerCallbackQuery', { callback_query_id: raw.id }).catch(() => {})
      }
    return
  }
  const channel = { id: String(message.chat.id), type: message.chat.type === 'private' ? 1 : 0 }
  const guild = channel.type === 0 ? { id: channel.id, name: message.chat.title } : undefined
  const notice = { sn: update.update_id, timestamp: message.date * 1000, guild, channel }
  const media = attachmentOf(message)
  const url =
    media &&
    (await api.download(media[1].file_id, media[1].mime_type || media[2]).catch(() => undefined))
  const incoming = inbound(message, update.update_id, bot.self, url, (name) =>
    bot.commandName(name),
  )
  if (update.edited_message || update.edited_channel_post) {
    runtime.emitEvent?.('message-updated', {
      ...notice,
      user: message.from && { id: String(message.from.id) },
      message: {
        id: String(message.message_id),
        content: message.text ?? message.caption ?? '',
        elements: incoming?.elements,
      },
      raw: message,
    })
    return
  }
  function member(event: 'added' | 'removed', person: Person) {
    if (!guild) return
    const user = { id: String(person.id), name: displayName(person) }
    runtime.emitEvent?.((user.id === bot.selfId ? 'guild-' : 'guild-member-') + event, {
      ...notice,
      user,
      member: { user },
    })
  }
  for (const person of message.new_chat_members ?? []) member('added', person)
  if (message.left_chat_member) member('removed', message.left_chat_member)
  if (incoming) deliver(incoming, message.media_group_id)
  else if (!message.from?.is_bot && !message.new_chat_members && !message.left_chat_member)
    runtime.emitEvent?.('telegram/message', { ...notice, raw: message })
}

async function poll(
  api: Api,
  bot: TelegramBot,
  runtime: AdapterRuntime,
  signal: AbortSignal,
  settings: Settings,
) {
  const timeout = Math.max(1, Math.ceil((settings.pollingTimeout ?? 25000) / 1000))
  let attempts = 0,
    started = false
  const albums = new Map<string, { messages: InboundMessage[]; timer: AbortController }>()
  function deliver(msg: InboundMessage, album?: string) {
    if (!album) {
      emitAdapterMessage(runtime, msg)
      return
    }
    const key = JSON.stringify([msg.channelId, album])
    const previous = albums.get(key)
    previous?.timer.abort()
    const entry = { messages: previous?.messages || [], timer: new AbortController() }
    entry.messages.push(msg)
    albums.set(key, entry)
    void delay(1200, undefined, { signal: AbortSignal.any([signal, entry.timer.signal]) })
      .then(() => {
        albums.delete(key)
        const [first] = entry.messages
        emitAdapterMessage(runtime, {
          ...first,
          elements: entry.messages.flatMap((m) => m.elements),
          raw: { media_group_id: album, messages: entry.messages.map((m) => m.raw) },
        })
      })
      .catch(() => {})
  }
  let offset: number | undefined
  let lastReason: string | undefined
  const status = (next: TelegramBot['status'], reason?: string) => {
    if (bot.status === next && reason === lastReason) return
    lastReason = reason
    bot.status = next
    runtime.statusChanged?.(reason)
  }
  while (!signal.aborted) {
    try {
      const updates = await api<Update[]>(
        'getUpdates',
        {
          offset,
          timeout,
          allowed_updates: [
            'message',
            'edited_message',
            'channel_post',
            'edited_channel_post',
            'callback_query',
            'inline_query',
            'chosen_inline_result',
            'my_chat_member',
            'chat_member',
            'chat_join_request',
            'message_reaction',
            'message_reaction_count',
            'poll',
            'poll_answer',
            'shipping_query',
            'pre_checkout_query',
          ],
        },
        timeout * 1000 + 10000,
      )
      if (signal.aborted) return
      if (!Array.isArray(updates)) throw Error('Telegram 返回的更新列表无效')
      status('online')
      for (const update of updates) {
        if (signal.aborted) return
        if (offset !== undefined && update.update_id < offset) continue
        await dispatch(update, bot, runtime, api, deliver)
        offset = update.update_id + 1
      }
      attempts = 0
      started = true
    } catch (error) {
      if (signal.aborted) return
      const reason = error instanceof TelegramError ? error.message : '无法连接 Telegram Bot API'
      if (error instanceof TelegramError && [401, 403, 409].includes(error.code)) {
        status('error', reason)
        return
      }
      attempts++
      const interval = settings.retryInterval ?? 5000
      const retry = pollDelay(attempts, {
        interval,
        fastInterval: interval,
        slow: !started && attempts > (settings.retryTimes ?? 6),
        retryAfter: error instanceof TelegramError ? error.retryAfter : 0,
      })
      status('offline', retryNotice(reason, retry))
      await waitForPoll(retry, signal)
    }
  }
}

function syncMenus(
  ctx: PluginContext,
  bot: TelegramBot,
  connected: AdapterHandle['bot'],
  signal: AbortSignal,
) {
  const names = (type: 'private' | 'group') =>
    new Set(
      ctx
        .commands(
          new Session({
            type,
            bot: connected,
            channelId: type === 'group' ? '-1' : '0',
            guildId: type === 'group' ? '-1' : undefined,
            userId: '0',
            content: '',
            authority: 5,
          }),
        )
        .map((cmd) => cmd.name),
    )
  let syncing = false,
    retryAt = 0
  const sync = async () => {
    if (syncing || signal.aborted || Date.now() < retryAt) return
    syncing = true
    try {
      await bot.updateCommands(ctx.commands(), names('private'), names('group'))
    } catch (error) {
      if (!signal.aborted) {
        const seconds = error instanceof TelegramError ? error.retryAfter : 0
        retryAt = Date.now() + Math.max(seconds, 15) * 1000
        ctx.logger.warn(
          'Telegram 斜线菜单同步失败，将重试',
          error instanceof TelegramError ? error.message : '无法更新指令菜单',
        )
      }
    } finally {
      syncing = false
    }
  }
  void sync()
  const stop = ctx.setInterval(sync, 15000, 'Telegram 斜线菜单同步')
  signal.addEventListener('abort', stop, { once: true })
}

export async function apply(ctx: PluginContext, settings: Settings) {
  if (!settings.token) return
  const controller = new AbortController()
  ctx.on('dispose', () => controller.abort())
  let receive: ((connected: AdapterHandle['bot']) => Promise<void>) | undefined
  const handle = await ctx.adapter(
    {
      name,
      platform: 'telegram',
      events: [
        'message-created',
        'message-updated',
        'guild-added',
        'guild-removed',
        'guild-member-added',
        'guild-member-removed',
        'guild-member-request',
        'guild-member-updated',
        'interaction/button',
        'reaction-updated',
      ],
      async connect(_, runtime) {
        const signal = runtime.signal
          ? AbortSignal.any([runtime.signal, controller.signal])
          : controller.signal
        const api = telegramApi(settings.token, settings.endpoint, signal)
        const self = await api<Person>('getMe')
        const bot = new TelegramBot(ctx.instanceId, self, api, settings.slash !== false)
        receive = (connected) => {
          if (settings.slash !== false) syncMenus(ctx, bot, connected, signal)
          return poll(api, bot, runtime, signal, settings)
        }
        return bot
      },
      async disconnect(bot) {
        controller.abort()
        ;(bot as TelegramBot).status = 'offline'
      },
    },
    settings,
  )
  void receive?.(handle.bot).catch((error) => {
    if (!controller.signal.aborted) ctx.logger.warn('Telegram 接收中止', String(error))
  })
}
