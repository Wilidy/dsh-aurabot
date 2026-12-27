import { createTurnDelivery } from './turn-delivery.ts'
import { captureTarget } from '../../../../src/core/bot/target-scope.ts'
import { withReplyActors } from '../../../../src/core/module/context/execution.ts'
import { targetOfRoom } from '../../../../src/core/bot/room.ts'

type SendOptions = Record<string, any>
type DeliverOptions = SendOptions

export interface DeliverDeps {
  [key: string]: any
}

export function createDeliver(deps: DeliverDeps) {
  const {
    getConfig,
    log,
    hooks,
    stickers,
    groupRefs,
    groupSaid,
    scenes,
    saidElsewhere,
    askModel,
    outputScope,
    outputSources,
    currentPromptSources,
    groupChatAllowed,
    cleaningFor,
    random,
    mood,
    silenceTurn,
    guardOutgoing,
    parseReply,
    hasSuspectTagShape,
    tidyPunctuation,
    cleanOutboundSegments,
    itemsToLine,
    bubbleDelay,
    pause,
    sendText,
    sendVoice,
    sendSticker,
    localImageBlocked,
    sendImage,
    sendFile,
    sendReplyElements,
    logChat,
    onActivity,
    noteTurnActivity,
    isDisposed,
  } = deps

  const acpAskedAt = new Map()

  const ACP_ASK_COOLDOWN_MS = 5000

  function acpSolidChars(s) {
    return String(s || '')
      .replace(/<[^<>]*>/g, '')
      .replace(/"[^"]*"/g, '')
      .replace(/[\s\p{P}\p{S}]/gu, '')
  }

  function looksClean(before, after) {
    const a = String(after || '').trim()
    if (!a) return false
    if (hasSuspectTagShape(a)) return false
    const want = acpSolidChars(before)
    if (!want) return true
    const got = acpSolidChars(a)
    if (!got) return false

    let hit = 0
    const pool = new Map()
    for (const ch of want) pool.set(ch, (pool.get(ch) || 0) + 1)
    for (const ch of got) {
      const left = pool.get(ch) || 0
      if (left > 0) {
        hit++
        pool.set(ch, left - 1)
      }
    }
    return hit / want.length >= 0.6
  }

  async function acpModelFallback(chatId, text, cfg, beforeClean = text) {
    const conf = cfg.chat.acpSanitize
    const limit = Math.max(100, Number(conf.modelMaxChars) || 800)
    if (String(beforeClean).length > limit) return text
    if (typeof askModel !== 'function') return text

    const now = Date.now()
    if (now - (acpAskedAt.get(chatId) || 0) < ACP_ASK_COOLDOWN_MS) return text
    acpAskedAt.set(chatId, now)
    if (acpAskedAt.size > 200) acpAskedAt.clear()
    const timeoutMs = Math.max(500, Number(conf.modelTimeoutMs) || 4000)
    let timer
    try {
      const call = Promise.resolve(
        askModel({
          cfg,
          module: 'acp-sanitize',
          usageTask: '回复净化',
          usageContext: { target: targetOfRoom(chatId) },
          maxTokens: 400,
          temperature: 0,
          system:
            '你是文本净化器。用户会给你一段聊天回复，其中可能混入了传输协议标签（形如 <acp tokens="86" type="text" time="…">m01990</acp>）' +
            '或它们的残片（="text" time="…">>、6-11-22 17:26:55">）。\n' +
            '把这类标签、属性串、编号全部删掉，**其余内容一个字都不要改**：不改语气、不改措辞、不增删语义、不解释。\n' +
            '删完如果什么都不剩，只输出 /。只输出净化后的正文本身。',
          text: String(beforeClean),
        }),
      )
      call.catch(() => {})
      const out = await Promise.race([
        call,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), timeoutMs)
        }),
      ])
      if (out === null || out === undefined) {
        log.debug(`${chatId}：ACP 模型兜底超时，用正则结果`)
        return text
      }
      const cleaned = String(out).trim()

      if (cleaned === '/' || cleaned === '[沉默]' || !looksClean(text, cleaned)) {
        log.debug(`${chatId}：ACP 模型兜底结果不合格，用正则结果`)
        return text
      }
      log.info(`${chatId}：ACP 模型兜底生效`)
      return cleaned
    } catch (error) {
      log.debug(`${chatId}：ACP 模型兜底出错，用正则结果：`, error && error.message)
      return text
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  function joinSpoken(parts) {
    const list = (parts || []).map((v) => String(v || '').trim()).filter(Boolean)
    if (list.length <= 1) return list[0] || ''

    return tidyPunctuation(list.join('，'))
  }

  const { deliverTurn } = createTurnDelivery({
    deps, isDisposed, getConfig, onActivity, silenceTurn, cleaningFor, hooks, log, outputScope,
    hasSuspectTagShape, acpModelFallback, guardOutgoing, parseReply, scenes, random, mood,
    joinSpoken, stickers, itemsToLine, tidyPunctuation, cleanOutboundSegments, groupRefs,
    sendReplyElements, sendText, sendVoice, pause, sendSticker, sendFile, localImageBlocked,
    sendImage, bubbleDelay, groupSaid, logChat, saidElsewhere, noteTurnActivity,
  })
  let outboundEngineResolver = null

  function setOutboundEngineResolver(fn) {
    outboundEngineResolver = typeof fn === 'function' ? fn : null
    return outboundEngineResolver !== null
  }

  function resolveEnginePolicy(spec) {
    if (!spec) return null
    if (typeof spec === 'object') return typeof spec.reserve === 'function' ? spec : null
    if (typeof spec !== 'string' || !outboundEngineResolver) return null
    try {
      const p = outboundEngineResolver(spec)
      return p && typeof p.reserve === 'function' ? p : null
    } catch (error) {
      log.warn('解析引擎策略源出错，这条按未指定策略直发：', error && error.message)
      return null
    }
  }

  function deliver(chatId, text, opts: DeliverOptions = {}) {
    const run = () => captureTarget(chatId).run(() => deliverScoped(chatId, text, opts))
    const target = targetOfRoom(chatId)
    if (!target) return run()
    const { platform, botId, type, id: channelId } = target
    const users = opts.sourceUserIds?.length ? opts.sourceUserIds
      : [opts.sourceUserId || (type === 'private' ? channelId : '')].filter(Boolean)
    return withReplyActors(target, users, userId => deps.authorityOf?.(
      { platform, botId }, { type, channelId, userId },
    ), run, opts.replyToken?.guildId)
  }

  function deliverScoped(chatId, text, opts: DeliverOptions) {
    if (opts.replyToken?.superseded || (opts.incomingReply && !groupChatAllowed(chatId)))
      return Promise.resolve({ silent: true })
    const active = currentPromptSources()
    const current = active || outputSources.get(chatId)
    const sources = current && {
      ...current,
      system: new Map(current.system),
      memory: [...current.memory],
    }
    return outputScope.run(
      {
        chatId,
        sources,
        incomingReply: Boolean(opts.incomingReply),
        replyToken: opts.replyToken,
        sent: 0,
        bubbles: [],
        messageIds: [],
        receipts: [],
        sentTypes: new Set(),
        queuedTypes: new Set(),
        blocked: false,
        allowPromptEcho: false,
      },
      () => deliverWithEnginePolicy(chatId, text, opts),
    )
  }

  async function deliverWithEnginePolicy(chatId, text, opts) {
    const policy = resolveEnginePolicy(opts.enginePolicy)
    if (!policy) return deliverTurn(chatId, text, opts)
    let reserved
    try {
      reserved = policy.reserve({
        to: chatId,
        sourceModule: opts.enginePolicyName || '',
        itemId: opts.itemId || '',
        at: Date.now(),
      })
    } catch (error) {
      log.warn('引擎策略源 reserve 抛错，这一轮不发：', error && error.message)
      reserved = { ok: false, reason: 'error' }
    }
    if (!reserved || reserved.ok !== true || !reserved.reserveId) {
      log.info(
        `${chatId}：引擎策略源没有放行（${(reserved && reserved.reason) || 'unknown'}），这一轮不发`,
      )
      return undefined
    }
    const reserveId = String(reserved.reserveId)
    let outcome = 'failed'
    try {
      const r = await deliverTurn(chatId, text, opts)

      outcome = (outputScope.getStore()?.sent || 0) > 0 ? 'sent' : 'failed'
      return r
    } catch (error) {
      outcome = 'uncertain'
      throw error
    } finally {
      try {
        if (typeof policy.commit === 'function') policy.commit(reserveId, { outcome })
      } catch (error) {
        log.warn(`引擎策略源 commit 失败（${outcome}）：`, error && error.message)
      }
    }
  }

  return {
    deliver,
    deliverWithEnginePolicy,
    deliverTurn,
    setOutboundEngineResolver,
    resolveEnginePolicy,
  }
}
