import type { BotRegistry } from '../../../../src/core/bot/instance/registry.ts'
import { conversation, targetText, validTarget, type BotSelection, type ChannelSelection } from '../../../../src/core/config/shape/targets.ts'

import { typeLabels } from '../../../../src/core/config/canvas/scope.ts'

type Option<T> = { value: T; label: string; desc: string; name?: string; aliases?: string[] }
type Conversation = { kind: string; id: string; name: string; aliases?: string[] }
interface Lists {
  bots: Pick<BotRegistry, 'list'>
  adapterUuid: (platform: string, id: string) => string | undefined
  conversations: (platform: string, id: string) => Iterable<Conversation>
}

function distinguish<T>(items: Option<T>[], suffix: (item: T) => string) {
  const counts = new Map<string, number>()
  for (const { label } of items) counts.set(label, (counts.get(label) || 0) + 1)
  for (const item of items) if (counts.get(item.label)! > 1) {
    item.name = item.label
    item.label += ' · ' + suffix(item.value)
  }
  return items
}

export async function targetOptions(lists: Lists, source: string, draft: Record<string, unknown>) {
  const online = () => lists.bots.list().flatMap(bot => {
    if (bot.status !== 'online') return []
    const { platform, selfId } = bot
    const adapterId = lists.adapterUuid(platform, bot.id)
    if (!adapterId || !validTarget('bot', { adapterId, platform, selfId })) return []
    const value = { adapterId, platform, selfId }
    return [{ bot, value, label: bot.user?.nick || bot.user?.name || selfId, desc: platform + ' · ' + selfId }]
  })
  if (source === 'aurabot.bot') {
    const options = online().map(({ value, label, desc }) => ({ value, label, desc }))
    return { ok: true, options: distinguish(options, v => v.platform + ' · ' + v.selfId + ' · ' + v.adapterId.slice(0, 6)) }
  }
  if (!validTarget('bot', draft.bot)) return { ok: false, message: '请选择有效的机器人' }
  const selected: BotSelection = draft.bot
  const current = () => online().find(({ value: v }) => v.adapterId === selected.adapterId &&
    v.platform === selected.platform && v.selfId === selected.selfId)
  const bot = current()?.bot
  const offline = { ok: false, message: '机器人已离线或已更换账号，请重新选择' }
  if (!bot) return offline
  const entries = new Map<string, Option<ChannelSelection>>()
  const key = (type: string, id: string) => JSON.stringify([type, id])
  const known = new Map<string, Conversation>()
  for (const row of lists.conversations(bot.platform, bot.id)) known.set(key(row.kind, row.id), row)
  const offered = new Set<string>()
  function add(type: string, id: string, name?: string, guild?: { id: string; name?: string }) {
    if (!targetText(id) || !conversation(type)) return
    const value: ChannelSelection = { ...selected, type, channelId: id }
    if (guild && targetText(guild.id) && id !== guild.id) value.guildId = guild.id
    const existing = known.get(key(type, id))
    const label = name?.trim() && name !== id ? name : existing?.name || id
    const desc = [typeLabels[type], guild?.name || value.guildId, id].filter(Boolean).join(' · ')
    const aliases = [...new Set([existing?.name, ...(existing?.aliases || [])].filter(v => v && v !== label && v !== id))]
    entries.set(JSON.stringify([type, id, value.guildId]), { value, label, desc, ...(aliases.length && { aliases }) })
    offered.add(key(type, id))
  }
  // Batch selectors start from the identity directory, without enumerating every guild.
  if (draft.cached === true && known.size) {
    for (const row of known.values()) add(row.kind, row.id, row.name)
    return { ok: true, options: distinguish([...entries.values()], v => [typeLabels[v.type], v.channelId].join(' · ')) }
  }
  let unavailable = false
  async function list<T>(request: () => Promise<T[]>): Promise<T[]> {
    try {
      return await request()
    } catch {
      unavailable = true
      return []
    }
  }
  const [friends, guilds] = await Promise.all([
    list(() => bot.getFriendList()), list(() => bot.getGuildList()),
  ])
  for (const friend of friends) add('private', friend.id, friend.nick || friend.name)
  for (let start = 0; start < guilds.length; start += 4) {
    if (current()?.bot !== bot) return offline
    await Promise.all(guilds.slice(start, start + 4).map(async guild => {
      if (bot.protocol === 'onebot' || bot.protocol === 'onebot-v11') return add('group', guild.id, guild.name)
      const rows = await bot.getChannelList(guild.id).catch(error => {
        if (error?.code === 'UNSUPPORTED_API') add('group', guild.id, guild.name)
        else unavailable = true
        return []
      })
      const text = rows.filter(c => c.type === 'text')
      for (const channel of text) {
        const type = known.has(key('channel', channel.id)) ? 'channel' : 'group'
        add(type, channel.id, channel.name || (channel.id === guild.id ? guild.name : ''), guild)
      }
    }))
  }
  if (current()?.bot !== bot) return offline
  for (const [id, row] of known) if (!offered.has(id)) add(row.kind, row.id, row.name)
  const options = distinguish([...entries.values()], v => [typeLabels[v.type], v.guildId, v.channelId].filter(Boolean).join(' · '))
  return { ok: true, options, message: unavailable ? '部分列表未能读取，请检查平台权限或适配器支持情况' : '' }
}
