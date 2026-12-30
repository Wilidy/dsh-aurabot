import { originalToolName } from '../../../src/tools/instance.ts'
import { chatPolicy } from '../../../src/core/module/context/chat-policy.ts'
import { isOwnerRoom } from '../../../src/core/config/owners.ts'
import { directDrawingRequest } from './events/message.ts'
import { createSessionBindings } from './session/bindings.ts'
import { targetForAccount } from '../../../src/core/bot/room.ts'
import { describeReplyDifferences } from '../../../src/chat/reply/format/platform.ts'
import { actors, currentInput, participantRank, participants } from './turn/principals.ts'
import { hasFullAccess, fullHost, permits, permitsTool, featureDecision, toolFeature, features } from '../../../src/core/config/permissions.ts'
import { access, directHost, mainTool } from './subagent/policy.ts'
import { sessionKey } from './context/context.ts'

// Share the real definitions with the read-only panel preview. The preview never gets
// an executable function, source message or a live parent session.
export function conversationTools(tasks, library, resolveActor) {
  const { collaborate, inquire } = tasks.coordination.tools(resolveActor)
  const utilities = [collaborate, inquire, library.tool(resolveActor)]
  const task = tasks.tool(() => resolveActor(true))
  return { utilities, task: task.taskMode() ? task : undefined }
}

export function createSessionTools({
  turnState, botOf, turnGuard, services, instance, getConfig, hooks, log, random, outbound,
  cleaningFor, assertActive, isDisposed, buildTools, taskContext, toolsGeneration, promptBlocks,
  contextProviders, sourcesFor, outputSources, outputScope,
}, links) {
  const turnContext = (where) => {
    const chat = where?.chat
    const policy = chatPolicy.getStore() ?? turnState.get(sessionKey(where.sessionId))?.chatPolicy
    const account = botOf()
    const target = targetForAccount(chat?.chatId, account)
    function sourceMessage(id: string) {
      const state = turnState.get(sessionKey(where.sessionId))
      const token = state?.turnToken
      if (
        !target ||
        !token ||
        token.superseded || token.blocked || token.toolsBlocked || token.revoked?.has(id) ||
        state.system ||
        state.directOwner ||
        turnGuard.busyTurns.get(chat.chatId) !== token
      )
        return undefined
      const source = token.sourceMessages?.get(id)
      if (!source) return undefined
      const current = participantRank(services?.('session-authority'), target, source.userId)
      return { ...source, authority: Math.min(source.authority, current) }
    }
    return {
      ...where,
      personaInstance: policy?.personaInstance,
      personaGeneration: policy?.personaGeneration,
      modelInstance: policy?.modelInstance,
      modelGeneration: policy?.modelGeneration,
      personaId: policy?.personaId,
      chatInstance: instance ? 'chat@' + instance : 'chat',
      target,
      selfId: target ? account?.selfId : undefined,
      actors: () => actors(turnState.get(sessionKey(where.sessionId))),
      sourceMessage,
      session: {
        bot: account && { id: account.id, platform: account.platform, selfId: account.selfId },
        get userId() {
          const senders = actors(turnState.get(sessionKey(where.sessionId)))
          return senders.length === 1 ? senders[0] : undefined
        },
        get messageId() {
          return turnState.get(sessionKey(where.sessionId))?.messageId || ''
        },
        sourceMessage,
        taskSource() {
          const state = turnState.get(sessionKey(where.sessionId))
          if (!state?.taskSourceId || state.turnToken?.revoked?.size) return
          return sourceMessage(state.taskSourceId)
        },
        get privateOwner() {
          return target?.type === 'private' && this.userId === target.id && isOwnerRoom(getConfig(), chat.chatId)
        },
        get separateTasks() {
          return this.platformTurn && getConfig().separateTasks === true
        },
        get desktopShell() {
          const key = sessionKey(where.sessionId)
          const state = turnState.get(key)
          if (!state?.directOwner || state.system || state.turnToken || state.stagedInputs?.size ||
              participants(state).length || target?.type !== 'private' || chat.noTools || mounted.get(key)?.chat.noTools ||
              !turnGuard.isCurrentSession(chat.chatId, key)) return false
          const cfg = getConfig()
          return cfg.enabled && cfg.ownerLevel === 'full' && fullHost(cfg) &&
            permits(cfg, 5, 'chat') && permits(cfg, 5, 'tools') && isOwnerRoom(cfg, chat.chatId) &&
            hasFullAccess(participantRank(services?.('session-authority'), target, target.id))
        },
        get platformTurn() {
          const state = turnState.get(sessionKey(where.sessionId))
          return Boolean(state?.turnToken && !state.directOwner && !state.system)
        },
        // Stable across tool reloads and supplements, without exposing the mutable turn token.
        get toolRound() {
          const state = turnState.get(sessionKey(where.sessionId))
          return this.platformTurn && currentInput(state) ? state.toolRound : undefined
        },
        get permissionTarget() { return target },
        get participantIds() { return participants(turnState.get(sessionKey(where.sessionId))) },
        get drawingUserId() { return turnState.get(sessionKey(where.sessionId))?.directRequester?.uid },
        get drawingAuthority() {
          const state = turnState.get(sessionKey(where.sessionId))
          const requester = state?.directRequester
          if (!requester || !actors(state).includes(requester.uid)) return
          const source = sourceMessage(requester.mid)
          if (source?.userId !== requester.uid) return
          if (this.participantRanks.length > 1 && !directDrawingRequest.test(source.text.trim())) return
          return source.authority
        },
        get participantRanks() {
          const state = turnState.get(sessionKey(where.sessionId))
          const senders = participants(state)
          if (!target || !senders.length) return []
          const directory = services?.('session-authority')
          return senders.map(userId => participantRank(directory, target, userId))
        },
        get authority() {
          const ranks = this.participantRanks
          return ranks.length ? Math.min(...ranks) : 0
        },
      },
    }
  }
  const turnHooks = hooks?.prompt
    ? { ...hooks, prompt: (content, info) => hooks.prompt(content, turnContext(info)) }
    : hooks
  function checkChatTool(sessionId, name: string) {
    const key = sessionKey(sessionId)
    const room = links.chatOfSession(key)
    if (!room) return '会话已失效。'
    if (room.startsWith('system:')) return
    const state = turnState.get(key)
    const session = turnContext({ sessionId, chat: { chatId: room } }).session
    const cfg = getConfig()
    const token = state?.turnToken
    if (token?.blocked || token?.superseded || token?.toolsBlocked) return '本轮请求已结束。'
    if (token?.review) {
      const task = links.tasks.review(state.turnToken.review)
      return name === 'aura-tool-task' && task?.state !== 'refused' && task?.room === room && task.sid === key && links.tasks.eligible(task)
        ? undefined : '只能验收本轮获准的任务。'
    }
    if (!currentInput(state)) return '本轮没有可核验的请求者，只能回复。'
    if (!mainTool(name, session, directHost(cfg, room, session)))
      return '本轮未开放此工具，请核对请求者、会话权限和当前工具列表。'
    name = originalToolName(name)
    const tool = name.startsWith('aura-tool-') ? name.slice('aura-tool-'.length) : name
    const ranks = session.participantRanks
    if (state.directOwner) ranks.push(5)
    // Loading schemas never executes a plugin. The live loader already filters each action.
    if (tool === 'load_tools' && cfg.enabled && ranks.length) return
    const requester = tool === 'draw_image' ? session.drawingAuthority : undefined
    if (!cfg.enabled || !ranks.length) return '本轮请求者没有此操作权限或权限已变更。'
    const ids = session.participantIds
    const subjects = requester != null ? [{rank:requester, id:session.drawingUserId}] :
      ranks.map((rank, i) => ({rank, id:ids[i]}))
    for (const { rank, id } of subjects) {
      if (permitsTool(cfg, rank, tool, session.permissionTarget, id)) continue
      const key = toolFeature(tool)
      const reason = featureDecision(cfg, rank, key, session.permissionTarget, id)
      return '本轮请求者没有此操作权限或权限已变更。' + features[key] + '未通过' + reason.source + '。'
    }
  }
  const bindings = createSessionBindings({
    checkChatTool,
    sessionFor: (sessionId, chat) => turnContext({ sessionId, chat }).session,
    canDelegate(sid, chat) {
      const state = turnState.get(sid)
      if (!currentInput(state) || !state.turnToken ||
          state.turnToken.review || turnGuard.busyTurns.get(chat.chatId) !== state.turnToken) return false
      const ids = participants(state)
      const session = turnContext({ sessionId: sid, chat }).session
      return ids.length === 1 && directHost(getConfig(), chat.chatId, session) &&
        access(getConfig(), chat.chatId, ids[0], session.authority) === 'host'
    },
    log,
    getConfig,
    random,
    outbound,
    cleaningFor,
    assertActive,
    buildTools: (where) => {
      const sid = sessionKey(where.sessionId)
      const turn = turnState.get(sid)?.toolRound
      const current = () => !isDisposed() && turnState.get(sid)?.toolRound === turn &&
        !turnState.get(sid)?.turnToken?.superseded &&
        !turnState.get(sid)?.turnToken?.blocked &&
        !turnState.get(sid)?.turnToken?.toolsBlocked
      const context = turnContext(where)
      const build = () => buildTools?.(context, turn ? {
        turn, current, refresh: () => links.refreshChatTools(sid),
        allowTool: where.chat.kind !== 'system' ? name => {
          const cfg = getConfig()
          return mainTool(name, context.session, directHost(cfg, where.chat.chatId, context.session))
        } : undefined,
      } : undefined) || []
      if (where.chat.kind !== 'system') {
        const resolveActor = (forTask = false) => {
          const unavailable = (reason: string) => {
            if (forTask) throw Error(reason)
            return undefined
          }
          const room = where.chat.chatId
          const token = turnState.get(sid)?.turnToken
          const parent = mounted.get(sid)?.agent
          if (!turn || !token) return unavailable('本轮没有可核验的平台请求，不能委派，请由发起人在聊天里直接提出要求。')
          if (!parent || !current() || turnGuard.busyTurns.get(room) !== token || !turnGuard.isCurrentSession(room, sid))
            return unavailable('本轮请求已撤回、被替换或会话已变化，不能操作任务。')
          if (token.review) {
            const task = links.tasks.review(token.review)
            if (task?.sid === sid && task.room === room)
              return { room, sid, parent, user: task.user, rank: task.rank, review: token.review, route: task.route }
            return
          }
          const user = context.session.userId
          if (!user) return unavailable('本轮无法确认唯一发起人，请由一位用户单独发送任务要求。')
          const source = context.sourceMessage(context.session.messageId) ||
            (forTask && context.session.taskSource())
          if (!source || source.userId !== user) return unavailable('本轮无法核验消息来源，请发起人单独发送任务要求。')
          const rank = Math.min(context.session.authority, source.authority)
          if (!Number.isInteger(rank) || rank < 0) return unavailable('无法核实发起人的权限等级。')
          return {
            room,
            sid,
            parent,
            user,
            rank,
            token,
            source,
            route: forTask ? taskContext?.(room, user)?.route : undefined,
          }
        }
        const review = turnState.get(sid)?.turnToken?.review
        if (review) {
          if (links.tasks.review(review)?.state === 'refused') return []
          return [links.tasks.tool(() => resolveActor(true))]
        }
        const { utilities, task } = conversationTools(links.tasks, links.library, resolveActor)
        Object.assign(context, { chatUtilities: utilities })
        return task ? [...build(), task] : build()
      }
      return build()
    },
    hooks: turnHooks,
    botSelfId: () => botOf()?.selfId,
    replyDifferencesFor(chatId) {
      const bot = botOf()
      const target = targetForAccount(chatId, bot)
      return target ? describeReplyDifferences(bot, target.type) : ''
    },
    toolsGeneration,
    turnState,
    turnGuard,
    isDisposed,
    promptBlocks: (kind) => promptBlocks(kind).map(({ name, read }) => ({
      name,
      read: (where) => read(turnContext(where)),
    })),
    contextProviders: (contextProviders || []).map(
      (provider) => (where) => provider(turnContext(where)),
    ),
    sourcesFor,
    outputSources,
    outputScope,
  })
  const {
    mount,
    remountAll,
    mounted,
    applyGroupGate,
    clearSlowNotices,
    slowNoticeSent,
    dispose: disposeMounts,
  } = bindings

  return {
    mount, mounted, applyGroupGate, bindings, turnHooks, slowNoticeSent, clearSlowNotices,
    disposeMounts, remountAll, checkChatTool, turnContext,
  }
}
