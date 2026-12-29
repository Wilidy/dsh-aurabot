import { roomOf } from '../../../../src/core/bot/room.ts'
import { hasOwnerAccess } from '../../../../src/core/config/owners.ts'

export function requestIdentity(cfg, senderIds, chatId: string) {
  const ids = senderIds.filter(Boolean).map(String)
  const room = roomOf(chatId)
  const ownerCount = room
    ? ids.filter((id) => hasOwnerAccess(cfg, id, room.platform, room.botId)).length
    : 0
  const role = ids.length && ownerCount === ids.length ? 'owner' : 'guest'
  const label =
    role === 'owner' ? '管理者' : !ids.length ? '未确认' : ownerCount ? '多人混合' : '普通用户'
  return { role, note: '本轮来源：' + label + '。' }
}
