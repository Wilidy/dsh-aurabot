import { accountOwners } from '../config/owners.ts'
import { randomBytes } from 'node:crypto'
import { allowNewOwnerChats, listMembership } from '../../chat/inbound/filter/global-access.ts'
import type { AurabotConfig } from '../config/shape/defaults.ts'

export function ownerCode(message: string) {
  return message.replace(/[\u200b-\u200d\ufeff]/g, '').match(/AB-[a-f0-9]{20}(?![a-f0-9])/i)?.[0]
}

export function createOwnerPairing(
  get: () => AurabotConfig,
  save: (next: AurabotConfig) => unknown,
  report?: (message: string) => void,
) {
  const pending = new Map<string, { code: string; expires: number; platform: string; botId: string; recipient?: string; sent?: boolean; received?: boolean }>()
  const scope = (platform: string, bot: string, self: string) =>
    JSON.stringify([platform, bot, self])
  const bound = (platform: string, bot: string) =>
    accountOwners(get(), platform, bot).some((row) => (row.role ?? 5) === 5)
  function issue(platform: string, bot: string, self: string, recipient?: string) {
    if (bound(platform, bot)) throw Error('此机器人已绑定主人。请由主人在聊天中授权管理员。')
    for (const [key, entry] of pending) if (entry.expires <= Date.now()) pending.delete(key)
    const entry = {
      code: 'AB-' + randomBytes(10).toString('hex'),
      expires: Date.now() + 5 * 60_000,
    }
    const ticket = { ...entry, platform, botId: bot, recipient, sent: false }
    pending.set(scope(platform, bot, self), ticket)
    return ticket
  }
  function eligible(platform: string, id: string, self: string, userId: string) {
    return Boolean(userId && userId !== self && !/[\s<>\x00-\x1f]/.test(userId) && userId.length <= 160 &&
      listMembership(get().inboundAccess, { platform, id }, { type: 'private', userId, channelId: userId }) !== 'blacklisted')
  }
  return {
    hasManualTicket(platform: string, bot: string, self: string) {
      const ticket = pending.get(scope(platform, bot, self))
      return !!ticket && !ticket.recipient
    },
    observePrivate(platform: string, bot: string, self: string, recognized: boolean) {
      const ticket = pending.get(scope(platform, bot, self))
      if (!ticket || ticket.recipient || ticket.expires <= Date.now() || ticket.received) return
      ticket.received = true
      report?.(`绑定主人 · ${platform}/${bot} · 已收到私聊，${recognized ? '已识别验证码格式' : '这条消息未识别到验证码，继续等待'}`)
    },
    issue(platform: string, bot: string, self: string) {
      const { code, expires } = issue(platform, bot, self)
      report?.(`绑定主人 · ${platform}/${bot} · 已生成验证码，等待本实例接收私聊，5 分钟内有效`)
      return { code, expires }
    },
    async send(platform: string, bot: string, self: string, recipient: string, deliver: (text: string) => Promise<unknown>) {
      if (!eligible(platform, bot, self, recipient)) throw Error('请检查用户 ID 和黑名单设置。')
      const key = scope(platform, bot, self)
      const previous = pending.get(key)
      if (previous?.recipient && previous.expires > Date.now() + 270000) throw Error('请等待 30 秒再发送验证码。')
      const entry = issue(platform, bot, self, recipient)
      try {
        const result = await deliver('绑定主人验证码（5 分钟内有效）\n' + entry.code + '\n请仅在自己的 AuraBot 控制台输入。如非本人操作，请忽略。')
        if (result === false || Array.isArray(result) && !result.length) throw Error()
      } catch {
        if (pending.get(key) === entry) pending.delete(key)
        throw Error('私聊发送失败，请核对用户 ID 和平台私聊权限，或改用手动验证。')
      }
      if (pending.get(key) !== entry) throw Error('验证码已失效，请重新发送。')
      entry.sent = true
      report?.(`绑定主人 · ${platform}/${bot} · 已提交私聊验证码，等待控制台验证`)
      return { expires: entry.expires }
    },
    verify(platform: string, bot: string, self: string, recipient: string, code: string) {
      const ok = bind(platform, bot, self, recipient, code.trim(), true)
      report?.(`绑定主人 · ${platform}/${bot} · 控制台验证${ok ? '成功' : '未通过'}`)
      return ok
    },
    revoke(matches: (account: { platform: string; botId: string }) => boolean) {
      for (const [key, account] of pending) if (matches(account)) pending.delete(key)
    },
    redeem(platform: string, botId: string, self: string, userId: string, code: string) {
      return bind(platform, botId, self, userId, ownerCode(code) ?? '', false)
    },
  }
  function bind(platform: string, botId: string, self: string, userId: string, code: string, outgoing: boolean) {
    const key = scope(platform, botId, self)
    const entry = pending.get(key)
    if (
      !entry ||
      entry.expires <= Date.now() ||
      entry.code.toLowerCase() !== code.toLowerCase() ||
      (outgoing ? !entry.sent || entry.recipient !== userId : !!entry.recipient) ||
      !eligible(platform, botId, self, userId)
    )
      return false
    const cfg = get()
    if (bound(platform, botId)) return false
    const owner = { platform, botId, userId, role: 5 } as const
    const owners = cfg.owners.filter(
      (row) => !(row.platform === platform && row.botId === botId && row.userId === userId),
    )
    save({
      ...cfg,
      owners: [...owners, owner],
      inboundAccess: allowNewOwnerChats(cfg.inboundAccess, [owner]),
    })
    pending.delete(key)
    return true
  }
}
export type OwnerPairing = ReturnType<typeof createOwnerPairing>
