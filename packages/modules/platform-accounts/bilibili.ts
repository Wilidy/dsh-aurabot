import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { Schema } from '../../../src/core/config/shape/schema.ts'
import { qrSessions } from '../../qr-sessions.ts'
import { startBiliQr, biliQrFailureMessage } from '../bilibili/qr.ts'
import { accountFile, writeSession } from '../bilibili/session.ts'
import { createBilibiliService } from '../bilibili/service.ts'

export function registerBilibili(ctx: PluginContext) {
  const service = createBilibiliService(ctx)
  const { forget, ...provider } = service
  ctx.provide('bilibili', provider)
  const scans = qrSessions(startBiliQr, biliQrFailureMessage)
  function startScan(requestId: string) {
    return scans.start(requestId, async (key) => {
      const login = scans.credentials(key, requestId)
      if (!login) return { ok: false, message: '扫码授权已过期' }
      writeSession(accountFile(login.appId), login.clientSecret)
      return { ok: true, instance: login.appId }
    })
  }
  ctx.schema.set('bilibili.accounts', () => {
    const uids = service.accounts()
    const label = !uids.length
      ? '请先在平台账号管理登录 B 站'
      : uids.length === 1
        ? '自动使用唯一账号（UID ' + uids[0] + '）'
        : '请选择来源账号'
    return Schema.union([
      Schema.const('').title(label),
      ...uids.map((uid) => Schema.const(uid).title('UID ' + uid)),
    ])
  })
  ctx.on('dispose', () => scans.dispose())
  ctx.server.get('/bilibili/accounts', () => ({ ok: true, accounts: service.accounts() }), {
    access: 'panel',
  })
  ctx.server.post(
    '/bilibili/accounts/forget',
    async (req) => {
      const { uid } = await ctx.server.body(req)
      forget(uid)
      return { ok: true }
    },
    { access: 'panel' },
  )
  ctx.server.post(
    '/bilibili/scan',
    async (req) => {
      const { action, ticket, requestId } = await ctx.server.body(req)
      if (action === 'start') {
        return {
          ok: true,
          ticket: startScan(requestId),
        }
      }
      if (action === 'status') return { ok: true, ...scans.status(ticket) }
      if (action === 'cancel') {
        scans.cancel(ticket)
        return { ok: true }
      }
      return { ok: false, message: '无效的扫码操作' }
    },
    { access: 'panel' },
  )
  return provider
}
