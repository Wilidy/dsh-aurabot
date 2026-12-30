import { originalToolName } from './instance.ts'
import { hasFullAccess } from '../core/config/permissions.ts'

// Shared by the platform session and the WebUI's fresh-turn preview.
export const workerTool = (name: string) =>
  /^(?:pwsh|bash|read|read_image|write|edit|apply_patch|glob|grep|list_directory|list_files|search_files|web_search|web_fetch|aura-tool-browser_\w+)$/.test(name)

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
