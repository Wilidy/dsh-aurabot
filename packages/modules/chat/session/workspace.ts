import { mkdirSync, realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import { checkWorkspaceDirectory, workspaceLayout, TOOL_FOLDER, WORKSPACE_TITLE } from '../../../../src/core/config/workspace.ts'
import { grantOwner } from '../../../../src/core/runtime/workspace-move.ts'

const opening = new WeakMap<object, Map<string, Promise<any>>>()

export async function openWorkspace(dsh, cfg, log, kind: 'chat' | 'tool') {
  const registry = dsh.workspaceRegistry || dsh.get('workspaceRegistry')
  if (!registry) throw Error('宿主没有 workspaceRegistry')
  const { root, chat, tools } = workspaceLayout(cfg)
  const shared = root !== chat
  if (shared) checkWorkspaceDirectory(root)
  mkdirSync(root, { recursive: true })
  const directories = kind === 'tool' || tools === join(root, TOOL_FOLDER) ? [chat, tools] : [chat]
  for (const dir of directories) {
    if (shared) checkWorkspaceDirectory(dir)
    const created = mkdirSync(dir, { recursive: true })
    if (created) void grantOwner(dir, log)
  }
  const path = realpathSync.native(root)
  const existing = registry.list().find(w => w.path && !relative(w.path, path))
  if (existing) return existing
  let work = opening.get(registry)
  if (!work) opening.set(registry, work = new Map())
  const pending = work.get(path)
  if (pending) return pending
  const task = Promise.resolve().then(() => registry.create(path, WORKSPACE_TITLE))
  work.set(path, task)
  try {
    const workspace = await task
    log.info('建好了工作区「' + WORKSPACE_TITLE + '」：' + path)
    return workspace
  } finally {
    work.delete(path)
  }
}
