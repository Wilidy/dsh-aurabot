import { backgroundTurn } from '../../../../src/core/module/context/chat-policy.ts'
import { createHash } from 'node:crypto'
import { privacyScope } from '../../../../src/chat/memory-sharing.ts'
import { scopeOfRoom } from '../../../../src/core/bot/room.ts'
import { requireModel } from '../../../../src/core/llm/availability.ts'
import { openHarnessSession } from './reset-guard.ts'
import { recordHarnessSession, rememberSessions, sameLogin, sameProfile } from './ownership.ts'
import { isOwnerRoom } from '../../../../src/core/config/owners.ts'
import {
  workspaceDirOf,
  toolWorkspaceDirOf,
  WORKSPACE_TITLE,
  TOOL_WORKSPACE_TITLE,
  sessionKey,
} from '../context/context.ts'
import { mkdirSync } from 'node:fs'
import { grantOwner } from '../../../../src/core/runtime/workspace-move.ts'
import { selfName, personaScope } from '../../../../src/persona/personas.ts'
import { presetFor, levelFor } from '../../../../src/chat/policy/rules/access.ts'
import { SESSION_BACKOFF } from '../../../../src/chat/session-backoff.ts'
import { createSessionModels } from './models.ts'

import type { createSessionStore } from '../store/sessions.ts'

export function createSessionManager({
  instanceUuid = '',
  dsh,
  resolveBot,
  scope,
  getConfig,
  log,
  store,
  groupNames,
  systemFailures,
  sessionToChat,
  checkTurn,
  assertActive,
  isDisposed,
  availableModels,
  hooks,
  mount,
}) {
  const { pnow, map, updateMap, sessionPersona }: ReturnType<typeof createSessionStore> = store
  const sessionFailures = new Map()
  const sessionCreating = new Map()
  const SESSION_BACKOFF_MS = [1, 5, 15, 30, 60].map((minutes) => minutes * 60_000)

  const isToolSession = (chat) =>
    Boolean(chat && (chat.kind === 'system' || String(chat.chatId || '').startsWith('system:')))

  async function ensureWorkspace(kind: 'chat' | 'tool' = 'chat') {
    const reg = dsh.workspaceRegistry || dsh.get('workspaceRegistry')
    if (!reg) throw new Error('宿主没有 workspaceRegistry')
    const isTool = kind === 'tool'
    const dir = isTool ? toolWorkspaceDirOf(getConfig()) : workspaceDirOf(getConfig())
    const title = isTool ? TOOL_WORKSPACE_TITLE : WORKSPACE_TITLE
    mkdirSync(dir, { recursive: true })
    grantOwner(dir, log)
    const norm = (p) =>
      String(p || '')
        .replace(/[\\/]+$/, '')
        .toLowerCase()
    let ws = reg.list().find((w) => norm(w.path) === norm(dir))
    if (!ws) {
      ws = await reg.create(dir, title)
      log.info('建好了工作区「' + title + '」：' + dir)
    }
    return ws
  }

  function controller() {
    const c = dsh.get('sessionController')
    if (!c) throw new Error('宿主没有 sessionController（需要 DSH 桌面版 / Web 组合）')
    return c
  }

  function accountFor(chat) {
    const room = scopeOfRoom(chat.chatId) || scope
    const bot = resolveBot(room.botId, room.platform)
    return { ...room, selfId: String(bot?.selfId || '') }
  }

  function titleFor(chat) {
    const { platform } = accountFor(chat)
    const owner = chat.nickname || chat.userId || '主人'

    if (chat.kind === 'system') {
      const t = String(chat.title || '后台')
      return `${platform} · ${t.startsWith('QQ · ') ? t.slice(5) : t}`
    }
    if (chat.kind === 'group')
      return `${platform} 群 · ${groupNames.get(chat.groupId) || chat.groupId}`
    return isOwnerRoom(getConfig(), chat.chatId)
      ? `${platform} · ${owner}私聊`
      : `${platform} 私聊 · ${chat.nickname || chat.userId}`
  }

  function presetForChat(chat, level) {
    const cfg = getConfig()
    const wanted = chat.noTools ? '' : String(chat.presetId || '').trim()
    return wanted && cfg.ext?.autotelic?.presetIdOverride ? wanted : presetFor(level, cfg, chat)
  }

  const systemChatId = (name, taskKey = '') => {
    const namespace = backgroundTurn.getStore()?.namespace
    const suffix = namespace ? createHash('sha256').update(JSON.stringify([namespace, taskKey])).digest('hex').slice(0, 32)
      : String(taskKey || '')
      .trim()
      .replace(/[^\w:-]/g, '')
      .slice(0, 32)
    const task = suffix ? `system:${name}:${suffix}` : `system:${name}`
    return task + '#' + encodeURIComponent(scope.platform) + '/' + encodeURIComponent(scope.botId)
  }

  function sessionFailure(chatId) {
    const failure = sessionFailures.get(chatId)

    const expectedDir = String(chatId || '').startsWith('system:')
      ? toolWorkspaceDirOf(getConfig())
      : workspaceDirOf(getConfig())
    if (failure && failure.workspacePath !== expectedDir) {
      sessionFailures.delete(chatId)
      return null
    }
    return failure
  }

  function backoffError(chatId, failure, cause?) {
    return Object.assign(
      new Error(
        `${chatId}：会话冷却中，${Math.ceil(Math.max(0, failure.until - Date.now()) / 60_000)} 分钟后再试${failure.message ? `；${failure.message}` : ''}`,
        cause ? { cause } : undefined,
      ),
      {
        code: SESSION_BACKOFF,
        chatId,
        retryAt: failure.until,
      },
    )
  }

  function systemSessionCooldown(name, { key = '' }: { key?: string } = {}) {
    const chatId = systemChatId(name, key)
    const failure = [sessionFailure(chatId), systemFailures.get(chatId)].find(
      (item) => item && Date.now() < item.until,
    )
    return failure ? { ...failure, chatId, retryAt: failure.until } : null
  }

  function chatCooldown(chatId) {
    const id = String(chatId || '')
    if (!id) return null
    const failure = [sessionFailure(id), systemFailures.get(id)].find(
      (item) => item && Date.now() < item.until,
    )
    return failure ? { ...failure, chatId: id, retryAt: failure.until } : null
  }

  async function cleanOrphan(error, ws, c) {
    const match = String(error?.message || '').match(
      /session ["']([^"']+)["'] was created but could not attach to workspace ["']([^"']+)["']/i,
    )
    const details = error?.data || error?.details
    const sid =
      match?.[1] || (error?.code === 'session/workspace-attach-failed' ? details?.sessionId : '')
    const workspaceId = match?.[2] || details?.workspaceId
    const reg = dsh.workspaceRegistry || dsh.get('workspaceRegistry')
    const attached =
      sid &&
      (reg?.list?.() || []).some((workspace) =>
        (workspace.sessionIds || []).some((id) => sessionKey(id) === sessionKey(sid)),
      )
    if (
      !sid ||
      workspaceId !== ws.id ||
      attached ||
      Object.values(map().chats).some((entry) => sessionKey(entry.sessionId) === sessionKey(sid)) ||
      sessionToChat.has(sessionKey(sid))
    ) {
      log.debug?.('新会话挂载失败：无法确认孤儿会话身份，未清理')
      return
    }

    recordHarnessSession(sid)
    const cleanup =
      typeof c.delete === 'function' ? c.delete : typeof c.close === 'function' ? c.close : null
    if (!cleanup) {
      log.debug?.(`孤儿会话 ${sid} 无法清理：宿主 sessionController 没有删除或关闭接口`)
      return
    }
    try {
      const result = await cleanup.call(c, { sessionId: sid })
      if (result === false || result?.ok === false)
        throw new Error(result?.message || '宿主拒绝清理')
      log.debug?.(`已清理未挂上工作区的孤儿会话 ${sid}`)
    } catch (cleanupError) {
      log.debug?.(`孤儿会话 ${sid} 清理失败：${cleanupError.message}`)
    }
  }

  async function createSession(chat, level, turnToken) {
    const failure = sessionFailure(chat.chatId)
    if (failure && Date.now() < failure.until) throw backoffError(chat.chatId, failure)

    const key = chat.chatId + ':' + (getConfig().debug ? 'debug' : 'live')
    if (sessionCreating.has(key)) return sessionCreating.get(key)
    const task = Promise.resolve().then(() => createSessionNow(chat, level, turnToken))
    sessionCreating.set(key, task)
    try {
      return await task
    } finally {
      if (sessionCreating.get(key) === task) sessionCreating.delete(key)
    }
  }

  async function createSessionNow(chat, level, turnToken) {
    const account = accountFor(chat)
    const wsKind: 'chat' | 'tool' = isToolSession(chat) ? 'tool' : 'chat'
    const ws = await ensureWorkspace(wsKind)
    const workspacePath =
      wsKind === 'tool' ? toolWorkspaceDirOf(getConfig()) : workspaceDirOf(getConfig())
    checkTurn(chat.chatId, turnToken)
    assertActive()
    const preset = presetForChat(chat, level)
    const debug = getConfig().debug

    const title = titleFor(chat) + (debug ? '（调试）' : '')
    const c = controller()
    let r
    try {
      r = await c.create({ workspaceId: ws.id, agentPreset: preset })
    } catch (error) {
      if (
        isDisposed() ||
        !(
          error?.code === 'session/workspace-attach-failed' ||
          /could not attach to workspace/i.test(String(error?.message || ''))
        )
      )
        throw error
      const previous = sessionFailure(chat.chatId)
      const count = (previous?.count || 0) + 1
      const tier = Math.min(count - 1, chat.kind === 'system' ? SESSION_BACKOFF_MS.length - 1 : 1)
      const delay = SESSION_BACKOFF_MS[tier]
      const message = `DSH 无法把新会话挂到工作区 ${workspacePath}，可在 DSH 里检查该工作区或删掉重建`
      const failure = {
        count,
        tier,
        until: Date.now() + delay,
        workspacePath,
        message,
        error: String(error?.message || error),
      }
      sessionFailures.set(chat.chatId, failure)
      if (!previous || tier > previous.tier)
        log.warn(
          `${chat.chatId}：${message}；${delay / 60_000} 分钟后再试${chat.kind === 'system' ? '' : '；QQ 消息已保留，下次消息到来时重试'}`,
        )
      try {
        await cleanOrphan(error, ws, c)
      } catch (cleanupError) {
        log.debug?.(`检查孤儿会话失败，未清理：${cleanupError.message}`)
      }
      assertActive()
      throw backoffError(chat.chatId, failure, error)
    }
    const sid = String(r.sessionId)
    recordHarnessSession(sid)
    assertActive()
    updateMap((created) => {
      created.bindings ??= {}
      created.bindings[sessionKey(sid)] = { ...account, sessionId: sid, chatId: chat.chatId }
      return true
    })
    try {
      await controller().rename({ sessionId: sid, title })
    } catch (error) {
      log.debug('改会话标题失败：', error.message)
    }

    checkTurn(chat.chatId, turnToken)
    assertActive()
    updateMap((m) => {
      if (!sameLogin(accountFor(chat), account)) throw new Error('机器人账号已切换，请重新发送')
      rememberSessions(m, chat.chatId, m.chats[chat.chatId])
      const previous = m.chats[chat.chatId]
      const prev = previous?.account && !sameProfile(previous.account, account) ? {} : previous || {}
      const mode = debug ? 'debug' : 'live'
      const sessions =
        prev.preset === preset && prev.level === level ? { ...(prev.sessions || {}) } : {}
      if (prev.sessionId && prev.preset === preset && prev.level === level) {
        const prevMode = prev.mode || 'live'
        if (!sessions[prevMode]) sessions[prevMode] = prev.sessionId
      }
      sessions[mode] = sid
      m.chats[chat.chatId] = {
        ...prev,
        account,
        sessionId: sid,
        mode,
        sessions,
        preset,
        level,
        createdAt: Date.now(),
        title,
      }
      return true
    })
    log.info(
      `为 ${chat.chatId} 新建了 DSH 会话 ${sid.slice(-8)}（${preset}${debug ? '，调试' : ''}）`,
    )
    return sid
  }

  async function resolveAgent(sid) {
    const live = dsh.agents.get(sid) || dsh.agents.get('session-' + sid)
    if (live) return live
    const r = await controller().resolveAgent(sid)
    if (r && r.agent) return r.agent
    const e = r && r.error
    throw Object.assign(new Error(e?.message || '恢复会话失败'), { code: e?.code })
  }

  const agentFor = (chat, turnToken?, assertMemoryCurrent?) =>
    personaScope.run(pnow(), () =>
      openHarnessSession(dsh, () => agentForPersona(chat, turnToken, assertMemoryCurrent)),
    )

  async function agentForPersona(chat, turnToken?, assertMemoryCurrent?) {
    checkTurn(chat.chatId, turnToken)
    const selected = targetModel(chat)
    await requireModel(dsh, chat.modelOverride || selected)
    assertActive()
    checkTurn(chat.chatId, turnToken)
    const failure = sessionFailure(chat.chatId)
    if (failure && Date.now() < failure.until) throw backoffError(chat.chatId, failure)
    const cfg = getConfig()

    const level =
      chat.kind === 'system'
        ? chat.level || (chat.noTools ? 'chat' : 'social')
        : levelFor(cfg, chat)

    const preset = presetForChat(chat, level)
    const entry = map().chats[chat.chatId]

    const mode = cfg.debug ? 'debug' : 'live'
    const account = accountFor(chat)
    const inboundAccess = chat.kind === 'group' && cfg.inboundAccess
      ? { ...cfg.inboundAccess, privateUsers: [] }
      : cfg.inboundAccess
    const privacy = createHash('sha256')
      .update(privacyScope({ ...cfg, debug: false, inboundAccess }))
      .digest('hex')
    const sameLevel = Boolean(
      entry &&
      entry.privacy === privacy && entry.account?.selfId === account.selfId && sameLogin(entry.account, account) &&
      entry.preset === preset &&
      entry.level === level,
    )
    const prevMode = (entry && entry.mode) || 'live'
    const priorPersona = entry?.personas?.[mode]?.id || entry?.personaId
    const switched = !!entry && (entry.privacy !== privacy || entry.account?.selfId !== account.selfId || priorPersona !== pnow())
    const remembered = sameLevel && !switched
      ? (entry.sessions && entry.sessions[mode]) || (prevMode === mode ? entry.sessionId : '')
      : ''
    const previousPersona = remembered
      ? entry.personas?.[mode] ||
        (entry.personaId && { id: entry.personaId, name: entry.personaName })
      : undefined
    const persona = { id: pnow(), name: selfName(cfg) }
    let sid = remembered || ''
    let agent = null
    if (sid) {
      try {
        agent = await resolveAgent(sid)
      } catch (error) {
        assertActive()
        log.warn(`会话 ${sid.slice(-8)} 恢复不了（${error.message}），换一个新的`)
        sid = ''
      }
      assertActive()
      const reg = dsh.workspaceRegistry || dsh.get('workspaceRegistry')
      if (sid && reg && (reg.archivedSessionIds || []).includes(sid)) {
        let restored = false
        try {
          if (reg.unarchiveSession) {
            await reg.unarchiveSession(sid)
            restored = true
          }
        } catch (error) {
          log.debug(`会话 ${sid.slice(-8)} 解归档失败：${error.message}`)
        }
        if (restored) {
          log.info(`会话 ${sid.slice(-8)} 被归档了，已解归档，继续用这间`)
        } else {
          log.info(`会话 ${sid.slice(-8)} 被归档了，换一个新的`)
          sid = ''
          agent = null
        }
      }
    }
    if (!sid) {
      sid = await createSession(chat, level, turnToken)
      assertActive()
      agent = await resolveAgent(sid)
    }
    assertMemoryCurrent?.()

    if (sid) {
      if (!sameLogin(accountFor(chat), account)) throw new Error('机器人账号已切换，请重新发送')
      updateMap((mm) => {
        const rec = mm.chats[chat.chatId] || {}
        mm.chats[chat.chatId] = {
          ...rec,
          account,
          updatedAt: Date.now(),
          privacy,
          personaId: persona.id,
          personas: { ...(sameLevel && !switched ? rec.personas : {}), [mode]: persona },
          sessionId: sid,
          mode,
          sessions: { ...(sameLevel && !switched ? rec.sessions : {}), [mode]: sid },
          preset,
          level,
          title: rec.title || titleFor(chat),
        }
        rememberSessions(mm, chat.chatId, mm.chats[chat.chatId])
        return true
      })
    }
    assertActive()

    const target = await resolveTarget(chat, selected)
    assertActive()
    assertMemoryCurrent?.()
    const want = keyOf(target)
    const active = want && map().chats[chat.chatId]
    if (active && active.sessionId === sid) {
      applyModel(agent, target)
      if (active.model !== want) {
        const latest = updateMap((state) => {
          const current = state.chats[chat.chatId]
          if (current?.sessionId !== sid || current.model === want) return false
          current.model = want
          return true
        })
        if (latest.chats[chat.chatId]?.sessionId === sid)
          log.info(`${chat.chatId} 的模型切到 ${want}`)
      }
    }
    store.sessionAccounts.set(sessionKey(sid), account.selfId)
    sessionToChat.set(sessionKey(sid), chat.chatId)
    sessionPersona.set(sessionKey(sid), pnow())
    mount(agent, chat, level)
    sessionFailures.delete(chat.chatId)
    return { agent, sessionId: sid, level, previousPersona, persona, switched: Boolean(switched) }
  }

  const { targetModel, resolveTarget, keyOf, applyModel } = createSessionModels({
    instanceUuid,
    accountFor,
    dsh,
    getConfig,
    availableModels,
    hooks,
    controller,
    log,
  })
  const health = () =>
    [...sessionFailures.keys()]
      .map((chatId) => ({ chatId, ...sessionFailure(chatId) }))
      .filter((row) => row.message)
  const isCreating = (chatId) =>
    ['live', 'debug'].some((mode) => sessionCreating.has(chatId + ':' + mode))
  const dispose = () => {
    sessionFailures.clear()
    sessionCreating.clear()
  }
  return {
    agentFor,
    ensureWorkspace,
    chatCooldown,
    systemSessionCooldown,
    systemChatId,
    backoffError,
    applyModel,
    targetModel,
    health,
    isCreating,
    dispose,
  }
}
