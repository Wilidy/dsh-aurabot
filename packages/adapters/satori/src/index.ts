import type {
  AdapterRuntime,
  AdapterSpec,
  InboundMessage,
} from '../../../../src/types/adapter/adapter.ts'
import type {
  BotLike,
  BotStatus,
  Capability,
  Channel,
  ChannelType,
  Guild,
  GuildMember,
  Message,
  MessageQuery,
  ReplyElements,
  SendOptions,
  User,
} from '../../../../src/types/adapter/bot.ts'
import { LEGACY_SATORI_PLATFORMS } from '../../../../src/core/config/state/satori-platform.ts'
import { MessageEncoder } from '../../../../src/core/message/element/encoder.ts'
import type { Element } from '../../../../src/types/core/element.ts'
import { Bot } from '../../../../src/core/bot/index.ts'
import { normalize, toText } from '../../../../src/core/message/element/element.ts'
import {
  fromSatori,
  standardMessageElements,
  toSatoriBody,
} from '../../../../src/core/message/satori/satori.ts'
import { isAbsolute } from 'node:path'
import { mediaBlob } from '../../messaging.ts'
import { UnsupportedApiError } from '../../../../src/core/bot/index.ts'
import { SatoriClient, SatoriHttpError, type SatoriEvent, type SatoriLogin } from './client.ts'

export interface SatoriAdapterConfig {
  endpoint: string
  token?: string
  selfId?: string
  loginPlatform?: string

  platform?: string
}

const CHANNEL_DIRECT = 1

const routes: Record<string, string> = {
  getFriendPage: 'friend.list',
  getGuildPage: 'guild.list',
  getChannelPage: 'channel.list',
  getFriendList: 'friend.list',
  getChannelList: 'channel.list',
  getGuildList: 'guild.list',
  getUserList: 'guild.member.list',
  getGuildMemberList: 'guild.member.list',
  getGuildMember: 'guild.member.get',
  getUser: 'user.get',
  getGuild: 'guild.get',
  getChannel: 'channel.get',
  getMessage: 'message.get',
  getMessageList: 'message.list',
  getMessagePage: 'message.list',
  editMessage: 'message.update',
  updateMessage: 'message.update',
  deleteMessage: 'message.delete',
  createDirectChannel: 'user.channel.create',
  createReaction: 'reaction.create',
  deleteReaction: 'reaction.delete',
  getReactionList: 'reaction.list',
  getGuildRoleList: 'guild.role.list',
  createGuildRole: 'guild.role.create',
  createChannel: 'channel.create',
  updateChannel: 'channel.update',
  handleFriendRequest: 'friend.approve',
  handleGuildRequest: 'guild.approve',
  handleGuildMemberRequest: 'guild.member.approve',
  kickGuildMember: 'guild.member.kick',
  muteGuildMember: 'guild.member.mute',
  deleteChannel: 'channel.delete',
  updateGuildRole: 'guild.role.update',
  deleteGuildRole: 'guild.role.delete',
  setGuildMemberRole: 'guild.member.role.set',
  unsetGuildMemberRole: 'guild.member.role.unset',
  clearReaction: 'reaction.clear',
}

class SatoriMessageEncoder extends MessageEncoder {
  private elements: Element[] = []
  private readonly submit: (elements: Element[]) => Promise<unknown>

  constructor(submit: (elements: Element[]) => Promise<unknown>) {
    super()
    this.submit = submit
  }

  protected visit(element: Element) {
    this.elements.push(element)
  }
  protected flush() {
    return this.submit(this.elements)
  }
}

class SatoriBot extends Bot {
  declare replyElements?: ReplyElements
  readonly platform: string
  private readonly client: SatoriClient
  private readonly log: (message: string) => void
  private readonly directChannels = new Map<string, string>()
  private loginRevision = 0
  private features?: Set<string>
  private loginInfo?: SatoriLogin
  private self = ''
  private state: BotStatus = 'registered'
  private reason = ''

  private readonly prepareContent?: (body: string) => string | Promise<string>
  private readonly messageCapabilities: ReadonlySet<Capability>
  private readonly onlineElements?: ReplyElements

  constructor(
    platform: string,
    client: SatoriClient,
    log: (message: string) => void,
    capabilities: ReadonlySet<Capability>,
    prepareContent?: (body: string) => string | Promise<string>,
    replyElements?: ReplyElements,
  ) {
    super()
    this.prepareContent = prepareContent
    this.onlineElements = replyElements
    this.messageCapabilities = capabilities
    this.platform = platform
    this.client = client
    this.log = log
  }

  get id(): string {
    return this.self || `${this.platform}:satori`
  }

  get selfId(): string {
    return this.self
  }

  get status(): BotStatus {
    return this.state
  }

  get lastError(): string {
    return this.reason
  }

  setLogin(login: SatoriLogin | undefined): void {
    this.features = login?.features && new Set(login.features)
    const next = String(login?.user?.id ?? '')
    if (this.self !== next) {
      this.loginRevision++
      this.directChannels.clear()
    }
    this.self = next
    this.loginInfo = login
    this.updateReplyElements()
  }

  markOnline(): void {
    this.state = 'online'
    this.reason = ''
    this.updateReplyElements()
  }

  markOffline(reason: string): void {
    this.state = 'offline'
    this.reason = reason
    this.updateReplyElements()
  }

  private get canCreateMessage() {
    return this.state === 'online' && (!this.features || this.features.has('message.create'))
  }

  private updateReplyElements() {
    this.replyElements = this.canCreateMessage ? this.onlineElements : undefined
  }

  rememberDirect(userId: string, channelId: string): void {
    this.directChannels.set(String(userId), String(channelId))
  }

  supports(capability: Capability): boolean {
    if (capability === 'reaction')
      return this.state === 'online' && this.features?.has('reaction.create') === true
    if (!this.canCreateMessage) return false
    return (
      this.messageCapabilities.has(capability) ||
      Object.hasOwn(this.replyElements ?? {}, capability)
    )
  }

  protected createMessageEncoder(channelId: string) {
    this.assertOnline('sendMessage')
    if (!this.canCreateMessage) throw new UnsupportedApiError(this, 'sendMessage')
    return new SatoriMessageEncoder(async (elements) => {
      const body = await render(elements, this.prepareContent, this.replyElements)
      if (!body.trim()) return { ok: false, skipped: true }
      return this.client.call('message.create', { channel_id: String(channelId), content: body })
    })
  }

  async sendPrivateMessage(
    userId: string,
    content: unknown,
    _options?: SendOptions,
  ): Promise<unknown> {
    const revision = this.loginRevision
    const channelId = await this.directChannel(userId)
    this.checkLogin(revision)
    return this.sendMessage(channelId, content, _options)
  }

  private checkLogin(revision: number): void {
    if (revision !== this.loginRevision) throw new Error('请求期间机器人账号已切换')
  }

  private async directChannel(userId: string): Promise<string> {
    this.assertOnline('解析私聊频道')
    const user = String(userId)
    const revision = this.loginRevision
    let channelId = this.directChannels.get(user)
    if (!channelId) {
      const channel = await this.api('user.channel.create', { user_id: user })
      this.checkLogin(revision)
      if (channel?.type !== CHANNEL_DIRECT || typeof channel.id !== 'string' || !channel.id) {
        throw new Error('平台未返回有效的直聊频道')
      }
      channelId = channel.id
      this.rememberDirect(user, channelId)
    }
    return channelId
  }

  private assertOnline(action: string): void {
    if (this.state !== 'online')
      throw new Error(
        `机器人 ${this.platform}/${this.id} 不在线，不能 ${action}（${this.reason || '未连接'}）`,
      )
  }

  get user(): User | undefined {
    return this.loginInfo?.user && mapUser(this.loginInfo.user, this.selfId)
  }

  async getSelf(): Promise<User> {
    return this.user ?? this.getUser(this.selfId)
  }

  async getLogin() {
    return {
      platform: this.loginInfo?.platform ?? this.platform,
      user: await this.getSelf(),
      status: this.state === 'online' ? (1 as const) : (0 as const),
      sn: this.loginInfo?.sn,
      adapter: this.loginInfo?.adapter,
      features: this.loginInfo?.features?.slice(),
    }
  }

  async getUser(userId: string): Promise<User> {
    return mapUser(await this.api('user.get', { user_id: String(userId) }), userId)
  }

  async internal<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!action || action === '.' || action === '..' || /[/\\?#]/.test(action))
      throw Error('无效的平台方法名')
    this.assertOnline(action)
    return this.client.call<T>('internal/' + encodeURIComponent(action), params)
  }

  supportsApi(method: string): boolean {
    const route = routes[method]
    return !route || !this.features || this.features.has(route)
  }

  private async page<T>(route: string, params: Record<string, unknown>, map: (value: any) => T) {
    const raw = await this.api(route, params)
    return {
      data: rowsOf(raw).map(map),
      next: typeof raw?.next === 'string' ? raw.next : undefined,
    }
  }

  getFriendPage(next?: string) {
    return this.page('friend.list', { next }, (row) => mapUser(row))
  }
  async getFriendList() {
    return (await this.getFriendPage()).data
  }
  async getGuild(id: string) {
    return mapGuild(await this.api('guild.get', { guild_id: id }))
  }
  getGuildPage(next?: string) {
    return this.page('guild.list', { next }, mapGuild)
  }
  async getGuildList() {
    return (await this.getGuildPage()).data
  }
  async getGuildMember(guildId: string, userId: string) {
    return mapMember(await this.api('guild.member.get', { guild_id: guildId, user_id: userId }))
  }
  getGuildMemberList(guildId: string, next?: string) {
    return this.page('guild.member.list', { guild_id: guildId, next }, mapMember)
  }
  async getUserList(guildId: string) {
    return (await this.getGuildMemberList(guildId)).data
  }
  async getChannel(id: string) {
    return mapChannel(await this.api('channel.get', { channel_id: id }), id)
  }
  getChannelPage(guildId: string, next?: string) {
    return this.page('channel.list', { guild_id: guildId, next }, (row) => mapChannel(row))
  }
  async getChannelList(guildId: string) {
    return (await this.getChannelPage(guildId)).data
  }
  async createDirectChannel(userId: string): Promise<Channel> {
    return { id: await this.directChannel(userId), type: 'direct' }
  }
  async getMessage(channelId: string, messageId: string): Promise<Message> {
    const raw = await this.api('message.get', {
      channel_id: String(channelId),
      message_id: String(messageId),
    })
    return mapMessage(raw, channelId)
  }

  async getMessageList(channelId: string, query: MessageQuery = {}): Promise<Message[]> {
    return (await this.getMessagePage(channelId, query)).data
  }

  async getMessagePage(channelId: string, query: MessageQuery = {}) {
    const revision = this.loginRevision
    const channel =
      query.address === 'user' ? await this.directChannel(channelId) : String(channelId)
    this.checkLogin(revision)
    const raw = await this.api('message.list', {
      channel_id: channel,
      next: query.next,
      direction: query.direction,
      order: query.order,
      limit: query.limit,
    })
    this.checkLogin(revision)
    return {
      data: rowsOf(raw).map((item) => mapMessage(item, channel)),
      ...(typeof raw?.next === 'string' && { next: raw.next }),
      ...(typeof raw?.prev === 'string' && { prev: raw.prev }),
    }
  }

  async deleteMessage(channelId: string, messageId: string): Promise<void> {
    await this.api('message.delete', {
      channel_id: String(channelId),
      message_id: String(messageId),
    })
  }

  async updateMessage(channelId: string, messageId: string, content: unknown): Promise<Message> {
    const raw = await this.api('message.update', {
      channel_id: String(channelId),
      message_id: String(messageId),
      content: await render(content, this.prepareContent, this.replyElements),
    })
    return mapMessage(raw, channelId)
  }

  async createReaction(channelId: string, messageId: string, emoji: string): Promise<void> {
    await this.api('reaction.create', {
      channel_id: String(channelId),
      message_id: String(messageId),
      emoji,
    })
  }

  async deleteReaction(channelId: string, messageId: string, emoji: string): Promise<void> {
    await this.api('reaction.delete', {
      channel_id: String(channelId),
      message_id: String(messageId),
      emoji,
    })
  }

  async handleFriendRequest(messageId: string, approve: boolean, comment?: string) {
    await this.api('friend.approve', { message_id: messageId, approve, comment })
  }
  async handleGuildRequest(messageId: string, approve: boolean, comment?: string) {
    await this.api('guild.approve', { message_id: messageId, approve, comment })
  }
  async handleGuildMemberRequest(messageId: string, approve: boolean, comment?: string) {
    await this.api('guild.member.approve', { message_id: messageId, approve, comment })
  }
  async kickGuildMember(guildId: string, userId: string, permanent?: boolean) {
    await this.api('guild.member.kick', { guild_id: guildId, user_id: userId, permanent })
  }
  async muteGuildMember(guildId: string, userId: string, duration: number, reason?: string) {
    await this.api('guild.member.mute', { guild_id: guildId, user_id: userId, duration, reason })
  }
  async deleteChannel(channelId: string) {
    await this.api('channel.delete', { channel_id: channelId })
  }
  async updateGuildRole(guildId: string, roleId: string, data: { name?: string }) {
    await this.api('guild.role.update', { guild_id: guildId, role_id: roleId, data })
  }
  async deleteGuildRole(guildId: string, roleId: string) {
    await this.api('guild.role.delete', { guild_id: guildId, role_id: roleId })
  }
  async setGuildMemberRole(guildId: string, userId: string, roleId: string) {
    await this.api('guild.member.role.set', { guild_id: guildId, user_id: userId, role_id: roleId })
  }
  async unsetGuildMemberRole(guildId: string, userId: string, roleId: string) {
    await this.api('guild.member.role.unset', {
      guild_id: guildId,
      user_id: userId,
      role_id: roleId,
    })
  }
  async clearReaction(channelId: string, messageId: string, emoji?: string) {
    await this.api('reaction.clear', { channel_id: channelId, message_id: messageId, emoji })
  }
  getReactionList(channelId: string, messageId: string, emoji: string, next?: string) {
    return this.page(
      'reaction.list',
      { channel_id: channelId, message_id: messageId, emoji, next },
      (row) => mapUser(row),
    )
  }
  getGuildRoleList(guildId: string, next?: string) {
    return this.page('guild.role.list', { guild_id: guildId, next }, (row) => ({
      id: String(row.id),
      name: row.name,
    }))
  }
  async createGuildRole(guildId: string, data: { name?: string }) {
    const row = await this.api('guild.role.create', { guild_id: guildId, data })
    return { id: String(row.id), name: row.name }
  }
  async createChannel(guildId: string, data: Partial<Channel>) {
    return mapChannel(
      await this.api('channel.create', { guild_id: guildId, data: channelData(data) }),
    )
  }
  async updateChannel(id: string, data: Partial<Channel>) {
    await this.api('channel.update', { channel_id: id, data: channelData(data) })
  }

  private async api(method: string, params: Record<string, unknown>): Promise<any> {
    this.assertOnline(method)
    try {
      return await this.client.call(method, params)
    } catch (error) {
      if (
        error instanceof SatoriHttpError &&
        (error.status === 501 ||
          (error.status === 404 &&
            !this.features &&
            /unknown api|unknown route|unsupported api/i.test(error.message)))
      ) {
        throw new UnsupportedApiError(this, method)
      }
      throw error
    }
  }
}

async function render(
  content: unknown,
  prepare?: (body: string) => string | Promise<string>,
  declared?: ReplyElements,
): Promise<string> {
  async function visit(elements: Element[]): Promise<Element[]> {
    const nodes: Element[] = []
    for (let element of elements) {
      if (
        (element.type === 'poke' || element.type.includes(':')) &&
        !Object.hasOwn(declared ?? {}, element.type)
      )
        continue
      if (element.children?.length) {
        const children = await visit(element.children)
        if (!children.length) continue
        element = { ...element, children }
      }
      if (!prepare && ['image', 'img', 'file', 'voice', 'audio', 'video'].includes(element.type)) {
        const src = String(element.attrs.url ?? element.attrs.src ?? '')
        if (isAbsolute(src) || /^(?:file:|base64:\/\/)/i.test(src)) {
          const kind = ['image', 'img'].includes(element.type)
            ? 'image'
            : ['voice', 'audio'].includes(element.type)
              ? 'audio'
              : 'other'
          const blob = await mediaBlob(src, undefined, kind)
          const source =
            'data:' +
            blob.type +
            ';base64,' +
            Buffer.from(await blob.arrayBuffer()).toString('base64')
          const { src: _, ...attrs } = element.attrs
          element = { ...element, attrs: { ...attrs, url: source } }
        }
      }
      nodes.push(element)
    }
    return nodes
  }
  const body = toSatoriBody(await visit(normalize(content as Parameters<typeof normalize>[0])))
  return prepare ? prepare(body) : body
}

export function inboundOf(
  event: SatoriEvent,
  bot: { rememberDirect(userId: string, channelId: string): void },
): InboundMessage | null {
  if (event.type !== 'message-created' || !event.message) return null
  const userId = String(event.user?.id ?? '')
  const channelId = String(event.channel?.id ?? '')
  if (!userId || !channelId) return null

  const direct = event.channel?.type === CHANNEL_DIRECT
  if (direct) bot.rememberDirect(userId, channelId)
  const elements = fromSatori(event.message.content ?? '')
  return {
    type: direct ? 'private' : 'group',
    channelId,
    userId,
    userName: String(event.user?.nick || event.user?.name || userId),
    ...(!direct && event.member?.nick && { memberName: event.member.nick }),
    channelName: event.channel?.name,
    guildName: event.guild?.name,
    eventId: event.id == null ? undefined : String(event.id),
    author: mapUser(event.user, userId),
    content: toText(elements),
    elements,
    sn: event.sn,
    messageId: event.message.id != null ? String(event.message.id) : undefined,
    guildId: event.guild?.id != null ? String(event.guild.id) : undefined,
    timestamp: Number(event.timestamp) || Date.now(),
    raw: event,
  }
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
        webSocketImpl,
        endpoint: cfg.endpoint,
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
          const message = inboundOf(event, bot)
          if (message) {
            runtime.emitMessage(message)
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

const CHANNEL_TYPES: Record<number, ChannelType> = {
  0: 'text',
  1: 'direct',
  2: 'category',
  3: 'voice',
}

function channelData(channel: Partial<Channel>) {
  const types = { text: 0, direct: 1, category: 2, voice: 3 }
  return {
    name: channel.name,
    type: channel.type && types[channel.type],
    parent_id: channel.parentId,
  }
}
function mapGuild(row: any): Guild {
  return { id: String(row?.id ?? ''), name: row?.name, avatar: row?.avatar, raw: row }
}
function mapMember(row: any): GuildMember {
  return {
    user: mapUser(row?.user ?? row),
    nick: row?.nick,
    roles: row?.roles?.map(String),
    joinedAt: row?.joined_at,
    raw: row,
  }
}

function rowsOf(value: any): any[] {
  if (Array.isArray(value)) return value
  return Array.isArray(value?.data) ? value.data : []
}

function mapUser(raw: any, fallbackId = ''): User {
  return {
    id: String(raw?.id ?? fallbackId),
    name: raw?.name,
    nick: raw?.nick,
    avatar: raw?.avatar,
    isBot: Boolean(raw?.is_bot),
    raw,
  }
}

function mapChannel(raw: any, fallbackId = ''): Channel {
  return {
    id: String(raw?.id ?? fallbackId),
    type: CHANNEL_TYPES[Number(raw?.type)] ?? 'text',
    name: raw?.name,
    guildId: raw?.guild_id == null ? undefined : String(raw.guild_id),
    parentId: raw?.parent_id == null ? undefined : String(raw.parent_id),
    raw,
  }
}

function mapMessage(raw: any, channelId: string): Message {
  const elements = fromSatori(String(raw?.content ?? ''))
  return {
    id: String(raw?.id ?? ''),
    channelId: String(raw?.channel?.id ?? channelId),
    userId: String(raw?.user?.id ?? ''),
    userName: raw?.member?.nick || raw?.user?.nick || raw?.user?.name,
    content: toText(elements),
    elements,
    createdAt: Number(raw?.created_at) || undefined,
    raw,
  }
}
