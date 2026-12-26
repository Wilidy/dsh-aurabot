import { AsyncLocalStorage } from 'node:async_hooks'
import { chatFileRoots, checkWorkspaceDirectory, workspaceLayout } from '../config/workspace.ts'

const background = new AsyncLocalStorage<boolean>()

export function runInToolWorkspace<T>(task: () => T): T {
  return background.run(true, task)
}

export function workspaceWriteDir(cfg) {
  if (!background.getStore()) return chatFileRoots(cfg)[0]
  const { root, chat, tools } = workspaceLayout(cfg)
  if (root !== chat) checkWorkspaceDirectory(root)
  checkWorkspaceDirectory(tools)
  return tools
}
