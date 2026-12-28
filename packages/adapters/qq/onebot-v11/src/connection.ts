import type { RecordResolver } from './voice.ts'
import { OneBotBot } from './bot.ts'
import { createOneBotClient } from './client.ts'
import { startOneBotHeartbeat, type GatewayEvent } from './heartbeat.ts'
import type { VoiceResolver } from '../../../../../src/core/message/element/voice-element.ts'

interface ConnectionOptions {
  id?: string
  heartbeatSeconds?: number
  expandForwards?: boolean
  imageByPath?: boolean
  endpoint(): { httpUrl: string; wsUrl: string; httpToken: string; wsToken: string }
  expectedAccount(): string | undefined
  enabled(): boolean
  speak?: VoiceResolver
  recordFile?: RecordResolver
  log: {
    info(message: string): void
    warn(message: string, detail?: unknown): void
    debug(message: string): void
  }
  onState(state: string, detail?: string): void
  onOnline(bot: OneBotBot): void
  onOffline(bot: OneBotBot, reason: string): void
  onEvent(event: unknown): void
  onReady?(): Promise<void>
}

export function createOneBotConnection(options: ConnectionOptions) {
  let generation = 0
  let boundAccount: string | undefined
  let verified = false
  let sendTimeouts = 0
  let wrongAccount = ''
  let login = { uin: '', nickname: '', at: 0 }
  let heartbeat: ReturnType<typeof startOneBotHeartbeat> | undefined
  let pending: GatewayEvent[] = []
  function invalidEvent(event: GatewayEvent, account: string) {
    const self = String(event.self_id ?? '')
    if (self && self !== account) return '事件账号与已核对的 QQ 账号不一致'
    if ((event.post_type === 'notice' && event.notice_type === 'bot_offline') ||
        (event.meta_event_type === 'heartbeat' && event.status?.online === false))
      return '网关通知 QQ 账号离线'
  }
  const forward = (event: GatewayEvent) => {
    const reason = invalidEvent(event, login.uin)
    if (reason) {
      client.reconnect(reason)
      // 保留本账号离线通知中的平台原因，其他账号的事件一律不外发。
      if (event.post_type === 'notice' && event.notice_type === 'bot_offline' &&
          (!event.self_id || String(event.self_id) === boundAccount)) options.onEvent(event)
      return
    }
    heartbeat?.observe(event)
    options.onEvent(event)
  }

  const client = createOneBotClient({
    endpoint: options.endpoint,
    log: options.log,
    onEvent(event) {
      if (verified) return forward(event)
      if (client.state !== 'connected') return
      if (pending.length === 200) pending.shift()
      pending.push(event)
    },
    onState(state, detail) {
      sendTimeouts = 0
      heartbeat?.stop()
      heartbeat = undefined
      const current = ++generation
      pending = []
      if (state === 'connected') {
        void verify(current).catch((error) => options.log.warn('处理登录事件失败', error))
      } else {
        const wasVerified = verified
        verified = false
        login = { uin: '', nickname: '', at: login.at }
        bot.markOffline(state)
        if (wasVerified) options.onOffline(bot, state)
      }
      options.onState(state, detail)
    },
  })
  const bot = new OneBotBot({
    id: options.id,
    expandForwards: options.expandForwards,
    imageByPath: options.imageByPath,
    isConnected: () => client.isConnected(),
    speak: options.speak,
    recordFile: options.recordFile,
    log: options.log,
    async call(action, params, opts) {
      if (!options.enabled()) return { ok: false, simulated: true }
      const current = generation
      if (!/^send_(?:group_|private_)?msg$/.test(action)) return client.call(action, params, opts)
      try {
        const result = await client.call(action, params, opts)
        if (current === generation) sendTimeouts = 0
        return result
      } catch (error) {
        if (current === generation) {
          sendTimeouts = /超时|timeout|timed?\s*out/i.test(String(error)) ? sendTimeouts + 1 : 0
          if (sendTimeouts === 2)
            options.log.warn(`${options.id || 'OneBot'} · 连续两次发送消息超时，请检查协议端与 QQ 的通信状态。为避免重复发送，未自动补发。`)
        }
        throw error
      }
    },
  })

  async function verify(current: number) {
    let info: { user_id?: string | number; nickname?: string }
    try {
      info = await client.call('get_login_info', {}, { timeoutMs: 10_000 })
    } catch (error) {
      if (current === generation) {
        options.log.warn('核对登录账号失败', error)
        client.reconnect('核对 QQ 登录信息失败')
      }
      return
    }
    if (current !== generation) return
    const uin = String(info?.user_id ?? '')
    const expected = options.expectedAccount() ?? boundAccount
    if (!uin || uin === '0') {
      client.reconnect('协议端尚未返回已登录的 QQ 账号')
      return
    }
    if (expected !== undefined && uin !== expected) {
      wrongAccount = uin
      client.stop()
      return
    }
    boundAccount = uin
    // 连接核对期间也可能切换账号，禁止短暂上线触发补发。
    for (const event of pending) {
      const reason = invalidEvent(event, uin)
      if (reason) return client.reconnect(reason)
    }
    login = { uin, nickname: info.nickname || '', at: Date.now() }
    wrongAccount = ''
    verified = true
    heartbeat = startOneBotHeartbeat(client, uin, options.heartbeatSeconds, (message) =>
      options.log.warn(`${options.id || 'OneBot'} · ${message}`),
    )
    bot.setSelfId(uin, info.nickname)
    bot.markOnline()
    void bot.discoverNativeActions().catch((error) => options.log.debug(String(error)))
    options.onOnline(bot)
    for (const event of pending.splice(0)) {
      if (current !== generation) return
      forward(event)
    }
    if (current === generation) await options.onReady?.()
  }

  return {
    client,
    bot,
    get verified() {
      return verified
    },
    get login() {
      return login
    },
    get wrongAccount() {
      return wrongAccount
    },
    clearMismatch() {
      wrongAccount = ''
    },
  }
}
