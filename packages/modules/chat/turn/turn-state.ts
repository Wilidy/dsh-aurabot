import { roomOf, isSharedRoom, sharedRoomId } from '../../../../src/core/bot/room.ts'

import { sessionKey } from '../context/context.ts'
import { levelFor, presetFor, groupResponseMode } from '../../../../src/chat/policy/rules/access.ts'

export interface TurnStateDeps {
  [key: string]: any
}

export function createTurnState(deps: TurnStateDeps) {
  const { getConfig, log, map, assertActive } = deps

  const pending = new Map()
  const busy = new Map()
  const BUSY_MAX_MS = 4 * 60_000
  const RANK = { engaged: 1, interject: 2, must: 3 }
  const busySessions = new Map()
  const busyTurns = new Map()
  const running = new Map()
  function policyLevel(cfg, chatId) {
    const room = roomOf(chatId)
    const direct = room?.kind === 'private'
    return levelFor(cfg, {
      chatId,
      kind: direct ? 'private' : 'group',
      userId: direct ? room.id : '',
      groupId: direct ? '' : room?.id,
    })
  }
  function turnSignature(chatId) {
    const cfg = getConfig()
    const level = policyLevel(cfg, chatId)
    return `${cfg.debug ? 'debug' : 'live'}:${level}:${presetFor(level, cfg)}`
  }
  function isCurrentSession(chatId, key) {
    const cfg = getConfig()
    const cur = map().chats[chatId]
    if (
      !cur ||
      sessionKey(cur.sessionId) !== key ||
      (cur.mode || 'live') !== (cfg.debug ? 'debug' : 'live')
    )
      return false
    if (roomOf(chatId)) {
      const level = policyLevel(cfg, chatId)
      if (cur.level !== level || cur.preset !== presetFor(level, cfg)) return false
    }
    return true
  }
  function groupChatAllowed(chatId) {
    return (
      !isSharedRoom(chatId) ||
      groupResponseMode(getConfig(), sharedRoomId(chatId), { chatId }) === 'chat'
    )
  }
  function checkTurn(chatId, token) {
    assertActive()
    if (
      token &&
      (token.superseded || !groupChatAllowed(chatId) ||
        busyTurns.get(chatId) !== token ||
        token.signature !== turnSignature(chatId))
    ) {
      throw new Error('会话模式已切换，取消旧轮次提交')
    }
  }
  const isBusy = (chatId) => {
    if (!busy.has(chatId)) return false
    const token = busyTurns.get(chatId)
    if (token && token.signature !== turnSignature(chatId)) return false
    const key = busySessions.get(chatId)
    if (key && !isCurrentSession(chatId, key)) return false
    return (key && running.get(chatId) === key) || Date.now() - busy.get(chatId) < BUSY_MAX_MS
  }

  const runningTimers = new Map()
  let releaseExpired: (chatId: string, owner: unknown) => void
  function expireTurn(chatId, token) {
    if (busyTurns.get(chatId) !== token) return
    const key = busySessions.get(chatId) || running.get(chatId)
    if (token) {
      token.superseded = token.interrupted = token.blocked = token.toolsBlocked = true
      token.steering = false
      token.delivery?.abort()
    }
    clearRunning(chatId, key)
    try {
      if (key) deps.onTimeout?.(chatId, key)
    } catch (error) {
      log.warn(chatId + '：清理超时会话失败', error.message)
    } finally {
      releaseExpired?.(chatId, token || key)
    }
  }

  const turnMaxMs = () => {
    const mins = Number(getConfig()?.chat?.turnTimeoutMinutes)
    if (!Number.isFinite(mins)) return 30 * 60_000
    if (mins <= 0) return 0
    return mins * 60_000
  }
  function markRunning(chatId, key?) {
    if (key) {
      running.set(chatId, key)
      deps.onThinking?.(chatId, true)
    }
    const old = runningTimers.get(chatId)
    if (old) {
      clearTimeout(old)
      runningTimers.delete(chatId)
    }
    const limit = turnMaxMs()
    if (!limit) return
    const token = busyTurns.get(chatId)
    const timer = setTimeout(() => {
      if (!key || running.get(chatId) !== key || runningTimers.get(chatId) !== timer) return
      expireTurn(chatId, token)
      log.warn(
        `${chatId}：这一轮超过 ${Math.round(limit / 60000)} 分钟没结束，强制放开（后面的消息不会再被塞进卡住的轮次）`,
      )
    }, limit)
    timer.unref?.()
    runningTimers.set(chatId, timer)
  }
  function clearRunning(chatId, key?) {
    if (key && running.get(chatId) !== key) return
    if (running.delete(chatId)) deps.onThinking?.(chatId, false)
    const timer = runningTimers.get(chatId)
    if (timer) {
      clearTimeout(timer)
      runningTimers.delete(chatId)
    }
  }

  function dispose() {
    for (const entry of pending.values()) clearTimeout(entry.timer)
    for (const timer of runningTimers.values()) clearTimeout(timer)
    pending.clear()
    runningTimers.clear()
    busy.clear()
    busyTurns.clear()
    busySessions.clear()
    for (const chatId of running.keys()) deps.onThinking?.(chatId, false)
    running.clear()
  }

  return {
    dispose,
    pending,
    busy,
    busySessions,
    busyTurns,
    running,
    runningTimers,
    BUSY_MAX_MS,
    RANK,
    turnSignature,
    isCurrentSession,
    groupChatAllowed,
    checkTurn,
    isBusy,
    turnMaxMs,
    expireTurn,
    setTimeoutRelease(fn: typeof releaseExpired) { releaseExpired = fn },
    markRunning,
    clearRunning,
  }
}
