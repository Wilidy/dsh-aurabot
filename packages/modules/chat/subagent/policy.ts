import { originalToolName } from '../../../../src/tools/instance.ts'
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

export const hostProgram = (name: string) =>
  ['run_code', 'cua_run_code', 'cua'].includes(name)

export function mainTool(name: string, session?: {
  platformTurn: boolean
  separateTasks?: boolean
  desktopShell?: boolean
  privateOwner?: boolean
  userId?: string
  participantRanks: number[]
}, direct = false, review = false) {
  name = originalToolName(name)
  if (review) return name === 'aura-tool-task'
  if ((name === 'pwsh' || name === 'bash') && session?.desktopShell) return true
  if (session?.separateTasks && (hostProgram(name) || workerTool(name) ||
      ['aura-tool-device_control', 'aura-tool-autotelic_run_python', 'aura-tool-autotelic_write_module',
        'aura-tool-edit_local_text', 'aura-tool-import_workspace_file', 'aura-tool-workspace_output'].includes(name))) return false
  if (hostProgram(name)) return direct
  if (name === 'day_read' || name === 'recall')
    return direct && session?.privateOwner === true && hasFullAccess(session.participantRanks[0])
  if (direct && ['todo_write', 'skill', 'present', 'ask_user_question', 'recall_memory'].includes(name)) return true
  if (direct && (workerTool(name) || ['aura-tool-device_control', 'aura-tool-autotelic_run_python',
    'aura-tool-autotelic_write_module', 'aura-tool-edit_local_text', 'aura-tool-import_workspace_file'].includes(name)))
    return true
  if (name === 'aura-tool-edit_local_text' || name === 'aura-tool-import_workspace_file') {
    if (!session?.platformTurn || !session.userId) return false
    const ranks = session.participantRanks
    return ranks.length === 1 && hasFullAccess(ranks[0])
  }
  return typeof name === 'string' && name.startsWith('aura-tool-') &&
    !/^aura-tool-(?:device_control|autotelic_run_python|autotelic_write_module|browser_.+)$/.test(name)
}

export function access(cfg, chatId: string, user: string, rank: number, delegate = true) {
  if (delegate && !permits(cfg, rank, 'delegation')) return
  const room = roomOf(chatId)
  const target = targetOfRoom(chatId)
  if (!room || !cfg.enabled || !permits(cfg, rank, 'chat', target, user) ||
      !permits(cfg, rank, 'tools', target, user) || (room.kind === 'private' && cfg.ownerLevel === 'chat' &&
        isOwner(cfg, user, { chatId }))) return
  const mode = groupOwnerTools(cfg, { kind: 'group', groupId: room.id })
  const owner = hasFullAccess(rank) && (rank === 4 || isOwner(cfg, user, { chatId }))
  const allowed = room.kind === 'private' ? cfg.ownerLevel === 'full' : owner ? mode !== 'off' : mode === 'members'
  if (allowed && owner && fullHost(cfg, rank) && fullHost(cfg)) return 'host'
  if (cfg.files?.enabled && permits(cfg, rank, 'outputs')) return 'workspace'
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
      if (job.owner !== child) continue
      try {
        if (jobs.kill(job.id, child, '任务结束或权限收紧') === false) failed(Error('停止失败'))
      } catch (error) { failed(error) }
    }
  } catch (error) { failed(error) }
  return stopped
}

type Guard = { chatId: string; trusted?: () => boolean; visible?: (name: string) => boolean; allow: (name: string, args?: Record<string, unknown>, host?: unknown) => boolean; prepare: (agent: any) => boolean }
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

export const workerTool = (name: string) =>
  /^(?:pwsh|bash|read|read_image|write|edit|apply_patch|glob|grep|list_directory|list_files|search_files|web_search|web_fetch|aura-tool-browser_\w+)$/.test(name)
