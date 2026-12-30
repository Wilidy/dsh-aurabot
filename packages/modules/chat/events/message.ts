import { linkReceipt, recordStep } from '../../../../src/core/message/receipt.ts'
export { directDrawingRequest } from './queue-message.ts'
import { queueIncomingMessage } from './queue-message.ts'
import { recallNotice } from './notices.ts'
import { createGroupReply } from './group-reply.ts'
import { captureTarget } from '../../../../src/core/bot/target-scope.ts'
import { isSandboxBot } from '../../../../src/core/config/owners.ts'
import { hasFullAccess, permits } from '../../../../src/core/config/permissions.ts'
import { consumeTurnRequest } from '../../../../src/core/pipeline/turn-request.ts'
import { canCollectSticker } from '../../../../src/chat/policy/rules/sticker.ts'
import { chatSettingsScope } from '../context/settings.ts'
import { chatSettingsKey } from '../../../../src/chat/policy/room-settings.ts'
import { mediaLimits } from '../../../../src/core/message/media/limits.ts'
import { boundPersona } from '../../../../src/persona/bindings.ts'
import { personaScope } from '../../../../src/persona/personas.ts'
import { parseInbound } from './parse.ts'
import { checkAllowed, groupResponseMode } from '../../../../src/chat/policy/rules/access.ts'
import { chatMessageOrigin } from '../../../../src/chat/receipts.ts'

export function createIncomingMessages({
  getConfig,
  log,
  isDisposed,
  store,
  activity,
  groups,
  turnGuard,
  policy,
  media,
  conversation,
  enqueue,
}) {
  const { pnow, isBeforeMemoryReset } = store
  const groupReply = createGroupReply({ groups, policy, turnGuard, log, pnow, isDisposed })
  const ingress = new Map<string, Promise<unknown>>()
  const { groupBuf } = groups
  const { isMuted, dislikes, personMeta, random, onActivity, hooks, maybeReact } = policy
  const { faces, stickers, currentMedia, transcribe, imagesOf, animatedNote, quotes } = media
  const { info: quotedInfo, images: quoteImages } = quotes
  const { stats, logChat, refreshFriends, repliedToBot } = conversation

  function onMessage(session, quoteDeleted = false, requested = consumeTurnRequest(session)) {
    const personaId =
      personaScope.getStore() ||
      (session.target ? boundPersona(getConfig(), session.target, session.userId) : '') ||
      pnow()
    const receivedAt = Date.now()
    const run = () =>
      personaScope.run(personaId, () => onPersonaMessage(session, quoteDeleted, receivedAt, requested))
    const scoped = captureTarget(session.target).run
    const dispatch = () => scoped(() =>
      session.target ? chatSettingsScope.run(chatSettingsKey(session.target), run) : run())

    const key = JSON.stringify([session.bot.platform, session.bot.id, session.type, session.channelId])
    const previous = ingress.get(key)
    const current = previous ? previous.then(dispatch, dispatch) : dispatch()
    ingress.set(key, current)
    return current.finally(() => {
      if (ingress.get(key) === current) ingress.delete(key)
    })
  }

  async function onPersonaMessage(session, quoteDeleted: boolean, receivedAt: number, requested: boolean) {
    if (isDisposed()) return
    const account = currentMedia()
    const self = String(session.bot?.selfId || '')
    if (!account || (account.selfId && self && account.selfId !== self)) return
    activity.selfId = self || activity.selfId
    const cfg = getConfig()
    if (!permits(cfg, session.authority ?? 1, 'chat', session?.target, session?.userId)) return recordStep(session, '聊天权限受限')
    const admin = hasFullAccess(session.authority)
    const senderAuthority = Number(session.authority) || 0
    const botSender = !admin && Boolean(policy.isBot?.(session.bot, session.userId) ?? session.author?.isBot)
    const senderRole = session.authority === 5 ? 'owner' : botSender ? 'bot' : senderAuthority >= 4 ? 'admin' : 'member'
    const msg = parseInbound(session, faces.nameOf)
    linkReceipt(session, msg)
    if (msg.userId === activity.selfId || store.excluded?.(msg.chatId, session.deletedId || msg.messageId)) return recordStep(session, '自身或已排除的消息')
    const limits = mediaLimits(cfg.media)
    const incoming = msg.media
    const accepted = new Set(incoming.slice(0, limits.maxImages))
    msg.images = msg.images.filter((seg) => accepted.has(seg))
    msg.stickers = msg.stickers.filter((seg) => accepted.has(seg))
    const now = receivedAt
    const wasCleared = () =>
      currentMedia() !== account || isBeforeMemoryReset(msg.chatId, msg.userId, now)

    if (isDisposed() || wasCleared()) return
    if (session.trigger === 'message-deleted') {
      account.discard?.(msg.chatId, new Set([String(session.deletedId)]))
      if (!cfg.enabled || (msg.kind === 'private' && cfg.chat?.triggers?.private === false) ||
          !checkAllowed(cfg, msg).allowed || isMuted?.(msg.chatId)) return
      const mid = String(session.deletedId)
      const text = recallNotice({
        userId: msg.userId, channelId: msg.channelId,
        operatorId: session.notice?.operatorId, messageId: mid, timestamp: session.timestamp || now,
      })
      const related = conversation.recall(msg, mid, text)
      if (related === true) conversation.outbox?.discardReplies?.(msg.chatId, msg.userId, self)
      await conversation.markRecalled(msg.chatId, mid, self)
      if (related) await logChat(msg.chatId, '系统', text)
      else await conversation.recordNotice(session.notice)
      return
    }
    stats.bump('received')

    const allowed = checkAllowed(cfg, msg)
    if (allowed.allowed && cfg.enabled) {
      if (
        !quoteDeleted &&
        hooks?.attention?.observe(pnow(), msg.chatId, self, msg.userId, msg.messageId, now) === false
      )
        return recordStep(session, '此消息已经处理')
      if (msg.kind === 'private') hooks?.attention?.focus(pnow(), msg.chatId, self, '', admin ? 9 : 6, true)
      account.assets?.remember(msg, session.elements || [], now)
      if (msg.kind === 'private') activity.lastPrivateAt.set(msg.userId, now)
      conversation.noteArrival?.(msg.chatId)
    }
    let groupEntry = null
    if (allowed.allowed && msg.kind === 'group') {
      const buf = groupBuf.get(msg.chatId) || []
      const voiceCfg = cfg.voice
      const entryText = msg.text || (!voiceCfg.asr && msg.records.length ? '[发来一条语音]' : '')
      groupEntry = {
        t: now,
        sentAt: session.timestamp || now,
        body: msg.body,
        uid: msg.userId,
        nick: msg.nickname,
        role: senderRole,
        authority: senderAuthority,
        text: entryText,
        at: msg.mentioned,
        atTargets: msg.atTargets,
        mid: msg.messageId,
        direct: false,
        replyId: msg.replyId,
        quoteRecord: msg.quote,
        ...(quoteDeleted ? { quote: null, quoteDeleted: true } : {}),
        media: incoming.slice(0, limits.maxImages),
        mediaCount: incoming.length,
        mediaOnly:
          incoming.length > 0 &&
          !(session.elements || []).some(
            (el) => el.type === 'text' && String(el.attrs?.content ?? '').trim(),
          ),
        voicePromise: null,
        voiceText: '',
      }
      buf.push(groupEntry)
      while (buf.length > 40) buf.shift()
      groupBuf.set(msg.chatId, buf)
    }

    if (allowed.allowed && !isSandboxBot(session.bot) && msg.stickers.length && canCollectSticker(cfg, { ...msg, authority: senderAuthority })) {
      const stillEligible = () =>
        currentMedia() === account && !wasCleared() &&
        canCollectSticker(getConfig(), { ...msg, authority: policy.currentLevel?.(session.bot, msg.userId) ?? senderAuthority })
      account.stickers.remember(msg.chatId, msg.stickers, msg.messageId)
      for (const sticker of msg.stickers) {
        void stickers
          .collect(sticker, msg.chatId, stillEligible)
          .then((result) => {
            if (!result.ok) log.debug('没收这张表情：', result.reason)
          })
          .catch((error) => log.debug('收藏表情失败', error.message))
      }
    }
    if (!allowed.allowed) {
      recordStep(session, '未通过聊天准入规则')
      log.debug(`忽略 ${msg.chatId}（${allowed.reason}）`)
      return
    }
    // Transcribe at most once, and only after the sender is eligible for the
    // control decision or the ordinary conversation would have requested it.
    let transcript: Promise<string> | undefined
    const transcribeOnce = () => (transcript ??= transcribe(msg))
    const canHear =
      cfg.voice?.asr &&
      msg.records.length &&
      msg.forwardCaption == null &&
      (msg.kind === 'private'
        ? cfg.chat?.triggers?.private !== false
        : groupResponseMode(cfg, msg.groupId, msg) === 'chat')
    // Only words authored by this sender can control work. Forwarded bodies,
    // recalled messages and bot relays never supply a control instruction.
    const decision =
      cfg.enabled &&
      !quoteDeleted &&
      !botSender &&
      session.trigger !== 'poke' &&
      conversation.control?.({
        room: msg.chatId,
        user: msg.userId,
        login: self,
        persona: pnow(),
        mid: msg.messageId,
        text: msg.authoredText,
        quoted: !!msg.replyId,
        addressedElsewhere: msg.atOthers && !msg.mentioned,
        voice: canHear ? transcribeOnce : undefined,
        valid: () =>
          !isDisposed() &&
          !wasCleared() &&
          getConfig().enabled &&
          !store.excluded?.(msg.chatId, msg.messageId) &&
          checkAllowed(getConfig(), msg).allowed,
      })
    if (decision) {
      const result = await decision
      if (isDisposed() || wasCleared()) return
      if (result?.handled) {
        recordStep(session, '由后台任务控制处理')
        await logChat(msg.chatId, msg.nickname, msg.text, msg.userId, { at: now, mid: msg.messageId })
        if (
          result.message &&
          !isMuted?.(msg.chatId) &&
          getConfig().enabled &&
          checkAllowed(getConfig(), msg).allowed
        ) {
          const send = () => conversation.sendText(msg.chatId, result.message)
          if (hooks?.attention) await hooks.attention.speak(pnow(), msg.chatId, self, send)
          else await send()
        }
        return
      }
    }
    await refreshFriends()
    if (isDisposed() || wasCleared()) return

    const quotedBot =
      msg.kind === 'group' && msg.replyId
        ? !quoteDeleted && (await repliedToBot(msg.replyId, msg))
        : false
    if (isDisposed() || wasCleared()) return
    const interaction = msg.kind === 'private' || msg.mentioned || quotedBot ? [msg.userId] : []
    const originId = chatMessageOrigin(msg.chatId, msg.messageId, 'in', activity.selfId)?.originId
    const logIncoming = (text = msg.text) =>
      logChat(msg.chatId, msg.nickname, text, msg.userId, {
        interaction,
        at: now,
        originId,
        images: msg.images,
        mid: msg.messageId,
      })

    const attachments: Record<string, unknown>[] = msg.files.map((f) => ({ ...f }))
    for (const el of session.elements || []) {
      if (el.type === 'voice') attachments.push({ kind: 'voice', name: '语音', element: el })
      if (el.type === 'forward' && !el.children?.length) {
        const id = String(el.attrs.id ?? el.attrs.res_id ?? el.attrs.forward_id ?? '')
        if (id) attachments.push({ kind: 'forward', name: '合并转发', id })
      }
    }
    if (attachments.length) {
      const list = (account.files.get(msg.chatId) || []).concat(
        attachments.map((f) => ({ ...f, messageId: msg.messageId, userId: msg.userId, at: now })),
      )
      account.files.set(msg.chatId, list.slice(-16))
    }

    if (msg.stickers.length || msg.images.length) {
      account.images.remember(
        msg.chatId,
        msg.media
          .filter((element) => msg.images.includes(element) || msg.stickers.includes(element))
          .map((element, index) => ({
            element,
            userId: msg.userId,
            sticker: msg.stickers.includes(element),
            messageId: String(msg.messageId || ''),
            imageIndex: index + 1,
          })),
      )
    }

    if (wasCleared()) return
    if (!getConfig().enabled) {
      recordStep(session, '机器人总开关已关闭')
      log.info(`总开关关着，收到 ${msg.chatId} 的消息但不处理：${msg.text.slice(0, 30)}`)
      return
    }

    const muted = isMuted?.(msg.chatId)
    let pace = policy.chatPace?.(msg.chatId)
    if (
      (muted || pace === 'quiet') &&
      (admin ||
        (msg.mentioned &&
          new Set(
            (groupBuf.get(msg.chatId) || [])
              .filter((row) => row.at && now - row.t < 30000)
              .map((row) => row.uid),
          ).size >= 3))
    ) {
      policy.clearMute?.(msg.chatId)
      pace = undefined
    } else if (muted) {
      recordStep(session, '当前会话已静音')
      log.debug(`${msg.chatId}：主人让她闭嘴中，不回`)
      await logIncoming()
      return
    }
    const dislikeChance = Math.max(0, Math.min(1, Number(cfg.memory?.dislikeSilence ?? 0.85) || 0))
    if (dislikeChance > 0 && !admin && dislikes?.(msg.userId) && random() < dislikeChance) {
      recordStep(session, '关系设置触发静默')
      await logIncoming()
      onActivity?.({
        kind: 'silent',
        chatId: msg.chatId,
        userId: msg.userId,
        text: msg.text,
        nickname: msg.nickname,
      })
      log.debug(`${msg.chatId}：不想搭理，安静看着`)
      return
    }

    if (
      msg.kind === 'group' &&
      groupResponseMode(getConfig(), msg.groupId, msg) === 'chat' &&
      groupEntry &&
      cfg.voice.asr &&
      msg.records.length
    ) {
      groupEntry.voicePromise = transcribeOnce()
        .then((t) => {
          if (t) {
            groupEntry.text = groupEntry.text ? `${groupEntry.text} ${t}` : t
            groupEntry.voiceText = t
          }
          return t
        })
        .catch((error) => {
          log.debug('群语音转写失败：', error.message)
          return ''
        })
    }

    if (hooks?.message) {
      try {
        if (await hooks.message({ ...msg, session, raw: session.raw })) {
          recordStep(session, '已由扩展插件处理')
          if (isDisposed() || wasCleared()) return
          await logIncoming()
          return
        }
      } catch (error) {
        log.warn('扩展模块处理消息出错：', error.message)
      }
    }
    if (isDisposed() || wasCleared()) return

    if (msg.kind === 'group' && groupResponseMode(getConfig(), msg.groupId, msg) !== 'chat') {
      recordStep(session, '该群未开启聊天回复')
      await logIncoming()
      return
    }

    const triggers = cfg.chat?.triggers || {}
    const poke =
      session.trigger === 'poke' ||
      (session.elements?.length && session.elements.every((el) => el.type === 'onebot:poke'))
    if (poke ? triggers.poke !== true : msg.kind === 'private' && triggers.private === false) {
      recordStep(session, poke ? '戳一戳触发已关闭' : '私聊回复已关闭')
      await logIncoming()
      return
    }
    const mode = msg.kind === 'group'
      ? await groupReply({
          cfg, msg, groupEntry, quotedBot, quoteDeleted, account, admin, botSender, pace, poke,
          requested, now, logIncoming, wasCleared,
        })
      : 'must'
    if (!mode || isDisposed() || wasCleared()) return

    if (
      !session.replyTo &&
      (msg.kind === 'private' ||
        (groupEntry?.wake &&
          turnGuard.busyTurns.get(msg.chatId)?.sceneScope === groupEntry.sceneScope)) &&
      !turnGuard.isBusy(msg.chatId)
    )
      conversation.outbox?.discardReplies?.(msg.chatId, msg.userId, self)

    recordStep(session, msg.kind === 'private' ? '私聊触发' : mode === 'must' ? '群聊呼叫' : mode === 'engaged' ? '延续话题' : '群聊插话')
    return queueIncomingMessage({
      msg, maybeReact, cfg, groupEntry, transcribe:transcribeOnce, isDisposed, wasCleared, senderAuthority,
      interaction, logIncoming, conversation, quoteDeleted, quotedInfo, personMeta, senderRole,
      session, now, imagesOf, poke, self, animatedNote, limits, quoteImages, activity, admin,
      onActivity, mode, enqueue,
    })
  }

  return { onMessage }
}
