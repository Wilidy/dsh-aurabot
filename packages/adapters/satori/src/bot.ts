import type {
  BotStatus,
  Capability,
  Channel,
  Message,
  MessageQuery,
  ReplyElements,
  SendOptions,
  User,
} from '../../../../src/types/adapter/bot.ts'
import { MessageEncoder } from '../../../../src/core/message/element/encoder.ts'
import type { Element } from '../../../../src/types/core/element.ts'
import { Bot } from '../../../../src/core/bot/index.ts'
import { UnsupportedApiError } from '../../../../src/core/bot/index.ts'
import { SatoriClient, SatoriHttpError, type SatoriLogin } from './client.ts'
import {
  CHANNEL_DIRECT,
  render,
  channelData,
  mapGuild,
  mapMember,
  rowsOf,
  mapUser,
  mapChannel,
  mapMessage,
} from './mapping.ts'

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

export class SatoriBot extends Bot {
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
