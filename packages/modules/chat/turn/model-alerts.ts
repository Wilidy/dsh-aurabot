import { inputRejected } from '../session/rejection.ts'
import { roomKey, targetOfRoom } from '../../../../src/core/bot/room.ts'
import { isSandboxRoom, ownersForRoom } from '../../../../src/core/config/owners.ts'

const causes: Record<number, string> = {
  400: '请求参数有误', 401: '认证失败', 402: '额度不足', 403: '无权使用模型',
  404: '模型或接口不存在', 408: '请求超时', 413: '请求内容过大', 429: '限流或配额不足',
  500: '服务内部错误', 502: '上游网关异常', 503: '服务暂不可用', 504: '上游网关超时',
}

function classify(reason) {
  if (!reason || /cancel|abort|interrupt|stop/i.test(reason.kind || '')) return
  if (inputRejected(reason)) return
  const error = reason.error || reason.failure || reason
  const text = String(error.message || error)
  const code = Number(error.status || error.statusCode || error.response?.status || error.code ||
    text.match(/\b[45]\d\d\b/)?.[0])
  if (code >= 400 && code < 600 && Number.isInteger(code))
    return 'HTTP ' + code + ' · ' + (causes[code] || '模型请求失败')
  if (/timeout|timed out|超时/i.test(text)) return '模型请求超时'
  if (/ECONN|ENOTFOUND|fetch failed|network/i.test(text)) return '模型服务连接失败'
  if (/rate.limit|限流/i.test(text)) return '模型请求受限'
  if (reason.error || reason.failure) return '模型请求失败，详情请查看日志'
}

export function createModelAlerts({ getConfig, sendText, log, now = Date.now }) {
  const last = new Map<string, number>()
  return async (chatId: string, reason: unknown) => {
    const cfg = getConfig()
    const target = targetOfRoom(chatId)
    if (!cfg.enabled || !cfg.modelAlerts?.enabled || !target || target.type === 'private' || isSandboxRoom(chatId)) return
    const cause = classify(reason)
    const owner = ownersForRoom(cfg, chatId)[0]
    if (!cause || !owner) return
    const key = JSON.stringify([chatId, owner, cause])
    const time = now()
    if (time - (last.get(key) ?? -Infinity) < (cfg.modelAlerts.minutes || 60) * 60_000) return
    for (const [id, at] of last) if (time - at >= 86400000) last.delete(id)
    last.set(key, time)
    const destination = roomKey({ ...target, type: 'private', id: owner })
    const label = target.id.replace(/[^\p{L}\p{N}_.:-]/gu, '').slice(0, 80)
    try {
      await sendText(destination, '群聊 ' + label + ' 的模型请求未完成。' + cause, undefined, [], undefined, {
        literal: true,
        isCurrent: () => {
          const current = getConfig()
          return current.enabled && current.modelAlerts?.enabled && ownersForRoom(current, chatId)[0] === owner
        },
      })
    } catch {
      log.warn('模型错误通知私聊发送失败，请检查主人绑定和私聊权限')
    }
  }
}
