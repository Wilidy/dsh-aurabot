import { appendFileSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dataDir, ensureDir } from '../../../../src/core/store/index.ts'
import { organized, storageRoot } from '../../../../src/core/store/layout.ts'
import { scopeOfRoom } from '../../../../src/core/bot/room.ts'
import { sessionKey } from '../context/context.ts'
import { createSessionStore } from '../store/sessions.ts'

export interface SessionAccount {
  platform: string
  botId: string
  selfId?: string
}

export interface HarnessBinding extends SessionAccount {
  chatId: string
  sessionId: string
}

export function sameLogin(left: SessionAccount | null, right: SessionAccount) {
  return (
    left?.platform === right.platform &&
    left.botId === right.botId &&
    (!left.selfId || !right.selfId || left.selfId === right.selfId)
  )
}

export function instanceProfile(botId: string) {
  return /@[0-9a-f-]{36}$/.test(botId) || /^adapter-(?:onebot|qq-onebot-v11)(?:@|$)/.test(botId)
}

export function sameProfile(left: SessionAccount | null, right: SessionAccount) {
  return instanceProfile(right.botId)
    ? left?.platform === right.platform && left.botId === right.botId
    : sameLogin(left, right)
}

export function mappedIds(entry): string[] {
  return [
    ...new Set(
      [entry?.sessionId, ...Object.values(entry?.sessions || {})].filter(
        (id): id is string => typeof id === 'string' && Boolean(id),
      ),
    ),
  ]
}

export function rememberSessions(state, chatId: string, entry) {
  const owner = entry?.account || scopeOfRoom(chatId)
  if (!owner) return
  for (const sessionId of mappedIds(entry)) {
    state.bindings ??= {}
    const key = sessionKey(sessionId)
    const saved = state.bindings[key]
    if (!saved || (saved.chatId === chatId && owner.selfId && sameProfile(saved, owner))) {
      state.bindings[key] = { ...owner, sessionId, chatId }
    }
  }
}

export async function migrateSessionTitles(dsh, getConfig, log) {
  const controller = dsh.get('sessionController')
  const registry = dsh.workspaceRegistry || dsh.get('workspaceRegistry')
  if (!controller?.rename || !registry?.list) return
  const visible = new Map<string, string>()
  const archived = new Set((registry.archivedSessionIds || []).map(sessionKey))
  for (const ws of registry.list()) {
    for (const sid of ws.sessionIds || []) {
      if (!archived.has(sessionKey(sid))) visible.set(sessionKey(sid), sid)
    }
  }
  const store = createSessionStore({ getConfig })
  for (const [chatId, entry] of Object.entries(store.map().chats)) {
    const platform = entry.account?.platform || scopeOfRoom(chatId)?.platform
    if (!/^QQ(?= [私群·])/.test(entry.title || '')) continue
    const prefix = platform || (chatId.startsWith('system:') ? '后台' : '')
    if (!prefix || prefix === 'QQ') continue
    const title = entry.title.replace(/^QQ/, () => prefix)
    try {
      for (const sid of mappedIds(entry)) {
        const registered = visible.get(sessionKey(sid))
        if (!registered) continue
        const titleService = dsh.get('sessionTitle')
        if (titleService?.get && controller.resolveAgent) {
          const { agent } = await controller.resolveAgent(registered)
          const current = agent?.session && titleService.get(agent.session)?.title
          if (
            current &&
            current.replace(/（调试）$/, '') !== entry.title.replace(/（调试）$/, '')
          )
            continue
        }
        const base = title.replace(/（调试）$/, '')
        const debug =
          entry.sessions?.debug === sid || (sid === entry.sessionId && entry.mode === 'debug')
        await controller.rename({
          sessionId: registered,
          title: base + (debug ? '（调试）' : ''),
        })
      }
      store.updateMap((latest) => {
        const current = latest.chats[chatId]
        if (!current || current.sessionId !== entry.sessionId || current.title !== entry.title)
          return false
        current.title = title
        return true
      })
    } catch (error) {
      log.warn('迁移 Harness 会话标题失败：' + error.message)
    }
  }
}

export function recordHarnessSession(sid: string) {
  if (typeof sid !== 'string' || !sid) throw Error('Harness 没有返回会话 ID')
  const file = dataDir('owned-sessions.jsonl')
  ensureDir(dirname(file))
  appendFileSync(file, JSON.stringify(sid) + '\n', { mode: 0o600, flush: true })
}

function readOptional(file: string) {
  try {
    return readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

export interface ArchiveMappedOptions {
  workspaceDirs?: string[]
  workspaceTitles?: string[]
}

const normWsPath = (p: unknown) =>
  String(p || '')
    .replace(/[\\/]+$/, '')
    .replace(/\\/g, '/')
    .toLowerCase()

export async function archiveMappedSessions(
  registry,
  subagents?: { listDescendants?(id: string): Promise<any[]> },
  options: ArchiveMappedOptions = {},
) {
  const ids = new Map<string, string>()
  const parents = new Set<string>()
  const add = (sid: string) => {
    if (typeof sid !== 'string' || !sid) throw Error('会话映射缺少有效 ID')
    ids.set(sessionKey(sid), sid)
  }
  const receipts = readOptional(dataDir('owned-sessions.jsonl'))
  for (const line of receipts?.split('\n') || []) if (line.trim()) add(JSON.parse(line))
  const files = [dataDir('sessions.json')]
  const personas = organized() ? join(storageRoot(), 'mappings/personas') : dataDir('persona-data')
  try {
    for (const entry of readdirSync(personas, { withFileTypes: true })) {
      if (entry.isDirectory()) files.push(join(personas, entry.name, 'sessions.json'))
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  for (const file of files) {
    const raw = readOptional(file)
    if (raw === undefined) continue
    const state = JSON.parse(raw)
    const collect = (chat: string, sid: string) => {
      add(sid)
      if (chat?.split('#', 1)[0] === 'system:ext-subagent-parent') parents.add(sessionKey(sid))
    }
    for (const [chat, entry] of Object.entries(state.chats)) {
      for (const sid of mappedIds(entry)) collect(chat, sid)
    }
    for (const binding of Object.values(state.bindings || {}) as HarnessBinding[])
      collect(binding.chatId, binding.sessionId)
  }
  const matchDirs = new Set((options.workspaceDirs || []).map(normWsPath).filter(Boolean))
  const matchTitles = new Set(
    (options.workspaceTitles || [])
      .map((t) =>
        String(t || '')
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean),
  )
  if (registry?.list && (matchDirs.size || matchTitles.size)) {
    for (const workspace of registry.list() || []) {
      const wsPath = normWsPath(workspace?.path)
      const wsTitle = String(workspace?.title || workspace?.name || '')
        .trim()
        .toLowerCase()
      if ((wsPath && matchDirs.has(wsPath)) || (wsTitle && matchTitles.has(wsTitle))) {
        for (const sid of workspace?.sessionIds || []) {
          if (typeof sid === 'string' && sid) add(sid)
        }
      }
    }
  }
  if (!ids.size) return
  if (!registry?.list || !registry.archiveSession) throw Error('Harness 工作区尚未就绪，请稍后重试')
  const registered = new Map<string, string>()
  for (const workspace of registry.list()) {
    for (const sid of workspace.sessionIds || []) registered.set(sessionKey(sid), sid)
  }
  const archived = new Set((registry.archivedSessionIds || []).map(sessionKey))
  const visited = new Set<string>()
  for (const [key, stored] of ids) {
    const sid = registered.get(key) || stored
    if (!archived.has(key)) {
      try {
        await archiveHarnessSession(registry, sid, true)
      } catch (error) {
        if (error.name === 'WorkspaceUnknownSessionError' && error.sessionId === sid) continue
        throw error
      }
      archived.add(key)
    }
    if (
      !visited.has(key) &&
      subagents?.listDescendants &&
      (parents.has(key) || matchDirs.size || matchTitles.size)
    ) {
      visited.add(key)
      try {
        for (const row of await subagents.listDescendants(sid)) {
          if (row.kind === 'diagnostic' && row.reason !== 'unsupported') {
            if (parents.has(key)) throw Error('无法读取子会话目录：' + row.id)
            continue
          }
          if (row.kind === 'child' && row.mode !== 'external') add(row.id)
        }
      } catch (error) {
        if (parents.has(key)) throw error
      }
    }
  }
}

export async function archiveHarnessSession(registry, sid: string, stopActivity = false) {
  const result = await registry.archiveSession(sid, { stopActivity })
  if (result === false || result?.ok === false) throw Error(result?.message || '宿主拒绝归档')
  if (
    Array.isArray(registry.archivedSessionIds) &&
    !registry.archivedSessionIds.some((id) => sessionKey(id) === sessionKey(sid))
  ) {
    throw Error('Harness 尚未确认会话归档')
  }
}
