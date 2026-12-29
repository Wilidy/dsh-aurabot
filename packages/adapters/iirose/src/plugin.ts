import { createHash } from 'node:crypto'
import { gzipSync, unzipSync } from 'node:zlib'
import { roseConnection } from './connection.ts'
import publicPacket from './protocol/encoder/messages/PublicMessage.ts'
import privatePacket from './protocol/encoder/messages/PrivateMessage.ts'
import { setTimeout as delay } from 'node:timers/promises'
import type { Element } from '../../../../src/types/core/element.ts'
import type { Message, MessageQuery } from '../../../../src/types/adapter/bot.ts'
import { Schema } from '../../../../src/core/config/shape/schema.ts'
import { MessagingBot, SubscriptionRejected, fallback, subscribe } from '../../messaging.ts'
import { heartbeatMs, heartbeatSetting } from '../../heartbeat.ts'
import type { PluginContext } from '../../../../src/types/plugin/ctx.ts'

export const name = 'adapter-iirose'
export const usage =
  '填写蔷薇花园账号的用户名、UID 和密码，再指定初始登录房间。加密房间还需填写房间密码。'
export const kind = 'adapter'
export const reusable = true
export const reloadOnConfig = true
export const config = Schema.object({
  usename: Schema.string().required().description('蔷薇花园用户名'),
  uid: Schema.string().required().description('账号 UID'),
  password: Schema.string().required().role('secret'),
  roomId: Schema.string().required().description('初始登录房间'),
  roomPassword: Schema.string().role('secret'),
  botStatus: Schema.union('n0123456789abcdef'.split('')).default('n'),
  signature: Schema.string().default('Powered by AuraBot'),
  color: Schema.string().default('#311fba').role('color'),
  keepAliveEnable: Schema.boolean().default(true).description('启用心跳保活'),
  heartbeatSeconds: heartbeatSetting('定期发送蔷薇花园保活包。').visibleWhen('keepAliveEnable'),
  loginRequestTimeout: Schema.number().default(60),
  timeout: Schema.number()
    .min(1000)
    .max(30000)
    .default(15000)
    .description('WebSocket 握手超时（毫秒）'),
  maxRetryInterval: Schema.number().min(1).default(1).description('最大重连间隔（分钟）'),
  silentRetry: Schema.boolean().default(true).description('重连时减少日志'),
  debugMode: Schema.boolean().default(false).description('记录连接状态'),
  deleteMessageDelay: Schema.natural().default(1500).description('撤回消息前等待的毫秒数'),
  refreshTimeout: Schema.natural()
    .default(15000)
    .description('区分成员刷新和离开的等待时间（毫秒）'),
  fullDebugMode: Schema.boolean().default(false).description('记录入站报文大小与已解析的类型'),
  sessionCacheSize: Schema.natural().min(50).max(1000).default(500),
  onlyHangUpMode: Schema.boolean().default(false).description('只接收消息'),
})
function bubbleColor(input: string) {
  const match = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/i.exec(input)
  return match
    ? match
        .slice(1, 4)
        .map((n) => Math.min(255, +n).toString(16).padStart(2, '0'))
        .join('')
    : input.replace(/^#/, '')
}
const md5 = (s: string) => createHash('md5').update(s).digest('hex')
function frame(text: string) {
  const bytes = Buffer.from(text)
  return bytes.length > 256 ? Buffer.concat([Buffer.from([1]), gzipSync(bytes)]) : bytes
}
const markup = (s: string) => s.trim().replace(/^\[(?:@|_)(\w+)(?:@|_)\]$/, '$1')
function render(element: Element) {
  const url = String(element.attrs.url || element.attrs.src || '')
  if (['img', 'image', 'video'].includes(element.type) && /^https?:\/\//i.test(url)) {
    return '[' + url.replace(/#e$/, '') + (element.type === 'video' ? '' : '#e') + ']'
  }
  if (['img', 'image', 'video'].includes(element.type))
    throw Error('蔷薇图像和视频需要平台客户端可访问的 HTTP(S) 链接')
  if (element.type === 'br') return '\n'
  if (element.type === 'a' && element.attrs.href)
    return String.fromCharCode(92) + element.attrs.href
  if (element.type === 'at' && !element.attrs.name && element.attrs.id)
    return '[@' + element.attrs.id + '@]'
  if (element.type === 'at' && element.attrs.name) return '[*' + element.attrs.name + '*]'
  if (element.type === 'sharp') return '[_' + element.attrs.id + '_]'
  if (element.children?.length) return element.children.map(render).join('')
  return fallback(element)
}

const roseElements = {
  'iirose:markdown': {
    description: '发送蔷薇花园 Markdown 消息',
    body: 'Markdown 正文',
    example: '<message><iirose:markdown>**你好**</iirose:markdown></message>',
  },
}

class RoseBot extends MessagingBot {
  declare readonly replyElements?: typeof roseElements
  declare readonly replyConstraints: string
  constructor(
    id: string,
    uid: string,
    nickname: string,
    receiveOnly: boolean,
    send: ConstructorParameters<typeof MessagingBot>[5],
  ) {
    super(
      'iirose',
      id,
      uid,
      nickname,
      receiveOnly
        ? []
        : ['text', 'br', 'at', 'a', 'sharp', 'image', 'video', 'voice', 'quote', 'markdown'],
      send,
    )
    this.replyElements = receiveOnly ? undefined : roseElements
    this.replyConstraints = receiveOnly
      ? '此账号处于仅挂机模式，无法发送消息。'
      : '图片、视频和语音均需使用对方客户端可以访问的 HTTP(S) 链接。'
  }
  get user() {
    return { ...super.user, ...this.connection?.user }
  }
  connection: ReturnType<typeof roseConnection>
  async internal<T>(action: string, params = {}): Promise<T> {
    return this.connection.invoke(action, params)
  }
  async getUser(id: string) {
    const row = this.connection.cache.get('wsdata/userlist.json')?.find((user) => user.uid === id)
    return { id, name: row?.username || id, avatar: row?.avatar }
  }
  withdraw: (channel: string, ids: readonly string[]) => Promise<void>
  async deleteMessage(channel: string, ids: string | readonly string[]) {
    return this.withdraw(channel, typeof ids === 'string' ? [ids] : ids)
  }
  async getFriendList() {
    return []
  }
  async createDirectChannel(user: string) {
    return { id: 'private:' + user, type: 'direct' as const }
  }
  private async rooms() {
    const tree = await this.internal<Record<string, unknown>>('getRoomList')
    const result = new Map<string, { id: string; name: string; avatar: string; rooms?: string[] }>()
    function visit(node) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return
      if (node.id) result.set(node.id, node)
      for (const value of Object.values(node)) if (typeof value === 'object') visit(value)
    }
    visit(tree)
    return result
  }
  async getGuild(id: string) {
    const room = (await this.rooms()).get(id)
    return { id, name: room?.name ?? id, avatar: room?.avatar }
  }
  async getGuildList() {
    return [await this.getGuild(await this.internal<string>('getRoomId'))]
  }
  async getChannelList(guild: string) {
    const rooms = await this.rooms()
    const result = []
    const seen = new Set<string>()
    function visit(id) {
      if (seen.has(id)) return
      seen.add(id)
      const room = rooms.get(id)
      if (!room) return
      result.push({ id, name: room.name, guildId: guild, type: 'text' as const })
      for (const child of room.rooms || []) visit(child)
    }
    visit(guild)
    return result
  }
  async getGuildMemberList(guild: string) {
    const users = this.connection.cache.get('wsdata/userlist.json') || []
    return {
      data: users
        .filter((u) => u.room === guild)
        .map((u) => ({ user: { id: u.uid, name: u.username, avatar: u.avatar } })),
    }
  }
  async getGuildMember(guild: string, user: string) {
    const member = (await this.getGuildMemberList(guild)).data.find((m) => m.user.id === user)
    if (!member) throw Error('该房间的在线名单中没有此用户')
    return member
  }
  async getChannel(id: string) {
    if (id.startsWith('private:'))
      return { id, type: 'direct' as const, name: (await this.getUser(id.slice(8))).name }
    return { id, name: (await this.getGuild(id)).name, type: 'text' as const, guildId: id }
  }
  async getMessageList(channel: string, query: MessageQuery = {}) {
    const id = channel.replace(/^(private|group):/, '')
    const list = [...this.messages.values()]
      .filter((m) => m.channelId === id)
      .sort((a, b) => a.createdAt - b.createdAt)
    const cursor = query.next ? list.findIndex((m) => m.id === query.next) : -1
    if (query.next && cursor < 0) return []
    const limit = Math.max(1, Math.min(500, query.limit ?? 50))
    const page =
      query.direction === 'after'
        ? list.slice(cursor + 1, cursor + 1 + limit)
        : list.slice(0, cursor < 0 ? list.length : cursor).slice(-limit)
    return query.order === 'asc' ? page : page.reverse()
  }
  readonly messages = new Map<string, Message>()
  async getMessage(channel: string, id: string) {
    const message = this.messages.get(
      JSON.stringify([channel.replace(/^(private|group):/, ''), id]),
    )
    if (!message || message.channelId !== channel.replace(/^(private|group):/, ''))
      throw Error('消息不在当前会话的缓存中')
    return message
  }
}

export async function apply(ctx: PluginContext, cfg) {
  if (!cfg.password || !cfg.usename || !cfg.uid || !cfg.roomId) return
  const controller = new AbortController()
  ctx.on('dispose', () => controller.abort())
  await ctx.adapter(
    {
      name,
      platform: 'iirose',
      async connect(_, runtime) {
        const uid = markup(cfg.uid).toLowerCase(),
          room = markup(cfg.roomId)
        let socket: WebSocket
        const profile = { ...cfg, uid, roomId: room }
        const signal = runtime.signal
          ? AbortSignal.any([controller.signal, runtime.signal])
          : controller.signal
        let send: (data: Uint8Array) => void
        const username = String(cfg.usename)
          .trim()
          .replace(/^\[\*([\s\S]+)\*\]$/, '$1')
        const bot = new RoseBot(
          ctx.instanceId,
          uid,
          username,
          Boolean(cfg.onlyHangUpMode),
          async (id, direct, elements) => {
            if (cfg.onlyHangUpMode) return { skipped: true }
            if (
              !direct &&
              !id.startsWith('private:') &&
              id.replace(/^group:/, '') !== profile.roomId
            )
              throw Error('机器人不在目标房间')
            direct ||= id.startsWith('private:')
            const channel = id.replace(/^(private|group):/, '')
            let text = '',
              receipt
            const flush = () => {
              if (!text) return
              const color = bubbleColor(cfg.color)
              const packet = direct
                ? privatePacket(channel, text, color)
                : publicPacket(text, color)
              send(frame(packet.data))
              receipt = { id: packet.messageId }
              text = ''
            }
            for (const element of elements) {
              if (element.type === 'iirose:markdown' || element.type === 'markdown') {
                flush()
                text = String.fromCharCode(92).repeat(3) + '*\n' + fallback(element)
                flush()
              } else if (element.type === 'quote') {
                const source = await bot.getMessage(channel, String(element.attrs.id))
                text =
                  source.content +
                  ' (_hr) ' +
                  source.userName +
                  '_' +
                  Math.floor(Date.now() / 1000) +
                  ' (hr_) ' +
                  text
              } else if (['audio', 'voice'].includes(element.type)) {
                const url = new URL(String(element.attrs.url || element.attrs.src))
                if (!['http:', 'https:'].includes(url.protocol))
                  throw Error('蔷薇语音需要可访问的 HTTP(S) 地址')
                flush()
                if (!url.href.endsWith('.weba')) url.searchParams.set('iiroseaudio', '.weba')
                text = url.href
                flush()
              } else text += render(element)
            }
            flush()
            return receipt || { skipped: true }
          },
        )
        const wire = (payload: string) => {
          if (!socket || socket.readyState !== 1 || signal.aborted || cfg.onlyHangUpMode)
            throw Error('当前连接无法发送报文')
          socket.send(frame(payload))
        }
        bot.withdraw = async (channel, ids) => {
          if (cfg.deleteMessageDelay) await delay(cfg.deleteMessageDelay, undefined, { signal })
          const target = channel.replace(/^(private|group):/, '')
          for (const id of ids) {
            if (!/^\d+$/.test(id)) throw Error('无效的蔷薇消息 ID')
            const direct =
              channel.startsWith('private:') ||
              (!channel.startsWith('group:') && target !== profile.roomId)
            if (direct && !/^[a-z0-9]+$/i.test(target)) throw Error('无效的蔷薇用户 ID')
            if (!direct && target !== profile.roomId) throw Error('机器人不在目标房间')
            wire(direct ? 'v0*' + target + '#' + id : 'v0#' + id)
          }
        }
        bot.connection = roseConnection(
          profile,
          { id: uid, name: username, avatar: '' },
          runtime,
          signal,
          wire,
          () => socket?.close(),
          (channel, content) => bot.sendMessage(channel, content),
          bot.messages,
          /^[a-z0-9]+$/i.test(uid) ? ctx.dataDir?.('adapter', name, uid) : undefined,
        )
        let node = 0
        send = await subscribe(
          runtime.signal ? AbortSignal.any([controller.signal, runtime.signal]) : controller.signal,
          bot,
          () => 'wss://' + ['m1', 'm8', 'm9'][node++ % 3] + '.iirose.com:443',
          (ws) => {
            socket = ws
            ws.send(
              frame(
                '*' +
                  JSON.stringify({
                    r: profile.roomId,
                    n: username,
                    p: /^[a-f0-9]{32}$/i.test(cfg.password) ? cfg.password : md5(cfg.password),
                    st: cfg.botStatus,
                    mo: cfg.signature,
                    mb: '',
                    mu: '01',
                    rp: profile.roomPassword || '',
                    fp: '@' + md5(username),
                  }),
              ),
            )
          },
          (raw, ready) => {
            const buf = Buffer.from(raw)
            const text = (
              buf[0] === 1 ? unzipSync(buf.subarray(1), { maxOutputLength: 16 * 1024 * 1024 }) : buf
            ).toString()
            if (/^%\*"(?:[012456x]|n0)/.test(text))
              throw new SubscriptionRejected(
                '蔷薇登录被拒绝：' +
                  ({
                    '0': '用户名被占用',
                    '1': '用户名不存在',
                    '2': '密码错误',
                    '4': '今日登录次数已达上限',
                    '5': '房间密码错误',
                    '6': '房间不存在或无法进入',
                    x: '账号被封禁',
                    n: '房间不允许进入',
                  }[text[3]] || '未知状态'),
                text[3] === '0', // 掉线后旧连接可能短暂占用用户名。
              )
            if (text.startsWith('%')) ready()
            bot.connection.receive(text)
          },
          (reason) => {
            if (bot.status !== 'online') bot.connection.cancel()
            if (cfg.debugMode || (!cfg.silentRetry && bot.status === 'offline'))
              runtime.log?.('蔷薇连接状态：' + bot.status)
            runtime.statusChanged?.(reason)
          },
          {
            timeout: cfg.loginRequestTimeout * 1000,
            retryLimit: (cfg.maxRetryInterval || 1) * 60000,
            heartbeat: ws => ws.send(new Uint8Array()),
            initialNodes: 3,
            handshakeTimeout: cfg.timeout || 15000,
            heartbeatInterval: cfg.keepAliveEnable === false ? 0 : heartbeatMs(cfg.heartbeatSeconds),
          },
        )
        return bot
      },
      async disconnect() {
        controller.abort()
      },
    },
    cfg,
  )
}
