import { loginSnapshot } from '../../../src/core/bot/instance/protocol.ts'
import { acknowledged, messageIds } from '../../../src/core/bot/send-events.ts'
import { resourceEvents } from '../../../src/core/pipeline/notice.ts'
import { fromSatori } from '../../../src/core/message/satori/satori.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import type { ConnectedBot } from '../../../src/types/adapter/protocol.ts'
import type { Element } from '../../../src/types/core/element.ts'
import type { ServerOptions } from './server.ts'

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function required(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw new ApiError(400, '缺少有效参数')
  return value
}

function user(value) {
  if (value?.id == null) return
  const { name, nick, avatar } = value
  return { id: String(value.id), name, nick, avatar, is_bot: value.is_bot ?? value.isBot }
}
function resource(value) {
  if (!value) return
  return { id: value.id, name: value.name, avatar: value.avatar }
}
function resources(data, peer?: string) {
  const { channel, message, member, button, argv } = data
  return {
    user: user(data.user), operator: user(data.operator), friend: user(data.friend),
    guild: resource(data.guild), role: resource(data.role), emoji: resource(data.emoji),
    member: member && { nick: member.nick, roles: member.roles, joined_at: member.joined_at ?? member.joinedAt },
    channel: channel && {
      id: peer ? directId(peer) : channel.id,
      type: channel.type, name: channel.name, parent_id: channel.parent_id,
    },
    message: message && {
      id: message.id, content: message.content,
      created_at: message.created_at ?? message.createdAt, updated_at: message.updated_at,
    },
    button: button && { id: button.id },
    argv: argv && { name: argv.name, arguments: argv.arguments, options: argv.options },
  }
}

const directId = (id: string) => 'private:' + id
const allowed = new Set(['text', 'at', 'sharp', 'emoji', 'quote', 'br', 'p', 'b', 'i', 'u', 's', 'spl', 'code', 'sup', 'sub'])
function checkContent(elements: Element[]) {
  for (const el of elements) {
    if (!allowed.has(el.type)) throw new ApiError(400, '暂不支持此消息元素')
    if (el.children) checkContent(el.children)
  }
}

export function createGateway(ctx: PluginContext, options: ServerOptions, publish: (event: object, replay: boolean) => void) {
  const serials = new WeakMap<ConnectedBot, number>()
  let serial = 0
  function login(bot: ConnectedBot, snapshot = loginSnapshot(bot)) {
    if (!serials.has(bot)) serials.set(bot, ++serial)
    const features = ['login.get']
    if (options.writable) features.push('message.create', 'user.channel.create')
    if (bot.supportsApi?.('getGuildList')) features.push('guild.list')
    if (bot.supportsApi?.('getFriendList')) features.push('friend.list')
    return {
      sn: serials.get(bot), adapter: bot.protocol || 'aurabot', status: snapshot.status,
      platform: bot.platform, user: user(snapshot.user), features,
    }
  }
  const meta = () => ({ logins: ctx.bots.list().map(bot => login(bot)), proxy_urls: [] })
  for (const type of ['login-added', 'login-updated', 'login-removed']) {
    ctx.on(type, row => {
      const bot = ctx.bots.get(row.bot.id, row.bot.platform) ?? row.bot
      publish({ type, timestamp: row.timestamp, login: login(bot, row.login) }, false)
    })
  }
  function report(type: string, bot: ConnectedBot, data, peer?: string) {
    if (!data || !bot?.selfId) return
    const account = ctx.bots.get(bot.id, bot.platform)
    if (!account || account.selfId !== bot.selfId) return
    if (data.login?.user?.id && data.login.user.id !== bot.selfId) return
    const { sn, platform, user } = login(account)
    publish({
      type, timestamp: data.timestamp ?? Date.now(), login: { sn, platform, user },
      ...resources(data, peer),
    }, true)
  }
  ctx.on('message-created', session => {
    report('message-created', session.bot, session.event, session.isPrivate ? session.userId : undefined)
  })
  if (options.outgoing) ctx.on('send', row => {
    report('message-created', row.bot, row.event, row.type === 'private' ? row.target.id : undefined)
  })
  for (const type of resourceEvents) {
    ctx.on(type, row => {
      report(type, row.bot, row.data, row.type === 'private' ? row.userId || row.channelId : undefined)
    })
  }

  async function call(route: string, platform: string, self: string, params) {
    if (route === 'meta.get') return meta()
    const matches = ctx.bots.list().filter(bot => bot.platform === required(platform) && bot.selfId === required(self))
    if (!matches.length) throw new ApiError(404, '找不到该账号')
    if (matches.length > 1) throw new ApiError(409, '同平台同账号存在多个实例，无法确定目标')
    const bot = matches[0]
    if (route === 'login.get') return login(bot)
    if (bot.status !== 'online') throw new ApiError(503, '机器人离线')
    if (route === 'guild.list' && bot.supportsApi?.('getGuildList'))
      return { data: (await bot.getGuildList()).map(resource) }
    if (route === 'friend.list' && bot.supportsApi?.('getFriendList'))
      return { data: (await bot.getFriendList()).map(user) }
    if (route !== 'message.create' && route !== 'user.channel.create') throw new ApiError(404, '不支持此 API')
    if (!options.writable) throw new ApiError(403, '未开启发送权限')
    if (route === 'user.channel.create') return { id: directId(required(params.user_id)), type: 1 }
    const channel = required(params.channel_id)
    const elements = fromSatori(required(params.content))
    checkContent(elements)
    if (!elements.length) throw new ApiError(400, '空消息')
    const result = channel.startsWith('private:')
      ? await bot.sendPrivateMessage(required(channel.slice(8)), elements)
      : await bot.sendMessage(channel, elements)
    if (!acknowledged(result)) throw new ApiError(403, '消息未获准发送或未送达')
    return messageIds(result).map(({ id }) => ({ id }))
  }
  return { meta, call }
}
