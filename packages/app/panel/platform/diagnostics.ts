import { oneBotLoginHint } from '../../../adapters/qq/onebot-v11/src/login-hints.ts'
import { onlineOwnerTargets } from '../../../../src/core/bot/owner-targets.ts'
import { isOwnerOf } from '../../../../src/core/config/owners.ts'
import { reallySent } from '../../../../src/core/message/receipt.ts'
import { roomKey } from '../../../../src/core/bot/room.ts'

const READY = new Set(['online'])

export function registerDiagnostics({ http, getConfig, connections, mods, hub, resetCounters = undefined }) {
  const { route, readBody } = http
  const moduleOf = (instance: string) => String(instance || '').split('@')[0]

  function connectionProblem() {
    if (!getConfig().enabled) return '总开关关着，打开后才会连'
    const rows = connections()
    if (!rows.length) return '还没接入任何机器人：在「机器人」页选平台接入'
    if (rows.some((row) => READY.has(row.status))) return ''
    const failed = rows.find((row) => row.reason)
    return failed ? `${failed.platform || failed.instance}：${failed.reason}` : '机器人还在连接中'
  }

  route('/bots/reconnect', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    if (!getConfig().enabled) return { ok: false, message: connectionProblem() }
    const { instance } = await readBody(req)
    if (!instance || !connections().some((row) => row.instance === instance))
      return { ok: false, message: '请选择要重连的机器人' }
    const id = moduleOf(instance)
    if (getConfig().modules?.[id]?.enabled === false)
      return { ok: false, message: '该适配器已停用' }
    await mods.reload(instance)
    for (let i = 0; ; i++) {
      const rows = connections().filter(row => row.instance === instance)
      if (rows.some(row => READY.has(row.status))) return { ok: true, message: '连上了' }
      const reason = rows.find(row => row.reason)?.reason
      const hint = id === 'adapter-onebot' && oneBotLoginHint(reason)
      if (hint) return { ok: false, message: hint }
      if (i >= 16) return { ok: false, message: '没连上：' + (reason || '该机器人还在连接中') }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  })

  route('/test-send', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const { target } = await readBody(req)
    const cfg = getConfig()
    if (!cfg.enabled) return { ok: false, message: '先打开总开关' }
    if (cfg.debug) return { ok: false, message: '调试对话仅记录回复，不会向平台发送' }
    const accounts = connections()
    const destination = onlineOwnerTargets(cfg.owners, accounts).find(
      (row) =>
        target?.type === 'private' &&
        row.platform === target.platform &&
        row.botId === target.botId &&
        row.id === target.id,
    )
    if (!destination) return { ok: false, message: '请选择在线机器人已绑定的主人私聊' }
    const selfId = accounts.find(
      (row) => row.platform === destination.platform && row.id === destination.botId,
    )?.selfId
    if (!selfId || selfId !== target.selfId)
      return { ok: false, message: '登录账号已变化，请重新选择机器人' }
    const isCurrent = () => {
      const current = getConfig()
      const account = connections().find(
        (row) => row.platform === destination.platform && row.id === destination.botId,
      )
      return (
        current.enabled &&
        !current.debug &&
        account?.selfId === selfId &&
        account?.status === 'online' &&
        isOwnerOf(current, destination.id, destination.platform, destination.botId)
      )
    }
    const sent = await hub.sendText(
      roomKey(destination),
      '【AuraBot 自测】这条消息来自你选中的机器人。',
      undefined,
      undefined,
      undefined,
      { isCurrent, queue: false },
    )
    return reallySent(sent)
      ? { ok: true, message: '自测消息已发给 ' + destination.id }
      : { ok: false, message: '未确认消息送达，请查看日志' }
  })

  route('/sessions/reset', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const { platform, botId, selfId, resetUsage } = await readBody(req)
    const bot = connections().find((row) => row.platform === platform && row.id === botId)
    if (!platform || !botId || !bot || (selfId !== undefined && selfId !== (bot.selfId || ''))) {
      return { ok: false, message: '请选择一个已接入的机器人账号' }
    }
    const account = { platform, botId, selfId: bot.selfId }
    const result = await hub.resetSessions(account)
    if (!result.ok || resetUsage !== true) return result
    const current = connections().find((row) => row.platform === platform && row.id === botId)
    if (!current || current.selfId !== account.selfId)
      return { ok: false, message: '会话已归档，登录账号已变化，未重置用量。' }
    if (!(await resetCounters?.(account)))
      return { ok: false, message: '会话已归档，Token 用量重置失败。请检查数据库后重试。' }
    return { ...result, message: result.message + '。本地 Token 统计已归零。' }
  })
  return { connectionProblem }
}
