import { toolSourceFields } from '../../../../src/core/llm/tool-source.ts'
import { permits } from '../../../../src/core/config/permissions.ts'
import { consumeTurnRequest } from '../../../../src/core/pipeline/turn-request.ts'
import { canCollectSticker } from '../../../../src/chat/policy/rules/sticker.ts'
import { chatSettingsScope } from '../context/settings.ts'
import { chatSettingsKey } from '../../../../src/chat/policy/room-settings.ts'
import { mediaLimits } from '../../../../src/core/message/media/limits.ts'
import { boundPersona } from '../../../../src/persona/bindings.ts'
import {
  personaScope,
  sessionGroupPolicy,
  sessionWakeWords,
} from '../../../../src/persona/personas.ts'
import { configForBot } from '../../../../src/core/config/bot-overrides.ts'
import { parseInbound } from './parse.ts'
import {
  checkAllowed,
  shouldObserveGroup,
  groupResponseMode,
} from '../../../../src/chat/policy/rules/access.ts'
import { chatMessageOrigin } from '../../../../src/chat/receipts.ts'
import { policyFor, decideGroupReply } from '../../../../src/chat/policy/rules/group.ts'
import { createGroupScenes } from '../../../../src/chat/policy/rules/group-scene.ts'
import { sleep, type ContentBlock } from '../context/context.ts'
import { promptQuote, textElements } from '../format/prompt-message.ts'
import { wantsVoice } from '../../../../src/chat/reply/index.ts'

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
  const scenes = groups.scenes ?? createGroupScenes()
  const { pnow, isBeforeMemoryReset } = store
  const ingress = new Map<string, Promise<unknown>>()
  const { groupBuf, groupSaid, groupEngaged, groupEngagedRun, groupInterjects, groupMusts } = groups
  const { isMuted, dislikes, personMeta, random, onActivity, hooks, maybeReact, mood } = policy
  const { faces, stickers, currentMedia, transcribe, imagesOf, animatedNote, quotes } = media
  const { info: quotedInfo, images: quoteImages } = quotes
  const { stats, logChat, refreshFriends, repliedToBot } = conversation

  function onMessage(session, quoteDeleted = false) {
    const personaId =
      personaScope.getStore() ||
      (session.target ? boundPersona(getConfig(), session.target, session.userId) : '') ||
      pnow()
    const receivedAt = Date.now()
    const run = () =>
      personaScope.run(personaId, () => onPersonaMessage(session, quoteDeleted, receivedAt))
    const dispatch = () =>
      session.target ? chatSettingsScope.run(chatSettingsKey(session.target), run) : run()

    const key = JSON.stringify([session.bot.platform, session.bot.id, session.type, session.channelId])
    const previous = ingress.get(key)
    const current = previous ? previous.then(dispatch, dispatch) : dispatch()
    ingress.set(key, current)
    return current.finally(() => {
      if (ingress.get(key) === current) ingress.delete(key)
    })
  }

  async function onPersonaMessage(session, quoteDeleted: boolean, receivedAt: number) {
    if (isDisposed()) return
    const account = currentMedia()
    const self = String(session.bot?.selfId || '')
    if (!account || (account.selfId && self && account.selfId !== self)) return
    activity.selfId = self || activity.selfId
    const cfg = getConfig()
    if (!permits(cfg, session.authority ?? 1, 'chat')) return
    const admin = session.authority === 5
    const senderAuthority = Number(session.authority) || 0
    const senderRole = admin ? 'owner' : senderAuthority >= 3 ? 'admin' : 'member'
    const msg = parseInbound(session, faces.nameOf)
    if (msg.userId === activity.selfId) return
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
      if (!cfg.enabled || cfg.chat?.triggers?.private === false || !checkAllowed(cfg, msg).allowed ||
          isMuted?.(msg.chatId)) return
      const text = '【平台事件】' + JSON.stringify({
        type: 'message-deleted', userId: msg.userId, channelId: msg.channelId,
        messageId: session.deletedId, timestamp: session.timestamp || now,
      }) + ' 用户撤回了这条消息。请结合之后的发言调整本轮回复，可以保持沉默。'
      if (turnGuard.busyTurns.get(msg.chatId)?.interruptible !== false)
        conversation.outbox?.discardReplies?.(msg.chatId, msg.userId)
      enqueue(msg, [{ type: 'text', text }], msg.userId, false, 'must')
      await logChat(msg.chatId, '系统', text)
      return
    }
    stats.bump('received')

    const allowed = checkAllowed(cfg, msg)
    if (allowed.allowed && cfg.enabled && msg.kind === 'private') {
      activity.lastPrivateAt.set(msg.userId, now)
      conversation.noteArrival?.(msg.chatId)
    }
    let groupEntry = null
    if (allowed.allowed && msg.kind === 'group') {
      const buf = groupBuf.get(msg.chatId) || []
      const voiceCfg = configForBot(cfg, 'voice', msg.chatId)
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

    if (allowed.allowed && msg.stickers.length && canCollectSticker(cfg, msg)) {
      const stillEligible = () =>
        currentMedia() === account && !wasCleared() && canCollectSticker(getConfig(), msg)
      account.stickers.remember(msg.chatId, msg.stickers)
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
      if (shouldObserveGroup(cfg, msg) && msg.text.trim()) {
        await logChat(msg.chatId, msg.nickname, msg.text, msg.userId, {
          at: now,
          images: msg.images,
          mid: msg.messageId,
        })
      }
      log.debug(`忽略 ${msg.chatId}（${allowed.reason}）`)
      return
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
      log.debug(`${msg.chatId}：主人让她闭嘴中，不回`)
      await logIncoming()
      return
    }
    const dislikeChance = Math.max(0, Math.min(1, Number(cfg.memory?.dislikeSilence ?? 0.85) || 0))
    if (dislikeChance > 0 && !admin && dislikes?.(msg.userId) && random() < dislikeChance) {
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
      configForBot(cfg, 'voice', msg.chatId).asr &&
      msg.records.length
    ) {
      groupEntry.voicePromise = transcribe(msg)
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
      await logIncoming()
      return
    }

    const triggers = cfg.chat?.triggers || {}
    const poke =
      session.trigger === 'poke' ||
      (session.elements?.length && session.elements.every((el) => el.type === 'onebot:poke'))
    if (poke ? triggers.poke !== true : msg.kind === 'private' && triggers.private === false) {
      await logIncoming()
      return
    }
    let mode = 'must'
    if (msg.kind === 'group') {
      const effectiveWakeWords = sessionWakeWords(cfg, session.target, msg.userId)
      const personaGroup = sessionGroupPolicy(cfg, session.target, msg.userId)
      const basePolicy = policyFor(
        { ...cfg.group, ...personaGroup, wakeWords: effectiveWakeWords },
        cfg.group.overrides,
        msg.groupId,
      )

      const pol0 =
        pace === 'quiet'
          ? { ...basePolicy, interjectChance: 0, proactiveEnabled: false, engagedEnabled: false }
          : pace === 'chatty'
            ? {
                ...basePolicy,
                interjectChance: 0.4,
                proactiveEnabled: true,
                engagedEnabled: true,
              }
            : basePolicy
      if (groupEntry?.voicePromise) {
        await Promise.race([groupEntry.voicePromise, sleep(2000)])
        if (groupEntry.voiceText) msg.wakeText += ' ' + groupEntry.voiceText
        if (isDisposed() || wasCleared()) return
      }
      const wake =
        pol0.wakeWords?.some((word) => word && msg.wakeText.includes(word)) &&
        !(pol0.ignoreAtOthers && msg.atOthers && !msg.mentioned)
      const called = msg.mentioned || quotedBot || wake
      const enabledCall =
        (msg.mentioned && triggers.mention !== false) ||
        (quotedBot && triggers.quote !== false) ||
        (wake && triggers.name !== false)
      if (!poke && called && !enabledCall) {
        await logIncoming()
        return
      }
      const pluginCall = consumeTurnRequest(session) && pace !== 'quiet' && !msg.atOthers
      const pol = {
        ...pol0,
        wakeWords: triggers.name === false ? [] : pol0.wakeWords,
        interjectChance: Math.min(1, pol0.interjectChance * mood().chatty),
      }

      const scope = JSON.stringify([
        msg.platform,
        msg.botId,
        personaScope.getStore() || pnow(),
        msg.chatId,
      ])
      const pending = turnGuard.pending.get(msg.chatId)
      const batches = [pending, ...(pending?.following || []), turnGuard.busyTurns.get(msg.chatId)]
      const collecting = batches.filter((batch) => batch?.sceneScope === scope)
      if (quotedBot && msg.replyId && !quoteDeleted)
        groupEntry.verifiedBotQuote = scenes.confirmedQuote(scope, msg.replyId, now)
      const retries = collecting.filter(
        (batch) => batch.retryContent && batch.senders?.has(msg.userId),
      )
      const scene = scenes.observe(scope, {
        retrySceneId: retries.length === 1 ? retries[0].sceneId : undefined,
        mid: msg.messageId,
        uid: msg.userId,
        pendingSceneIds: collecting
          .filter((batch) => batch !== turnGuard.busyTurns.get(msg.chatId))
          .map((batch) => batch.sceneId),
        text: groupEntry.text,
        at: now,
        replyId: quoteDeleted ? '' : msg.replyId,
        atIds: msg.atTargets.map((target) => target.id),
        called: Boolean(enabledCall || poke || pluginCall),
        activeSceneId:
          turnGuard.busyTurns.get(msg.chatId)?.sceneScope === scope
            ? turnGuard.busyTurns.get(msg.chatId).sceneId
            : undefined,
        quotedBot,
        hasImage: msg.images.length > 0,
        mediaOnly: groupEntry.mediaOnly,
      })
      if (scene.duplicate) {
        const entries = groupBuf.get(msg.chatId)
        if (entries?.includes(groupEntry)) entries.splice(entries.indexOf(groupEntry), 1)
        return
      }
      groupEntry.sceneScope = scope
      groupEntry.account = account
      groupEntry.scene = scene
      const recent = (groupBuf.get(msg.chatId) || []).filter(
        (row) => row.sceneScope === scope && now - row.t < pol.activeWindowSec * 1000,
      )
      const continuing = collecting.some((batch) => batch.sceneId === scene.sceneId)
      const decision = decideGroupReply({
        policy: pol,
        scene,
        continuing,
        now,
        hour: new Date(now).getHours(),
        fromOwner: admin,
        engagedRun: groupEngagedRun.get(msg.chatId) || 0,
        joined: now < (groupEngaged.get(msg.chatId) || 0),
        recentCount: recent.length,
        rand: random,
        interjectTimes: [
          ...(groupInterjects.get(msg.chatId) || []),
          ...[pending, ...(pending?.following || [])]
            .filter((batch) => batch?.mode === 'interject')
            .map((batch) => batch.firstAt),
        ],
        botReplyTimes: groupSaid.get(msg.chatId) || [],
        mustTimes: groupMusts.get(msg.chatId) || [],
      })
      if (hooks?.groupDecide) {
        try {
          const next = await hooks.groupDecide(decision, {
            msg,
            policy: pol,
            recentTexts: recent.slice(-6).map((row) => row.text),
            scene,
          })
          if (next && typeof next === 'object') Object.assign(decision, next)
        } catch (error) {
          log.warn('扩展模块改群聊决定出错：', error.message)
        }
      }
      if (isDisposed() || wasCleared()) return
      void maybeReact(msg)
      if (!decision.reply) {
        log.debug(
          `群 ${msg.groupId} 消息 ${msg.messageId}：${scene.kind}（${scene.reason}），${decision.reason}`,
        )
        await logIncoming()
        return
      }
      groupEntry.direct = Boolean(
        msg.messageId &&
          msg.messageId !== '0' &&
          msg.userId &&
          ((msg.mentioned && triggers.mention !== false) ||
            (quotedBot && triggers.quote !== false)),
      )
      groupEntry.wake = Boolean(enabledCall || poke || pluginCall)
      groupEntry.budgetPolicy = pol
      groupEntry.scene = { ...scene, reason: decision.reason }
      mode = decision.mode
      log.info(
        `群 ${msg.groupId} / ${msg.messageId}：${decision.reason}，合批等待 ${scene.waitMs}ms`,
      )
    }

    if (
      !session.replyTo &&
      (msg.kind === 'private' ||
        (groupEntry?.wake &&
          turnGuard.busyTurns.get(msg.chatId)?.sceneScope === groupEntry.sceneScope)) &&
      turnGuard.busyTurns.get(msg.chatId)?.interruptible !== false
    )
      conversation.outbox?.discardReplies?.(msg.chatId, msg.userId)

    if (msg.kind === 'private') void maybeReact(msg)
    let text = msg.text
    const voiceText =
      configForBot(cfg, 'voice', msg.chatId).asr && msg.records.length
        ? groupEntry?.voicePromise
          ? await groupEntry.voicePromise
          : await transcribe(msg)
        : msg.records.length
          ? '[发来一条语音]'
          : ''
    if (isDisposed() || wasCleared()) return
    if (voiceText) text = (text ? text + ' ' : '') + voiceText
    if (voiceText && msg.kind === 'group') {
      if (groupEntry) groupEntry.text = text
    }

    const quoted =
      msg.kind === 'private' && msg.replyId && !quoteDeleted
        ? await quotedInfo(msg.replyId, msg)
        : null
    if (isDisposed() || wasCleared()) return

    const meta =
      msg.kind === 'private' && typeof personMeta === 'function' ? personMeta(msg.userId) : null
    const affinityAttr =
      meta && typeof meta.affinity === 'number'
        ? `${meta.affinity}${meta.affinityLabel ? '/' + meta.affinityLabel : ''}`
        : ''
    const privateMessage =
      msg.kind === 'private'
        ? {
            row: {
              mid: msg.messageId,
              uid: msg.userId,
              nick: msg.nickname,
              alias: meta?.alias || '',
              role: senderRole,
              authority: senderAuthority,
              affinity: affinityAttr,
              t: session.timestamp || now,
            },
            body: [...msg.body, ...textElements(voiceText || '')],
            quote: msg.replyId && !quoteDeleted ? promptQuote(msg.replyId, quoted) : undefined,
          }
        : undefined
    const content: ContentBlock[] = []

    const imgs = msg.kind === 'private' ? await imagesOf(msg) : []
    if (isDisposed() || wasCleared()) return
    const turnNotes: string[] = poke
      ? ['【平台事件】' + JSON.stringify({
          type: 'poke', userId: msg.userId, targetId: session.pokeTarget || self,
          channelId: msg.channelId, timestamp: session.timestamp || now,
        })]
      : []
    if (imgs.length) {
      for (let i = 0; i < imgs.length; i++) {
        content.push({
          type: 'image',
          data: imgs[i].data,
          mediaType: imgs[i].mediaType,
          name: imgs[i].name || `qq-${msg.userId}-${msg.messageId}-${i + 1}`,
        })
      }
      const note = animatedNote(imgs)
      if (note) turnNotes.push(note)
    }

    if (
      quoted?.ok &&
      (quoted.images.length || quoted.stickers.length) &&
      imgs.length < limits.maxImages
    ) {
      const qImgs = await quoteImages(quoted, Math.min(2, limits.maxImages - imgs.length))
      for (const c of qImgs) content.push(c)
    }
    if (isDisposed() || wasCleared()) return
    await logIncoming(text)
    activity.lastChatAt = now
    if (msg.kind === 'private' && admin) activity.lastOwnerChatAt = now
    if (msg.kind === 'private') activity.lastPrivateAt.set(msg.userId, now)
    onActivity?.({
      kind: 'in',
      chatId: msg.chatId,
      userId: msg.userId,
      nickname: msg.nickname,
      text,
      direct: msg.kind === 'private' || msg.mentioned || mode === 'must',
      owner: admin,
    })

    enqueue(
      {
        chatId: msg.chatId,
        kind: msg.kind,
        userId: msg.userId,
        groupId: msg.groupId,
        nickname: msg.nickname,
        ...(session.replyTo && { replyTo: session.replyTo }),
      },
      content,
      msg.userId,
      wantsVoice(msg.text),
      mode,
      {
        messageId: msg.messageId,
        userText: text,
        source: {
          userId: msg.userId,
          authority: senderAuthority,
          ...toolSourceFields(session.elements || [], session.bot?.selfId),
          ...(msg.replyId && !quoteDeleted && { replyId: msg.replyId }),
          ...(groupEntry?.verifiedBotQuote && { verifiedBotQuote: groupEntry.verifiedBotQuote }),
        },
        forwardCaption: msg.forwardCaption,
        groupEntry,
        privateMessage,
        turnNotes,
      },
    )
  }

  return { onMessage }
}
