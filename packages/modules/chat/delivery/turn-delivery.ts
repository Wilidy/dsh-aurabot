import { recordStep } from '../../../../src/core/message/receipt.ts'
import { stripGlimpses } from '../../../../src/chat/reply/format/glimpse.ts'
import { reviewCategories } from '../../../../src/core/bot/review.ts'
import { isSharedRoom, roomOf, targetOfRoom } from '../../../../src/core/bot/room.ts'
import { isOwnerRoom } from '../../../../src/core/config/owners.ts'
import { permits } from '../../../../src/core/config/permissions.ts'
import { externalMedia } from './outbound.ts'
import { cleanOutboundText, stripMoodTags, stripAffinityTags, parseMoodTag } from '../../../../src/chat/reply/index.ts'
import { preserveReplyStickers } from '../../../../src/chat/policy/rules/sticker.ts'
import { replyMessageFrames } from '../../../../src/chat/reply/format/messages.ts'
import { failStore } from '../context/context.ts'

function sceneTrailer(raw: string) {
  const end = raw.toLowerCase().lastIndexOf('</message>')
  if (end < 0) return ''
  const trailer = raw.slice(end + '</message>'.length)
  return stripAffinityTags(stripMoodTags(trailer)).replace(/⟦\/REPLY⟧\s*$/i, '').trim()
}

function requestedFollowup(trailer: string, participants: Set<string>) {
  const tag = trailer.match(/^<await-reply\b[^<>]*\/>$/i)?.[0]
  const uid = tag?.match(/\buser=["']([^"'<>]+)["']/i)?.[1]
  const kind = tag?.match(/\bkind=["'](image|message)["']/i)?.[1]
  if (uid && participants.has(uid) && (kind === 'image' || kind === 'message'))
    return { uid, kind } as const
}
type DeliverTurnOptions = Record<string, any>

export function createTurnDelivery({
  deps, isDisposed, getConfig, onActivity, silenceTurn, cleaningFor, hooks, log, outputScope,
  hasSuspectTagShape, acpModelFallback, guardOutgoing, parseReply, scenes, random, mood,
  joinSpoken, stickers, itemsToLine, tidyPunctuation, cleanOutboundSegments, groupRefs,
  sendReplyElements, sendText, sendVoice, pause, sendSticker, sendFile, localImageBlocked,
  sendImage, bubbleDelay, groupSaid, logChat, saidElsewhere, noteTurnActivity,
}) {
  async function deliverTurn(chatId, text, opts: DeliverTurnOptions = {}) {
    const deliveryKey = deps.deliveryKey?.(chatId) ?? chatId
    if (isDisposed()) return
    const cfg = getConfig()
    const rawReply = String(opts.rawReply ?? text ?? '')
    const allowLocal = !opts.modelReply || (isOwnerRoom(cfg, chatId) &&
      cfg.ownerLevel === 'full' && permits(cfg, 5, 'localSend'))
    const token = opts.replyToken
    const trailer = token?.sceneScope ? sceneTrailer(stripGlimpses(rawReply)) : ''
    const endScene =
      opts.modelReply &&
      !opts.interim &&
      !opts.simulate &&
      !token?.superseded &&
      token?.sceneScope &&
      /^<end-dialogue\s*\/>$/i.test(trailer)
    if (opts.modelReply) {
      text = replyMessageFrames(stripGlimpses(text))
      if (!text) {
        if (!opts.interim) recordStep(token, '没有可发送的消息元素')
        if (parseMoodTag(rawReply)) onActivity?.({ kind: 'mood', chatId, rawReply })
        return opts.interim ? { silent: true } : silenceTurn(chatId)
      }
    }
    text = cleanOutboundText(
      stripAffinityTags(stripMoodTags(text)),
      cleaningFor(chatId),
    )
    let replyChanged = false
    if (text.trim() && hooks?.reply) {
      try {
        const next = await hooks.reply(text, { chatId, userText: opts.userText || '' })
        if (next === null) {
          recordStep(token, '回复被扩展插件拦截')
          return log.info(`${chatId}：扩展模块拦下了这次回复`)
        }
        if (typeof next === 'string' && next !== text) {
          replyChanged = true
          text = next
        }
      } catch (error) {
        log.warn('扩展模块改写回复出错：', error.message)
      }
    }
    if (isDisposed()) return

    const beforeClean = text
    const cleaning = cleaningFor(chatId)
    text = cleanOutboundText(text, {
      ...cleaning,
      onPromptDecision: (allow) => {
        outputScope.getStore().allowPromptEcho = allow
      },
    })

    if (
      cfg.chat?.acpSanitize?.modelFallback === true &&
      beforeClean.trim() &&
      hasSuspectTagShape(beforeClean)
    ) {
      text = await acpModelFallback(chatId, text, cfg, beforeClean)
    }

    if (opts.modelReply) text = replyMessageFrames(text)
    if (cfg.chat?.thinkingGuard?.enabled !== false) {
      const guarded = guardOutgoing(text, {
        framed: Boolean(opts.modelReply),
        replyElements: cleaning.replyElements,
        source: opts.interim ? 'interim' : 'message',
      })
      if (!guarded.ok) {
        recordStep(token, '输出保护拦截')
        log.info(
          `${chatId}：这条没发出去（${guarded.reason}）：${String(text || '')
            .replace(/\s+/g, ' ')
            .slice(0, 80)}`,
        )
        if (!opts.interim) silenceTurn(chatId)
        return
      }
      text = guarded.text
    }
    const r = parseReply(text, {
      ...cleaningFor(chatId),
      voice: opts.voice === true,
      modelReply: opts.modelReply,
    })
    if (r.silent) {
      recordStep(token, '回复标记为沉默')
      if (endScene) scenes?.close(token.sceneScope, token.sceneId)
      return silenceTurn(chatId)
    }
    let items = r.items

    const interim = Boolean(opts.interim)

    let stickerAllowed,
      stickersFiltered = false
    const allowReplySticker = () =>
      (stickerAllowed ??= random() < cfg.stickers.autoChance *
        (opts.modelReply || cfg.stickers.limitTagged ? 1 : mood().sticker))
    const limitReplyStickers = (list) => {
      if (
        !cfg.stickers.limitTagged ||
        !list.some((i) => i.kind === 'sticker') ||
        (cfg.stickers.keywordExemption && preserveReplyStickers(list)) ||
        allowReplySticker()
      )
        return list
      stickersFiltered = true
      return list.filter((i) => i.kind !== 'sticker')
    }

    const hasCodeBlock = /```|~~~/.test(text)
    const voiceCfg = cfg.voice
    const allowVoice = () => {
      if (!deps.canRenderVoice) return voiceCfg.enabled
      return deps.canRenderVoice({ target: targetOfRoom(chatId), bot: deps.botOf?.() })
    }

    const hasExplicitQuote = items.some((item) => item.replyTo)
    if (
      !interim &&
      !hasCodeBlock &&
      !hasExplicitQuote &&
      !opts.modelReply && opts.wantVoice &&
      allowVoice() &&
      !items.some((i) => i.kind === 'voice')
    ) {
      const spoken = joinSpoken(items.filter((i) => i.kind === 'text').map((i) => i.value))
      if (spoken && spoken.length <= 300)
        items = [{ kind: 'voice', value: spoken }, ...items.filter((i) => i.kind !== 'text')]
    }

    const texts = items.filter((i) => i.kind === 'text')
    if (
      opts.wantVoice !== false &&
      voiceCfg.autoChance > 0 &&
      !interim &&
      !hasCodeBlock &&
      !hasExplicitQuote &&
      allowVoice() &&
      items.length === texts.length &&
      texts.length > 0
    ) {
      const all = joinSpoken(texts.map((t) => t.value))
      if (all.length <= voiceCfg.autoMaxChars && Math.random() < voiceCfg.autoChance * mood().voice)
        items = [{ kind: 'voice', value: all }]
    }
    items = limitReplyStickers(items)
    const inGroup = isSharedRoom(chatId)

    if (inGroup && !opts.modelReply && items.length > 3) {
      const mergedText = items
        .filter((i) => i.kind === 'text')
        .map((i) => i.value.trim())
        .filter(Boolean)
        .join('\n')
      if (mergedText) {
        items = [{ kind: 'text', value: mergedText }, ...items.filter((i) => i.kind !== 'text')]
        log.debug(
          `[chat] ${chatId}：拆多条会超群聊 3 条上限，这一段并成 1 条发（${mergedText.length} 字）`,
        )
      }
      if (items.length > 3) items = items.slice(0, 3)
    }

    if (
      !interim &&
      !opts.modelReply &&
      cfg.stickers.enabled &&
      !items.some((i) => i.kind === 'sticker') &&
      !(inGroup && items.length >= 2) &&
      allowReplySticker()
    ) {
      const pick = stickers.pickForReply(texts.map((t) => t.value).join(' '))
      if (pick) items.push({ kind: 'sticker', value: pick })
    }
    const beforeHook = new Set(items)
    const beforeValues = new Map(
      items.map((it) => [it, it.kind === 'text' || it.kind === 'voice' ? it.value : undefined]),
    )
    if (hooks?.items) {
      try {
        const before = itemsToLine(items)
        const next = await hooks.items(items, { chatId, text, userText: opts.userText || '' })
        if (next === null) {
          recordStep(token, '回复被扩展插件拦截')
          return log.info(`${chatId}：扩展模块拦下了这次回复`)
        }
        if (Array.isArray(next)) items = next
        if (itemsToLine(items) !== before) replyChanged = true
      } catch (error) {
        log.warn('扩展模块改写回复出错：', error.message)
      }
    }
    items = limitReplyStickers(items)

    items = items.map((it) => {
      if (it.kind !== 'text' && it.kind !== 'voice') return it
      const changed = !beforeHook.has(it) || beforeValues.get(it) !== it.value
      return changed ? { ...it, value: tidyPunctuation(it.value) } : it
    })

    items = cleanOutboundSegments(
      items.map((item) => ({
        type: ['text', 'voice'].includes(item.kind) ? 'text' : item.kind,
        attrs: { content: item.value },
        item,
      })),
      {
        ...cleaningFor(chatId),
        allowPromptEcho: false,
        onPromptDecision: (allow) => {
          outputScope.getStore().allowPromptEcho = allow
        },
      },
    ).map((part) =>
      part.type === 'text' ? { ...part.item, value: part.attrs.content } : part.item,
    )
    if (!items.length)
      return silenceTurn(
        chatId,
        stickersFiltered ? '本轮表情被概率过滤，没有消息可发' : '回复清理后为空，没有消息可发',
      )

    if (
      opts.modelReply && !interim && !hasCodeBlock &&
      cfg.stickers.enabled && cfg.stickers.autoChance > 0 &&
      !stickersFiltered && !r.items.some(i => i.kind === 'sticker') &&
      items.every(i => i.kind === 'text') &&
      deps.botOf?.()?.supports?.('image', roomOf(chatId)?.kind) !== false &&
      allowReplySticker()
    ) {
      try {
        const pick = stickers?.pickForReply?.(items.map(i => i.value).join(' '))
        if (pick) items.push({ kind: 'sticker', value: pick })
      } catch (error) {
        log.warn('自动选择表情失败，继续发送正文', error.message)
      }
    }

    const refs = inGroup ? groupRefs.get(chatId) || {} : {}
    const turnRefs = new Map<string, { mid: string; uid?: string }>(
      (opts.quoteIds || []).map((id) => [String(id), { mid: String(id) }]),
    )
    for (const ref of Object.values(refs) as { mid: string }[]) {
      if (turnRefs.has(String(ref.mid))) turnRefs.set(String(ref.mid), ref)
    }
    const missedAt = []
    const textOptions = { literal: opts.modelReply }
    const failures = []
    const interacted = new Set()
    const sentTexts = []

    const sentItems = []
    const finishDelivery = items.length > 1 && !opts.simulate ? deps.beginDelivery?.(chatId) : undefined
    await failStore.run(failures, async () => {
      for (let i = 0; i < items.length; i++) {
        if (isDisposed() || opts.replyToken?.superseded) return
        const it = items[i]
        const reference = it.replyTo
        const selected = reference?.startsWith('id:')
          ? turnRefs.get(reference.slice(3))
          : reference
            ? refs[reference]
            : undefined
        const replyId = token?.revoked?.has(String(selected?.mid)) ? undefined : selected?.mid
        if (reference && !replyId && opts.replyToken?.replyTo)
          throw Error('本轮指定的评论引用无法定位')
        if (reference && !replyId)
          log.debug(`${chatId}：引用的编号 ${it.replyTo} 对不上，正常发`)

        const sentBefore = outputScope.getStore().sent
        if (it.kind === 'elements') {
          it.value = await sendReplyElements(
            chatId,
            it.value,
            replyId,
            opts.sourceUserId,
            allowLocal,
            allowVoice(),
          )
          const words = it.value
            .filter((el) => el.type === 'text')
            .map((el) => el.attrs.content)
            .join('')
          if (words && outputScope.getStore().sent > sentBefore) sentTexts.push(words)
        } else if (it.kind === 'text')
          await sendText(chatId, it.value, replyId, missedAt, undefined, textOptions)
        else if (it.kind === 'voice') {
          const asVoice = allowVoice()
          if (asVoice) await sendVoice(chatId, it.value, replyId, opts)
          else if (opts.voice && !/<voice[\s>/]/i.test(text))
            await sendText(chatId, it.value, replyId, missedAt, undefined, textOptions)

          const next = items[i + 1]
          if (
            asVoice &&
            !opts.simulate &&
            next &&
            (next.kind === 'text' || next.kind === 'image' || next.kind === 'sticker')
          )
            await pause(1200)
        } else if (it.kind === 'sticker') await sendSticker(chatId, it.value, replyId)
        else if (it.kind === 'file') {
          try {
            if (!allowLocal && !externalMedia(it.value)) throw Error('本机附件请通过授权文件工具发送')
            await sendFile(chatId, it.value, it.name)
          } catch (error) {
            failures.push(error.message)
            log.warn(`附件未发送（file）：${error.message}`)
          }
        } else if (it.kind === 'image') {
          if ((!allowLocal && !externalMedia(it.value)) || localImageBlocked(chatId, it.value))
            log.warn(`${chatId}：回复里的本机图片不在允许的目录里，没发`)
          else await sendImage(chatId, it.value, replyId)
        }
        if (outputScope.getStore().sent > sentBefore) {
          if (inGroup && opts.sourceUserId) interacted.add(String(opts.sourceUserId))
          if (selected?.uid) interacted.add(String(selected.uid))
          if ((it.kind === 'text' || it.kind === 'voice') && String(it.value || '').trim())
            sentTexts.push(it.value)
          sentItems.push(it)
        }
        if (outputScope.getStore().review) break
        if (i < items.length - 1 && !opts.simulate)
          await pause(
            bubbleDelay(items[i + 1].kind === 'text' ? items[i + 1].value : '') * mood().delay,
          )
      }
    }).finally(finishDelivery)
    if (isDisposed()) return
    if (opts.replyToken?.superseded && !sentItems.length) return { silent: true }
    const scope = outputScope.getStore()
    if (scope.review && !opts.simulate) {
      recordStep(token, '输出审查拦截')
      const category = Object.hasOwn(reviewCategories, scope.review) ? reviewCategories[scope.review] : '敏感内容'
      const reason = scope.review === 'invalid' ? '输出审查规则异常，消息未发送' : category + '被输出审查拦截'
      failures.push(reason)
      scope.textChanged = true
      if (opts.modelReply && !opts.replyToken?.superseded) {
        deps.recordReview?.(chatId, '你的回复中有内容未送达，原因是' + reason + '。不要再次尝试输出被拦截的内容，请注意信息安全。')
        if (scope.review !== 'invalid' && !opts.interim) {
          const notice = reason + '，我不会再次发送。'
          const before = scope.sent
          await sendText(chatId, notice, undefined, undefined, undefined, { literal: true, queue: false })
          if (scope.sent > before) {
            sentItems.push({ kind: 'text', value: notice })
            sentTexts.push(notice)
          }
        }
      }
    }
    if (scope.blocked && !scope.sent) {
      recordStep(token, '出站规则拦截')
      return silenceTurn(chatId)
    }
    if (opts.simulate) return items

    const confirmed = outputScope.getStore().bubbles
    if (confirmed?.length) sentTexts.splice(0, sentTexts.length, ...confirmed)
    const receipt = {
      sentTypes: [...outputScope.getStore().sentTypes],
      queuedTypes: [...outputScope.getStore().queuedTypes],
    }
    if (failures.length && !sentItems.length)
      return {
        missedAt,
        failed: failures.length,
        errors: failures,
        sent: sentTexts.join(' '),
        ...receipt,
      }
    if (inGroup && sentItems.length) {
      const said = (groupSaid.get(chatId) || []).filter((t) => Date.now() - t < 3600_000)
      said.push(Date.now())
      groupSaid.set(chatId, said)
      if (scenes && token?.sceneScope) {
        const participants = new Set<string>()
        for (const uid of interacted) if (uid) participants.add(String(uid))
        if (opts.replyToken?.replySenders) {
          for (const uid of opts.replyToken.replySenders) if (uid) participants.add(String(uid))
        }
        scenes.deliver(token.sceneScope, {
          mode: token.sceneMode,
          sceneId: token.sceneId,
          participants: [...participants],
          sourceIds: token.sourceIds,
          messageIds: outputScope.getStore().messageIds,
          receipts: outputScope.getStore().receipts,
          text: sentTexts.join(' '),
          at: Date.now(),
          expect:
            !opts.interim &&
            !failures.length &&
            !token.superseded &&
            !replyChanged &&
            !outputScope.getStore().textChanged &&
            sentTexts.length
              ? requestedFollowup(trailer, participants)
              : undefined,
        })
        if (endScene && !failures.length) scenes.close(token.sceneScope, token.sceneId)
      }
    }
    if (sentTexts.length && typeof opts.onDelivered === 'function') {
      try {
        opts.onDelivered()
      } catch (error) {
        log.warn('发送回执处理出错：', error.message)
      }
    }

    const said = confirmed?.join('\n') || itemsToLine(sentItems, (q) => stickers.match(q))
    if (said)
      await logChat(chatId, 'bot', said, '', {
        interaction: [...interacted],
        deliveryChanged: Boolean(
          opts.own &&
            opts.modelReply &&
            confirmed?.length &&
            (replyChanged || outputScope.getStore().textChanged || failures.length),
        ),
      })

    const unattempted = items.length - sentItems.length
    if (failures.length && unattempted > 0) {
      log.warn(
        `${chatId}：这一轮有 ${unattempted}/${items.length} 段没发出去（${failures[0]}），流水只记了实际发出的 ${sentItems.length} 段`,
      )
    }

    if (!opts.own && sentTexts.length)
      saidElsewhere.set(
        deliveryKey,
        [
          ...(saidElsewhere.get(deliveryKey) || []),
          { at: Date.now(), text: sentTexts.join(' ').slice(0, 300) },
        ].slice(-5),
      )

    noteTurnActivity(chatId, sentItems)
    if (said)
      onActivity?.({ kind: 'out', chatId, reply: said, rawReply: scope.review ? said : rawReply, userText: opts.userText || '',
        impressionSource: !failures.length && !opts.interim && !opts.simulate ? opts.impressionSource : undefined })
    return {
      missedAt,
      failed: failures.length,
      errors: failures,
      sent: sentTexts.join(' '),
      ...receipt,
    }
  }

  return { deliverTurn }
}
