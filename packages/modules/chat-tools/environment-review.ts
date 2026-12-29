import { randomBytes } from 'node:crypto'
import { hasFullAccess, permits } from '../../../src/core/config/permissions.ts'
import { accountOwners, hasOwnerAccess, isSandboxAccount } from '../../../src/core/config/owners.ts'
import { h } from 'aurabot'
import { findFfmpeg } from '../../../src/core/runtime/executable.ts'
import { readJson, writeJson } from '../../../src/core/store/index.ts'

type Pending = {
  key: string
  bot: any
  self: string
  target: any
  requester: string
  owner: string
  expires: number
}

export function createEnvironmentReview(ctx) {
  const pending = new Map<string, Pending>()
  const grants = () => ctx.dataDir('environment-grants.json')
  const read = (): string[] => {
    const rows = readJson(grants(), [])
    return Array.isArray(rows) ? rows.filter((row) => typeof row === 'string') : []
  }
  const ownerOf = (target) =>
    isSandboxAccount(target.platform, target.botId)
      ? 'admin'
      : accountOwners(ctx.root.config, target.platform, target.botId).find(
          (row) => (row.role ?? 5) === 5,
        )?.userId
  const summary = () =>
    [
      process.platform,
      process.arch,
      'Node.js ' + process.version,
      'FFmpeg ' + (findFfmpeg(ctx.root.config.local?.ffmpegPath) ? '可用' : '未检测到'),
    ].join(' · ')
  const scope = (bot, owner) => JSON.stringify([bot.platform, bot.id, bot.selfId, owner])
  ctx.middleware?.(async (input, next) => {
    const text = input.content.trim()
    const canReview = () => hasFullAccess(input.authority) &&
      hasOwnerAccess(ctx.root.config, input.userId, input.target.platform, input.target.botId)
    if (
      text === '撤销环境授权' &&
      canReview() &&
      ownerOf(input.target)
    ) {
      const key = scope(input.bot, ownerOf(input.target))
      writeJson(
        grants(),
        read().filter((value) => !value.startsWith(key + '|')),
      )
      for (const [code, row] of pending) if (row.key.startsWith(key + '|')) pending.delete(code)
      await input.send('已撤销本账号全部运行环境摘要授权。')
      return true
    }
    const match = /^(同意|总是允许|拒绝)\s+([0-9a-f]{10})$/i.exec(text)
    if (!match) return next()
    const code = match[2].toLowerCase()
    const request = pending.get(code)
    if (
      !request ||
      request.expires <= Date.now() ||
      !canReview() ||
      input.target.platform !== request.target.platform ||
      input.target.botId !== request.target.botId ||
      ctx.bots.get(request.target.botId, request.target.platform) !== request.bot ||
      input.bot.selfId !== request.self ||
      ownerOf(input.target) !== request.owner ||
      !ctx.root.config.files?.enabled
    )
      return next()
    const sameRoom =
      request.target.type === 'private'
        ? input.target.type === 'private' && input.target.id === input.userId
        : input.target.type === request.target.type && input.target.id === request.target.id
    if (!sameRoom) return next()
    pending.delete(code)
    const source = {
      type: request.target.type,
      channelId: request.target.id,
      userId: request.requester,
    }
    const directory = ctx.get?.('session-authority')
    if (
      directory?.accepts?.(request.target, source) === false ||
      !permits(ctx.root.config, directory?.read?.(request.target, source) ?? 1, 'environment')
    ) {
      await input.send('申请人已无当前会话权限，审批已失效。')
      return true
    }
    if (match[1] === '总是允许') writeJson(grants(), [...new Set([...read(), request.key])])
    const message = match[1] === '拒绝' ? '主人已拒绝本次运行环境摘要请求。' : summary()
    if (request.target.type === 'private')
      await request.bot.sendPrivateMessage(request.target.id, h.text(message))
    else await input.send(message)
    return true
  })
  return async ({ bot, target, session }) => {
    if (!permits(ctx.root.config, session.authority, 'environment')) return { ok: false, message: '当前用户没有访问权限' }
    if (hasFullAccess(session.authority)) return { ok: true, message: summary() }
    const owner = ownerOf(target)
    if (!owner || !ctx.dataDir || !ctx.middleware)
      return { ok: false, message: '没有可用的主人审批通道' }
    const key = scope(bot, owner) + '|' + JSON.stringify([target.type, target.id, session.userId])
    if (read().includes(key)) return { ok: true, message: summary() }
    const waiting = { ok: false, message: '已请主人审批环境摘要，请等待，不要改用其他方式获取。' }
    for (const [code, row] of pending) {
      if (row.expires <= Date.now()) pending.delete(code)
      else if (row.key === key) return waiting
    }
    if (pending.size >= 32) return { ok: false, message: '待处理请求过多，请稍后重试' }
    const code = randomBytes(5).toString('hex')
    pending.set(code, {
      key,
      bot,
      self: bot.selfId,
      target: { ...target },
      requester: session.userId,
      owner,
      expires: Date.now() + 300000,
    })
    const note = h.text(
      ' 用户 ' +
        session.userId +
        ' 申请查看系统类型、架构、Node.js 版本与 FFmpeg 可用状态。5 分钟内回复「同意 ' +
        code +
        '」「拒绝 ' +
        code +
        '」或「总是允许 ' +
        code +
        '」。长期许可仅对此用户在本会话有效，可发送「撤销环境授权」清空本账号的许可。',
    )
    try {
      if (target.type === 'private') await bot.sendPrivateMessage(owner, note)
      else await bot.sendMessage(target.id, [h.at(owner), note])
    } catch {
      pending.delete(code)
      return { ok: false, message: '审批通知未能送达，未授权' }
    }
    return waiting
  }
}
