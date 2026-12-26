import { lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

export const WORKSPACE_TITLE = 'aurabot'
export const TOOL_WORKSPACE_TITLE = WORKSPACE_TITLE
export const CHAT_FOLDER = 'aurabot-chat'
export const TOOL_FOLDER = 'aurabot-tools'

const root = join(homedir(), WORKSPACE_TITLE)
const customChat = process.env.AURABOT_WORKSPACE?.trim()
const customTools = process.env.AURABOT_TOOL_WORKSPACE?.trim()
const oldChat = join(homedir(), 'Aurabot', 'chats')
const deriveToolDir = (dir: string) => resolve(dir) + '-tool'

export const WORKSPACE_DIR = customChat || join(root, CHAT_FOLDER)
export const TOOL_WORKSPACE_DIR = customTools || (customChat ? deriveToolDir(customChat) : join(root, TOOL_FOLDER))

export function workspaceLayout(cfg) {
  const custom = String(cfg?.workspaceDir || '').trim()
  const chat = custom || WORKSPACE_DIR
  if (relative(chat, root) === '' || relative(chat, join(root, CHAT_FOLDER)) === '')
    return {
      root,
      chat: join(root, CHAT_FOLDER),
      tools: customTools || join(root, TOOL_FOLDER),
      legacy: oldChat,
    }
  return {
    root: chat,
    chat,
    tools: custom ? deriveToolDir(chat) : TOOL_WORKSPACE_DIR,
    legacy: undefined,
  }
}

export const workspaceDirOf = (cfg) => workspaceLayout(cfg).chat
export const workspaceRootOf = (cfg) => workspaceLayout(cfg).root
export const toolWorkspaceDirOf = (cfg) => workspaceLayout(cfg).tools
export const allWorkspaceDirsOf = (cfg) => {
  const { root, chat, tools, legacy } = workspaceLayout(cfg)
  return [...new Set([root, chat, tools, ...(legacy ? [legacy, deriveToolDir(legacy)] : [])])]
}

export function checkWorkspaceDirectory(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && (!info.isDirectory() || info.isSymbolicLink()))
    throw Error('工作区需要普通文件夹，不能使用链接。请检查 ' + path)
}

export function chatFileRoots(cfg) {
  const { root, chat, legacy } = workspaceLayout(cfg)
  if (!legacy) return [chat]
  checkWorkspaceDirectory(root)
  checkWorkspaceDirectory(chat)
  if (lstatSync(dirname(legacy), { throwIfNoEntry: false })?.isSymbolicLink()) return [chat]
  const old = lstatSync(legacy, { throwIfNoEntry: false })
  return old?.isDirectory() && !old.isSymbolicLink() ? [chat, legacy] : [chat]
}
