import { createHash, randomUUID } from 'node:crypto'
import { makeSendError } from '../../gateway/errors.js'
import { townBase } from '../../modules/town-fish/connection.js'
import { createActorChatClient, wuduActorAccount } from './actor-chat.js'
import { createPrivateBridge } from './private-bridge.js'

const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const platform = 'wudu'
const capabilities = {
  image: false, sticker: false, voice: false, video: false, file: false, maxFileBytes: 0,
  quoteReply: false, mention: false, mentionAll: false, poke: false, typing: false, recall: false, card: false,
  listenAllInGroup: false, proactive: 'limited', replyWindowMs: 0, repliesPerMessage: 0,
  history: false, memberList: false, forwardExpand: false,
}
const connectionStates = {
  connecting: 'connecting', online: 'connected', reconnecting: 'disconnected', blocked: 'disconnected', stopped: 'stopped',
}

// 账号仅对应一个镇服及角色对。凭据轮换保持同一身份，撤销后重新授权产生新账号。
export function wuduAccount(binding, actorId = binding.peerActorId) {
  const namespace = hash([townBase(binding.baseUrl), binding.serverId, binding.bindingId, binding.actorId, binding.peerActorId])
  return `${namespace.slice(0, 32)}-${actorId}`
}

function inbound({ binding, key, message }) {
  const account = wuduAccount(binding)
  const at = typeof message.ts === 'number' ? message.ts : Date.parse(message.ts)
  return {
    chat: { kind: 'private', id: account },
    sender: { account, name: `actor#${binding.peerActorId}`, role: '' },
    messageId: key, at: Number.isFinite(at) ? at : Date.now(), mentionedMe: false,
    parts: [{ type: 'text', text: message.content }],
    raw: { conversationSeq: message.conversationSeq, messageId: message.messageId },
  }
}

function outbound(parts) {
  if (!Array.isArray(parts) || parts.some(part => part?.type !== 'text' || typeof part.text !== 'string')) {
    throw makeSendError('not-sent', 'text-only', platform)
  }
  const text = parts.map(part => part.text).join('').trim()
  if (!text) throw makeSendError('not-sent', 'nothing-to-send', platform)
  if (text.length <= 512) return text
  return text.slice(0, 511).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…'
}

export function createWuduAdapter({
  getBinding,
  isCurrent,
  createBridge = createPrivateBridge,
  getActorChat,
  isActorChatCurrent,
  createActorChat = createActorChatClient,
  onScopeChange,
} = {}) {
  let live
  const proactiveKeys = new WeakMap()

  function current(run) {
    if (!run || run.mode === 'actor-chat' || run !== live || isCurrent?.(run.binding) !== true) return false
    const config = getBinding?.()
    return config?.token === run.token && config?.binding &&
      Object.keys(run.binding).every(k => k === 'baseUrl'
        ? townBase(config.binding.baseUrl) === townBase(run.binding.baseUrl)
        : config.binding[k] === run.binding[k])
  }

  function actorCurrent(run, scopeOverride) {
    if (!run || run.mode !== 'actor-chat' || run !== live) return false
    const targetScope = scopeOverride || run.scope
    if (typeof isActorChatCurrent === 'function') return isActorChatCurrent(targetScope) === true
    return Boolean(getActorChat?.())
  }

  async function stop() {
    const previous = live
    live = null
    previous?.bridge?.stop()
    previous?.actorClient?.stop()
    previous?.ctx.state('stopped')
  }

  return {
    id: platform,
    name: getActorChat ? '雾都游戏' : '雾都好友私聊',
    contract: 1,
    settings: [],
    caps: () => ({ ...capabilities, listenAllInGroup: Boolean(getActorChat) }),
    async start(ctx) {
      if (ctx.instance !== platform) throw new Error('雾都只支持一个 wudu 实例')
      if (live) await stop()

      const actorCfg = typeof getActorChat === 'function' ? getActorChat() : null
      if (actorCfg) {
        const run = {
          ctx,
          mode: 'actor-chat',
          actorCfg,
          scope: actorCfg.binding ? { ...actorCfg.binding } : null,
          online: false,
          epoch: 0,
        }
        const valid = (nextScope) => actorCurrent(run, nextScope)
        run.actorClient = createActorChat({
          baseUrl: actorCfg.baseUrl,
          credential: actorCfg.credential,
          dataDir: ctx.dataDir(),
          isCurrent: valid,
          onState({ state, code, scope }) {
            if (scope) run.scope = { ...scope }
            run.online = state === 'online'
            run.epoch++
            if (run === live) {
              ctx.state(connectionStates[state] || 'disconnected', code)
              if (state === 'online' && scope) onScopeChange?.(scope)
            }
          },
          onMessage(msg) {
            if (!run.online || !valid()) return
            ctx.emit(msg)
          },
        })
        live = run
        try {
          await run.actorClient.start()
        } catch (error) {
          if (live === run) live = null
          run.actorClient.stop()
          throw error
        }
        return
      }

      const saved = getBinding?.()
      if (!saved?.binding || !saved.token) {
        ctx.state('unconfigured', getActorChat ? '尚未启用雾都游戏聊天接入' : '尚未确认雾都私聊绑定')
        return
      }
      if (typeof ctx.emitVerified !== 'function') throw new Error('缺少可信的私聊接收入口')
      const run = { ctx, mode: 'private-bridge', binding: Object.freeze({ ...saved.binding }), token: saved.token, online: false, epoch: 0 }
      const valid = () => current(run)
      run.bridge = createBridge({
        dataDir: ctx.dataDir(), binding: run.binding, token: run.token, isCurrent: valid,
        onState({ state, code }) {
          run.online = state === 'online'
          run.epoch++
          if (run === live) ctx.state(connectionStates[state] || 'disconnected', code)
        },
        async onMessage(entry) {
          const epoch = run.epoch
          const verified = () => run.online && epoch === run.epoch && valid() === true
          if (!verified()) return 'pending'
          return ctx.emitVerified(inbound(entry), { isCurrent: verified })
        },
      })
      live = run
      try { await run.bridge.start() } catch (error) {
        if (live === run) live = null
        run.bridge.stop()
        throw error
      }
    },
    stop,
    async whoami() {
      if (live?.mode === 'actor-chat') {
        const scope = live.scope
        if (!actorCurrent(live, scope) || !scope?.ns || !scope?.actorId) {
          throw new Error('雾都角色聊天连接已失效')
        }
        return { account: wuduActorAccount(scope.ns, scope.actorId), name: scope.actorName || `actor#${scope.actorId}` }
      }
      if (!current(live)) throw new Error('雾都私聊绑定已失效')
      const { binding } = live
      return { account: wuduAccount(binding, binding.actorId), name: `actor#${binding.actorId}` }
    },
    async send(message = {}, { replyGuard, proactiveGuard } = {}) {
      const run = live
      if (run?.mode === 'actor-chat') {
        if (!run.online || !actorCurrent(run)) throw makeSendError('not-sent', 'offline', platform)
        if (replyGuard && proactiveGuard) throw makeSendError('not-sent', 'bad-send-options', platform)
        if (replyGuard && !message.inResponseTo) throw makeSendError('not-sent', 'bad-send-options', platform)
        if (proactiveGuard && message.inResponseTo) throw makeSendError('not-sent', 'bad-send-options', platform)
        const guard = replyGuard || proactiveGuard
        if (guard && guard() !== true) throw makeSendError('not-sent', 'reply-revoked', platform)
        const content = outbound(message.parts)
        const epoch = run.epoch
        if (!run.online || epoch !== run.epoch || !actorCurrent(run) || (guard && guard() !== true)) {
          throw makeSendError('not-sent', 'reply-revoked', platform)
        }
        return run.actorClient.send({ chat: message.chat, text: content })
      }

      if (!run?.online || !current(run)) throw makeSendError('not-sent', 'offline', platform)
      const account = wuduAccount(run.binding)
      if (message.chat?.kind !== 'private' || message.chat.id !== account) throw makeSendError('not-sent', 'bad-chat', platform)
      const guard = replyGuard || proactiveGuard
      if (typeof guard !== 'function' || Boolean(replyGuard) !== Boolean(message.inResponseTo) || (replyGuard && proactiveGuard)) {
        throw makeSendError('not-sent', 'bad-send-options', platform)
      }
      const epoch = run.epoch
      const sendGuard = () => run.online && epoch === run.epoch && current(run) && guard() === true
      if (!sendGuard()) throw makeSendError('not-sent', 'reply-revoked', platform)
      const content = outbound(message.parts)
      if (proactiveGuard && !proactiveKeys.has(guard)) proactiveKeys.set(guard, randomUUID())
      const turn = message.inResponseTo || proactiveKeys.get(guard)
      const requestId = hash([account, turn, content])
      try {
        const result = await run.bridge.send({ content, requestId }, { sendGuard })
        return { messageId: String(result.messageId) }
      } catch (e) {
        throw makeSendError(e.certainty === 'not-sent' || e.code === 'BRIDGE_NOT_READY' ? 'not-sent' : 'unknown',
          e.code || 'bridge-error', platform)
      }
    },
  }
}
