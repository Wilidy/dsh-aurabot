export { mainTool, hostProgram, workerTool } from '../../../../src/tools/chat-visibility.ts'
import { lstatSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import { hasFullAccess, fullHost, permits } from '../../../../src/core/config/permissions.ts'
import { groupOwnerTools, isOwner } from '../../../../src/chat/policy/rules/access.ts'
import { roomOf, targetOfRoom } from '../../../../src/core/bot/room.ts'
import { sessionKey } from '../context/context.ts'

export function directHost(cfg, room: string, session) {
  if (!session?.platformTurn || !session.userId) return false
  const ranks = session.participantRanks
  if (ranks.length !== 1 || ranks[0] < 4) return false
  const source = session.sourceMessage?.(session.messageId) || session.taskSource?.()
  return source?.userId === session.userId && source.authority === ranks[0] &&
    access(cfg, room, session.userId, ranks[0], false) === 'host'
}

export function access(cfg, chatId: string, user: string, rank: number, delegate = true) {
  const room = roomOf(chatId)
  const target = targetOfRoom(chatId)
  if (delegate && !permits(cfg, rank, 'delegation', target, user)) return
  if (!room || !cfg.enabled || !permits(cfg, rank, 'chat', target, user) ||
      !permits(cfg, rank, 'tools', target, user) || (room.kind === 'private' && cfg.ownerLevel === 'chat' &&
        isOwner(cfg, user, { chatId }))) return
  const mode = groupOwnerTools(cfg, { kind: 'group', groupId: room.id })
  const owner = hasFullAccess(rank) && (rank === 4 || isOwner(cfg, user, { chatId }))
  const allowed = room.kind === 'private' ? cfg.ownerLevel === 'full' : owner ? mode !== 'off' : mode === 'members'
  if (allowed && owner && fullHost(cfg, rank) && fullHost(cfg)) return 'host'
  if (cfg.files?.enabled && permits(cfg, rank, 'outputs', target, user)) return 'workspace'
}

export function stopChildJobs(dsh, child: string, log) {
  if (!child) return false
  let stopped = true
  const failed = (error) => {
    stopped = false
    log.warn('无法确认子会话的后台作业已停止', child, error?.message)
  }
  try {
    const jobs = dsh.get?.('jobs') ?? dsh.jobs
    for (const job of jobs?.list?.(child) ?? []) {
      if (job.owner !== child || ['completed', 'failed', 'killed'].includes(job.status)) continue
      if (job.status === 'stopping') {
        stopped = false
        continue
      }
      try {
        const result = jobs.kill(job.id, child, '任务结束或权限收紧')
        if (result === false) failed(Error('停止失败'))
        // DSH can acknowledge a signal before the operating system exits.
        if (result === 'requested') stopped = false
      } catch (error) { failed(error) }
    }
  } catch (error) { failed(error) }
  return stopped
}

type Guard = {
  chatId: string
  trusted?: () => boolean
  visible?: (name: string) => boolean
  allow: (name: string, args?: Record<string, unknown>, host?: unknown) => boolean
  prepare: (agent: any) => boolean
  record?: (event: any) => void
}
const children = new Map<string, Guard>()
const retired = new Set<string>()
export function retireChild(id: string) {
  if (!id) return
  retired.add(sessionKey(id))
  if (retired.size > 2048) retired.delete(retired.values().next().value)
}
export function toolDenial(hub, exec) {
  const id = exec.agent?.session?.id ?? exec.agent?.id
  if (!id) return
  const child = childGuard(id)
  if (child) return child.allow(exec.name, exec.arguments, exec.host)
    ? undefined : '子任务已结束或没有此操作的授权。'
  if (retired.has(sessionKey(id))) return '子任务已结束。'
  if (hub.taskRoundState?.(id)) return '本轮任务操作已结束，请直接回复，不再调用工具。'
  return hub.checkChatTool?.(id, exec.name)
}
export const childGuard = (id: string) => children.get(sessionKey(id))
export function guardChild(id: string, guard: Guard) {
  const key = sessionKey(id)
  children.set(key, guard)
  return () => {
    if (children.get(key) === guard) {
      children.delete(key)
      retireChild(key)
    }
  }
}

export const scopedFileTools = ['read', 'read_image', 'write', 'edit']
export function scopedFileAllowed(root: string, name: string, args: Record<string, unknown>) {
  if (!root || !scopedFileTools.includes(name) || !args) return false
  const raw = args.file_path ?? args.path
  if (typeof raw !== 'string' || !raw || (args.file_path != null && args.path != null && args.file_path !== args.path)) return false
  const leaf = basename(raw)
  if (!/^[\p{L}\p{N}_ -][\p{L}\p{N}_ .-]{0,159}$/u.test(leaf) || /[. ]$/.test(leaf) ||
      /^(con|prn|aux|nul|com\d|lpt\d) *(\.|$)/i.test(leaf)) return false
  const file = join(root, leaf)
  if (raw !== leaf && raw !== file) return false
  try {
    if (realpathSync(root) !== root) return false
    const info = lstatSync(file, { throwIfNoEntry: false })
    return info ? info.isFile() && info.nlink === 1 && realpathSync(file) === file : name === 'write'
  } catch { return false }
}
