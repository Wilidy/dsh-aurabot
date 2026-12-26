import { randomUUID } from 'node:crypto'
import { isHostOwner } from '../../../../src/core/runtime/host-owner.ts'
import { allWorkspaceDirsOf } from '../../../../src/core/config/workspace.ts'
import { archiveBetaData, inspectBetaData } from '../../backup/beta-residue.ts'

export function registerBetaResidue({ http, ctx, getConfig, workspaceList, busy }) {
  let pending: { ticket: string; proof: string; expires: number } | undefined
  const workspaces = () => [
    ...allWorkspaceDirsOf(getConfig()),
    ...workspaceList().map(row => row?.path).filter(path => typeof path === 'string' && path.trim()),
  ]
  const fail = (message: string) => ({ ok: false, message })
  http.route('/data/v2-beta', async req => {
    if (!isHostOwner(ctx, req)) return fail('请使用 DSH 所有者会话检查测试版数据。')
    if (req.method === 'GET') {
      const { proof, ...view } = inspectBetaData(workspaces())
      pending = proof ? { proof, ticket: randomUUID(), expires: Date.now() + 300_000 } : undefined
      return { ok: true, ...view, ticket: pending?.ticket }
    }
    if (req.method !== 'POST' || !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || ''))
      return fail('请从全局设置发起清理。')
    const body = await http.readBody(req)
    if (body?.action !== 'archive' || body?.stopped !== true || body?.confirmation !== '清理 V2 测试版数据' ||
      Object.keys(body).some(key => !['action', 'stopped', 'confirmation', 'ticket'].includes(key)))
      return fail('请先关闭旧版并确认清理范围。')
    const request = pending
    if (!request || request.ticket !== body.ticket || request.expires <= Date.now())
      return fail('检测结果已过期，请重新检测。')
    pending = undefined
    if (!isHostOwner(ctx, req) || busy()) return fail('请检查所有者身份，等待版本切换或数据操作完成后再检测。')
    try {
      const archive = archiveBetaData(workspaces(), request.proof)
      return { ok: true, archive, message: '旧版 v2 目录已移至独立归档，文件均已保留。' }
    } catch {
      return fail('目录已变化、被占用或无法移动。请检查旧版状态后重新检测。')
    }
  })
}
