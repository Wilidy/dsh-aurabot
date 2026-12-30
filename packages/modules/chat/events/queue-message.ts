import { linkReceipt, recordStep } from '../../../../src/core/message/receipt.ts'
import { toolSourceFields } from '../../../../src/core/llm/tool-source.ts'
import { creationNotice, featureDecision } from '../../../../src/core/config/permissions.ts'
import { type ContentBlock } from '../context/context.ts'
import { promptQuote, textElements } from '../format/prompt-message.ts'
import { voicePreference } from '../../../../src/chat/reply/index.ts'
import { isOwner } from '../../../../src/chat/policy/rules/access.ts'
import type { Element } from '../../../../src/types/core/element.ts'
import { isSticker, type ParsedMessage } from './parse.ts'

export const directDrawingRequest =
  /^(?:请|麻烦)?(?:帮我|给我|替我)?(?:画一?[张只个幅]|生成一张.{0,40}(?:图|照片)|(?:画图|绘图|生图|改图|生成图片|生成图像)(?:$|[吧呀啊，,：:！!\s]))/

// Sticker alt text is already present in msg.text. Only the original elements
// distinguish a standalone reaction from a caption, forward or ordinary image.
function privateTopic(msg: ParsedMessage, elements: Element[]) {
  if (msg.forwardCaption !== undefined) return
  if (msg.replyId) return msg.replyId !== '0' ? 'quote' : undefined
  if (msg.text && elements.every(el => el.type === 'text' || el.type === 'br')) return 'text'
  if (
    msg.stickers.length &&
    elements.every(el => isSticker(el) || el.type === 'br' ||
      (el.type === 'text' && !String(el.attrs.content ?? '').trim()))
  ) return 'sticker'
}

export async function queueIncomingMessage({
  msg, maybeReact, cfg, groupEntry, transcribe, isDisposed, wasCleared, senderAuthority,
  interaction, logIncoming, conversation, quoteDeleted, quotedInfo, personMeta, senderRole,
  session, now, imagesOf, poke, self, animatedNote, limits, quoteImages, activity, admin,
  onActivity, mode, enqueue,
}) {
  if (msg.kind === 'private') void maybeReact(msg)
  let text = msg.text
  const voiceText =
    cfg.voice.asr && msg.records.length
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

  const drawing = featureDecision(cfg, senderAuthority, 'drawing', session?.target, session?.userId)
  if (
    senderAuthority === 1 && !drawing.allowed &&
    interaction.length &&
    !msg.atOthers &&
    msg.forwardCaption == null &&
    !cfg.imageGen?.ownerOnly &&
    directDrawingRequest.test(msg.wakeText.trim())
  ) {
    recordStep(session, '绘图权限受限')
    if (groupEntry) groupEntry.fed = true
    await logIncoming(text)
    if (!isDisposed() && !wasCleared())
      await conversation.sendText(msg.chatId, drawing.source.endsWith('矩阵') ? creationNotice('画图') :
        '绘图已被' + drawing.source + '禁止，请联系管理员或主人调整。')
    return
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

  const submit = () => {
    const chat = {
      chatId: msg.chatId,
      kind: msg.kind,
      userId: msg.userId,
      groupId: msg.groupId,
      ...(session.guildId && { guildId: session.guildId }),
      nickname: msg.nickname,
      ...(session.replyTo && { replyTo: session.replyTo }),
    }
    linkReceipt(session, chat)
    return enqueue(
      chat,
      content,
      msg.userId,
      voicePreference(msg.forwardCaption ?? msg.text),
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
        privateTopic:
          privateMessage && !poke && !session.replyTo && !quoteDeleted && (admin || isOwner(cfg, msg.userId, msg))
            ? privateTopic(msg, session.elements || [])
            : undefined,
        turnNotes,
      },
    )
  }
  if (
    !poke &&
    !session.replyTo &&
    !msg.replyId &&
    !msg.media.length &&
    !msg.files.length &&
    !msg.records.length &&
    msg.forwardCaption === undefined &&
    conversation?.foreground?.({
      msg,
      groupEntry,
      mode,
      text,
      authority: senderAuthority,
      guildId: session.guildId,
      valid: () => !wasCleared(),
      enqueue: submit,
    })
  )
    return recordStep(session, '已交给前台任务处理')
  submit()
}
