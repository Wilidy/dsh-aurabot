import { captureTarget } from '../../../../src/core/bot/target-scope.ts'
import { MissingVoiceRenderer, voiceUrl } from '../../../../src/core/message/element/voice-element.ts'
import { isOwnerRoom } from '../../../../src/core/config/owners.ts'
export const externalMedia = (s: unknown) =>
  /^(?:https?:\/\/|base64:\/\/|data:[\w.+/-]+;base64,)/i.test(String(s))
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  cleanOutboundText,
  cleanOutboundSegments,
  capOutboundSegments,
  stripAcpLeak,
} from '../../../../src/chat/reply/index.ts'
import { fencedParts } from '../../../../src/chat/reply/format/code-fences.ts'
import { stripRetiredFaces } from '../../../../src/chat/reply/format/sanitize.ts'
import { splitSpeakable } from '../../../../src/chat/reply/format/speech.ts'
import { expandMentions, hasMention } from '../format/mentions.ts'
import { activeCapture, failStore, workspaceDirOf } from '../context/context.ts'
import type { OutputScope } from '../context/context.ts'
import { dataDir } from '../../../../src/core/store/index.ts'
import { assertPublicUrl, fetchImage } from '../../../../src/core/net/index.ts'
import { isLanFile } from '../../../../src/core/net/lan-file.ts'
import { sharedRoomId, isSharedRoom, roomOf } from '../../../../src/core/bot/room.ts'
import { acknowledged, captureSentContent, withSendTarget } from '../../../../src/core/bot/send-events.ts'
import { reallySent } from '../../../../src/core/message/receipt.ts'
import { isDefiniteFailure } from '../../../../src/core/bot/delivery.ts'

type SendOptions = Record<string, any>
type SendSegmentsOptions = SendOptions
type SendTextOptions = SendOptions
type SendVoiceOptions = SendOptions
type SendImageOptions = SendOptions
type DeliverOptions = SendOptions

export interface OutboundDeps {
  [key: string]: any
}

export function createOutbound(deps: OutboundDeps) {
  const {
    getConfig,
    log,
    bot: botOf,
    outbox,
    stickers,
    tts,
    hooks,
    isDisposed,
    bump,
    pnow,
    sentIds,
    outputScope,
    outputSources,
    currentPromptSources,
    groupChatAllowed,
    cleaningFor,
    membersOf,
    wantsOutbound,
    passOutbound,
    settleOutbound,
    noteProactive,
    pause,
  } = deps

  function targetOf(chatId) {
    const room = roomOf(chatId)
    return room ? { kind: room.kind, id: room.id } : null
  }

  const text = (content) => ({ type: 'text', attrs: { content: String(content ?? '') } })
  const partText = (part) => String(part?.attrs?.content ?? '')
  const textOf = (parts) =>
    parts
      .filter((part) => part.type === 'text')
      .map(partText)
      .join('')

  function transmit(tgt, message, timeoutMs, sourceUserId?: string, replyTo?: string) {
    const bot = botOf()
    if (!bot)
      throw Object.assign(new Error('机器人不在线'), {
        code: 'AURABOT_DELIVERY',
        outcome: 'rejected',
      })
    const turnSignal = outputScope?.getStore()?.replyToken?.delivery?.signal
    const signal =
      turnSignal && deps.signal
        ? AbortSignal.any([turnSignal, deps.signal])
        : turnSignal || deps.signal
    signal?.throwIfAborted()
    const options = { timeoutMs, sourceUserId, ...(replyTo && { replyTo }), signal }
    const target = { platform: bot.platform, botId: bot.id, type: tgt.kind, id: tgt.id }
    const send = () => withSendTarget(bot, target, () => tgt.kind === 'private'
      ? bot.sendPrivateMessage(tgt.id, message, options)
      : bot.sendMessage(tgt.id, message, options))
    return hooks?.transmit ? hooks.transmit(send) : send()
  }

  function recordDeliveryTypes(chatId, message, queued = false) {
    const scope = outputScope.getStore()
    if (scope?.chatId !== chatId) return
    const types = queued ? scope.queuedTypes : scope.sentTypes
    for (const segment of message) types?.add(segment.type)
  }

  function reportDelivery(chatId, result, scope, isCurrent) {
    if (!scope || !hooks?.delivery || isDisposed() || result?.queued) return
    try {
      if (!isCurrent || isCurrent()) hooks.delivery(chatId, result?.message_id, scope)
    } catch (error) {
      log.debug?.('发送回执通知失败')
    }
  }

  function stripAcpSegments(message) {
    const out = []
    for (const part of message) {
      if (part.type !== 'text') {
        out.push(part)
        continue
      }
      const value = stripAcpLeak(partText(part))
      if (value) out.push(text(value))
    }
    return out
  }

  async function sendSegments(chatId, message, note, opts: SendSegmentsOptions = {}) {
    const {
      force = false,
      isCurrent = null,
      throwOnError = false,
      timeoutMs,
      quiet = false,
      queueKind = 'reply',
      queueTtlMs,
      sensitive = false,
    } = opts
    if (isDisposed()) return null
    const scope = outputScope.getStore()
    const replyCurrent = () =>
      scope?.chatId !== chatId ||
      !scope.incomingReply ||
      (!scope.replyToken?.superseded && groupChatAllowed(chatId))
    if (!replyCurrent()) return null
    let verdict = opts.outboundVerdict || null
    if (wantsOutbound(opts)) {
      verdict = passOutbound({
        chatId,
        note,
        sourceModule: opts.sourceModule,
        enginePolicy: opts.enginePolicy,
        cause: opts.cause,
        itemId: opts.itemId,
        kind: 'segments',
      })
      if (verdict.action === 'deny') {
        log.info(
          `出站被策略拦下（${verdict.reason || 'deny'}）→ ${chatId}：${opts.sourceModule || opts.enginePolicy || ''} [${note || ''}]`,
        )
        return null
      }
      opts = {
        ...opts,
        sourceModule: undefined,
        enginePolicy: undefined,
        cause: undefined,
        itemId: undefined,
      }
    }
    const cfg = getConfig()
    const tgt = targetOf(chatId)
    if (!tgt) return settleOutboundFailed(verdict)
    const cleaning = cleaningFor(chatId)
    const attempted = !sensitive && scope?.bubbles ? textOf(message) : ''
    message = cleanOutboundSegments(message, cleaning)
    if (!message.length) return settleOutboundFailed(verdict)
    if (!sensitive && hooks?.send) {
      try {
        const next = await hooks.send(message, { chatId, note, force })
        if (next === null) {
          log.info(`扩展模块拦下了 → ${chatId}：${note}`)
          return settleOutboundFailed(verdict)
        }
        if (Array.isArray(next)) message = next
      } catch (error) {
        log.warn('扩展模块改写发送内容出错：', sensitive ? '敏感命令回执' : error.message)
      }
    }

    message = cleanOutboundSegments(message, cleaning)

    if (cfg.chat?.acpSanitize?.enabled !== false) {
      message = stripAcpSegments(message)
      if (!message.length) return settleOutboundFailed(verdict)
    }
    const capped = capOutboundSegments(message)
    if (capped.trimmed) {
      const kept = capped.message
        .filter((part) => part.type === 'text')
        .reduce((n, part) => n + partText(part).length, 0)
      log.warn(`出站正文超长，已截断 → ${chatId}：${capped.total} 字 → ${kept} 字`)
      message = capped.message
    }
    if (!message.length || isDisposed() || !replyCurrent() || (isCurrent && !isCurrent()))
      return settleOutboundFailed(verdict)
    const cap = activeCapture()
    if (cap) {
      cap.push({ chatId, note, message })
      recordDeliveryTypes(chatId, message)
      if (outputScope.getStore()?.chatId === chatId) outputScope.getStore().sent++
      settleOutbound(verdict, 'sent')
      return { message_id: 'sim-' + cap.length, simulated: true }
    }
    if (!force && !cfg.enabled) {
      log.info(`总开关关着，没发 → ${chatId}：${note}`)
      return settleOutboundFailed(verdict)
    }
    const deliveryScope =
      !sensitive ? hooks?.deliveryScope?.(chatId, pnow(), botOf()?.selfId) : null
    try {
      const reply = scope?.chatId === chatId && scope.incomingReply ? scope.replyToken : undefined
      if (reply) reply.sending = true
      const { result: r, elements, review } = await captureSentContent<any>(botOf(), tgt.id, () =>
        transmit(
          tgt,
          message,
          timeoutMs,
          opts.sourceUserId,
          scope?.chatId === chatId ? scope.replyToken?.replyTo : undefined,
        ),
      ).finally(() => {
        if (reply) reply.sending = false
      })
      if (review && scope?.chatId === chatId) scope.review ??= review
      if (!acknowledged(r)) return settleOutboundFailed(verdict)
      if (scope?.chatId === chatId && scope.incomingReply && scope.replyToken)
        scope.replyToken.sent = true
      message = elements ?? message
      let rendered = ''
      if (scope?.chatId === chatId && !sensitive && scope.bubbles) {
        if (attempted !== textOf(message)) scope.textChanged = true
        rendered = message
          .map((part) => {
            if (part.type === 'text') return partText(part)
            if (part.type === 'voice') return opts.spoken || '[语音]'
            if (part.type === 'image') return '[图片]'
            if (part.type === 'video') return '[视频]'
            if (part.type === 'file') return '[文件]'
            if (part.type === 'face' || part.type === 'sticker') return '[表情]'
            if (part.type === 'forward') return '[合并转发]'
            if (part.type === 'at') return '@' + (part.attrs?.name || part.attrs?.id || '')
            return ''
          })
          .join('')
          .trim()
        if (rendered) scope.bubbles.push(rendered)
      }
      const sentId =
        r?.message_id ??
        r?.id ??
        (Array.isArray(r) ? r.find((x) => x?.message_id ?? x?.id)?.message_id : undefined)
      if (sentId !== undefined) {
        if (scope?.chatId === chatId) {
          scope.messageIds?.push(String(sentId))
          const answered = scope.replyToken?.answeredIds
          if (answered && rendered) {
            answered.add(String(sentId))
            if (answered.size > 128) answered.delete(answered.values().next().value!)
          }
          if (rendered) scope.receipts?.push({ mid: String(sentId), text: rendered })
        }
        sentIds.add(String(sentId))
        if (sentIds.size > 500) sentIds.delete(sentIds.values().next().value)
      }
      bump('sent')
      if (message.some((part) => part.type === 'voice')) bump('voice')
      if (message.some((part) => part.type === 'image')) bump('images')
      if (message.some((part) => part.type === 'video')) bump('videos')
      recordDeliveryTypes(chatId, message)
      if (outputScope.getStore()?.chatId === chatId) outputScope.getStore().sent++
      settleOutbound(verdict, 'sent')
      if (opts.proactive) await noteProactive(chatId, message, opts)
      reportDelivery(chatId, r, deliveryScope, isCurrent)
      return r
    } catch (error) {
      if (!replyCurrent()) return settleOutboundFailed(verdict)
      if (
        !scope?.replyToken?.replyTo &&
        opts.queue !== false &&
        !sensitive &&
        outbox &&
        isDefiniteFailure(error)
      ) {
        const q = outbox.add({
          message,
          chatId,
          note,
          kind: queueKind,
          ttlMs: queueTtlMs,
          deliveryScope,
          proactive: opts.proactive ? String(opts.proactiveCause || 'proactive') : '',
          incomingReply: scope?.chatId === chatId && Boolean(scope.incomingReply),
          replySenders:
            scope?.chatId === chatId && scope.replyToken?.replySenders
              ? [...scope.replyToken.replySenders]
              : undefined,
        })
        if (q.ok) {
          log.warn(`发到 ${chatId} 时网关还没就绪，已排队补发：${note || error.message}`)
          recordDeliveryTypes(chatId, message, true)
          return { queued: true, queuedId: q.id }
        }
        log.warn(`发到 ${chatId} 失败，且无法入队（${q.message}）：`, error.message)
      }
      bump('errors')
      const detail = sensitive ? '敏感命令回执发送失败' : error.message
      log.warn(`发到 ${chatId} 失败：`, detail)
      settleOutbound(verdict, isDefiniteFailure(error) ? 'failed' : 'uncertain')
      if (throwOnError) throw error
      if (!quiet) failStore.getStore()?.push(detail)
      return null
    }
  }

  function settleOutboundFailed(verdict) {
    settleOutbound(verdict, 'failed')
    return null
  }

  const quote = (chatId, replyId) =>
    replyId && botOf()?.supports('quote', roomOf(chatId)?.kind) !== false
      ? [{ type: 'quote', attrs: { id: String(replyId) } }]
      : []

  async function sendText(
    chatId,
    body,
    replyId,
    missed,
    _reserved?: undefined,
    opts: SendTextOptions = {},
  ) {
    let verdict = opts && opts.outboundVerdict ? opts.outboundVerdict : null
    if (wantsOutbound(opts)) {
      verdict = passOutbound({
        chatId,
        text: body,
        sourceModule: opts.sourceModule,
        enginePolicy: opts.enginePolicy,
        cause: opts.cause,
        itemId: opts.itemId,
        kind: 'text',
      })
      if (verdict.action === 'deny') {
        log.info(
          `出站被策略拦下（${verdict.reason || 'deny'}）→ ${chatId}：${opts.sourceModule || opts.enginePolicy || ''}`,
        )
        return null
      }
      opts = {
        ...opts,
        sourceModule: undefined,
        enginePolicy: undefined,
        cause: undefined,
        itemId: undefined,
        outboundVerdict: undefined,
      }
    }
    body = cleanOutboundText(opts.literal ? body : stripRetiredFaces(body), cleaningFor(chatId))
    if (!body.trim()) return settleOutboundFailed(verdict)
    const chunks = opts.literal ? [{ value: body, code: true }] : fencedParts(body)
    const members =
      isSharedRoom(chatId) && chunks.some(({ value, code }) => !code && hasMention(value))
        ? await membersOf(sharedRoomId(chatId))
        : null
    const parts = chunks.flatMap(({ value, code }) => {
      if (code || !value.trim()) return [text(value)]
      const segments = [text(value)]
      return members && hasMention(value) ? expandMentions(segments, members, missed) : segments
    })
    if (
      !parts.length ||
      (parts.length === 1 && parts[0].type === 'text' && !partText(parts[0]).trim())
    )
      return settleOutboundFailed(verdict)
    return sendSegments(
      chatId,
      [...quote(chatId, replyId), ...parts],
      (replyId ? '[引用] ' : '') + body.slice(0, 60),
      verdict ? { ...opts, outboundVerdict: verdict } : opts,
    )
  }

  function sendVoice(chatId, body, replyId, opts: SendVoiceOptions = {}) {
    return captureTarget(chatId).run(() => synthesize(chatId, body, replyId, opts))
  }

  async function synthesize(chatId, body, replyId, opts: SendVoiceOptions) {
    body = cleanOutboundText(body, cleaningFor(chatId))
    if (!body.trim()) return false
    const fallback = () =>
      sendText(chatId, body, replyId, undefined, undefined, { literal: opts.modelReply })
    if (botOf()?.supports('voice', roomOf(chatId)?.kind) === false) return Boolean(await fallback())
    const renderOnSend = !activeCapture() && tts?.renderInTransport?.()
    if (!renderOnSend && !activeCapture() && typeof hooks?.beforeVoice === 'function') {
      try {
        const reviewed = await hooks.beforeVoice(chatId, body)
        if (reviewed?.cancelled) {
          const scope = outputScope.getStore()
          if (reviewed.review && scope?.chatId === chatId) scope.review ??= reviewed.review
          return false
        }
        if (typeof reviewed?.text === 'string') {
          body = cleanOutboundText(reviewed.text, cleaningFor(chatId))
          if (!body.trim()) return false
        }
      } catch (error) {
        log.warn(
          '语音发送前钩子出错，按原文继续：',
          error instanceof Error ? error.message : String(error),
        )
      }
    }
    const botRef = roomOf(chatId) ?? botOf()
    const voiceCfg = getConfig().voice
    let part, engine, extras
    try {
      const split = splitSpeakable(body)
      extras = split.extras
      if (!split.spoken) throw new Error('这条语音里只有表情/符号，没有能念的字')
      if (renderOnSend) {
        part = { type: 'voice', attrs: {}, children: [{ type: 'text', attrs: { content: split.spoken } }] }
      } else {
        const voice = await tts.speak(split.spoken, { bot: botRef })
        engine = voice.engine
        part = voicePart(readFileSync(voice.file).toString('base64'))
      }
    } catch (error) {
      if (error instanceof MissingVoiceRenderer) return false
      log.warn('语音没合成出来，改发文字：', error.message)
      await fallback()
      return false
    }
    if (replyId) log.debug(`语音条单独发，不带引用和 @：${chatId}`)
    try {
      const r = await sendSegments(
        chatId,
        [part],
        renderOnSend ? '[语音]' : `[语音·${engine}] ${body.slice(0, 40)}`,
        { throwOnError: true, spoken: body },
      )
      if (r || !getConfig().enabled) {
        if (extras && voiceCfg.emojiSeparate !== false) {
          try {
            if (getConfig().enabled && !opts.simulate) await pause(1200)
            const sent = await sendText(chatId, extras, undefined, undefined, undefined, {
              literal: opts.modelReply,
              quiet: true,
            })
            log.debug(sent ? `语音后面补发了一条表情：${chatId}` : '表情没补发出去（不影响语音条）')
          } catch (error) {
            log.debug('表情没补发出去：', error.message)
          }
        }
        return true
      }
      const message = '语音没有发送'
      log.warn(message)
      failStore.getStore()?.push(message)
      return false
    } catch (error) {
      if (isDefiniteFailure(error)) {
        log.warn('语音没发出去，改发文字：', error.message)
        await fallback()
      } else {
        log.warn('语音发送结果不确定，不再改发文字：', error.message)
        failStore.getStore()?.push(error.message)
      }
      return false
    }
  }

  async function sendVoiceFile(chatId, file, note) {
    if (isDisposed()) return null
    const b64 = readFileSync(file).toString('base64')
    const r = await sendSegments(chatId, [voicePart(b64)], note || '[语音]')
    if (!r && getConfig().enabled) throw new Error('网关没接受这条语音')
    return r
  }

  const voicePart = (b64) => ({ type: 'voice', attrs: { url: 'base64://' + b64 } })
  const FILE_TIMEOUT_MS = 120_000
  const isExternalFile = externalMedia
  const fileLabel = (name, src) =>
    String(name || '').trim() || basename(src.split(/[?#]/)[0]) || '文件'
  const fileRootsOf = (cfg) =>
    [workspaceDirOf(cfg), ...(Array.isArray(cfg?.files?.dirs) ? cfg.files.dirs : [])]
      .filter(Boolean)
      .map((d) => {
        try {
          return resolve(String(d))
        } catch (error) {
          return ''
        }
      })
      .filter(Boolean)
  const insideRoots = (file, roots) => {
    let p
    try {
      p = resolve(file)
    } catch (error) {
      return false
    }
    return roots.some((root) => {
      const rel = relative(root, p)
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    })
  }

  function checkSendableFile(cfg, file, restrictRoots = true) {
    const input = String(file ?? '').trim()
    const src = /^file:/i.test(input) ? fileURLToPath(input) : input
    if (!src) throw new Error('要发哪个文件？')
    const external = isExternalFile(src)
    const maxBytes = Math.max(1, Number(cfg.files.maxMB) || 50) * 1024 * 1024
    let size = 0
    const inline = /^(?:base64:\/\/|data:[\w.+/-]+;base64,)/i.exec(src)
    if (inline && Buffer.byteLength(src.slice(inline[0].length), 'base64') > maxBytes)
      throw Error('附件超过文件大小上限')
    if (!external) {
      if (/^(?:\\\\|\/\/)/.test(src)) throw Error('仅支持本机文件')
      if (!isAbsolute(src)) throw new Error('要发本机文件得给绝对路径')
      if (!existsSync(src)) throw new Error(`找不到这个文件：${src}`)
      const st = statSync(src)
      if (!st.isFile()) throw new Error(`这不是文件：${src}`)
      size = st.size
      const roots = fileRootsOf(cfg)
      if (
        restrictRoots &&
        roots.length &&
        !insideRoots(
          realpathSync(src),
          roots.filter(existsSync).map((root) => realpathSync(root)),
        )
      )
        throw new Error('这个文件不在允许发送的目录里（面板「聊天」页 → 发文件 可以加目录）')
      if (size > maxBytes)
        throw new Error(
          `文件太大（${(size / 1024 / 1024).toFixed(1)} MB），上限 ${Math.round(maxBytes / 1024 / 1024)} MB`,
        )
    }
    return { src, external, size, maxBytes }
  }

  async function mediaSource(cfg, file: ReturnType<typeof checkSendableFile>) {
    if (!file.external) return pathToFileURL(file.src).href
    if (!/^https?:\/\//i.test(file.src)) return file.src
    if (
      cfg.security?.ssrfMode === 'loose' &&
      isLanFile(new URL(file.src), cfg.security.lanFileDirectory)
    ) {
      const bytes = await fetchImage(file.src, { maxBytes: file.maxBytes })
      return 'base64://' + bytes.toString('base64')
    }
    await assertPublicUrl(file.src)
    return file.src
  }

  async function sendReplyElements(
    chatId,
    elements,
    replyId,
    sourceUserId,
    allowLocal = true,
    allowVoice = true,
  ) {
    const cfg = getConfig()
    async function prepare(nodes) {
      const prepared = []
      for (const node of nodes) {
        try {
          let current = node
          const url = node.type === 'voice' ? voiceUrl(node) : node.attrs.url
          const spokenVoice =
            node.type === 'voice' &&
            !url &&
            Boolean(
              (Array.isArray(node.children) && node.children.length) ||
              String(node.attrs?.content ?? node.attrs?.text ?? '').trim(),
            )
          if (spokenVoice && !allowVoice) continue
          if (
            ['image', 'file', 'video'].includes(node.type) ||
            (node.type === 'voice' && !spokenVoice)
          ) {
            if (node.type === 'file' && !cfg.files?.enabled) throw Error('发文件没打开')
            if (!allowLocal && !externalMedia(url)) throw Error('本机附件请通过授权文件工具发送')
            const file = checkSendableFile(cfg, url)
            const attrs = { ...node.attrs, url: await mediaSource(cfg, file) }
            if (node.type === 'file' && !attrs.name) attrs.name = fileLabel(attrs.title, file.src)
            current = { ...node, attrs }
          }
          prepared.push(
            node.children ? { ...current, children: await prepare(node.children) } : current,
          )
        } catch (error) {
          log.warn(`附件未发送（${node.type}）：${error.message}`)
          failStore.getStore()?.push(error.message)
        }
      }
      return prepared
    }
    const nodes = await prepare(elements)
    if (!nodes.length) return []
    const head = quote(chatId, replyId)
    const options = { queue: false, throwOnError: true, sourceUserId }
    try {
      return (await sendSegments(chatId, [...head, ...nodes], '[结构化消息]', options)) ? nodes : []
    } catch (error) {
      failStore.getStore()?.push(error.message)
      return []
    }
  }

  async function sendFile(chatId, file, name) {
    if (isDisposed()) return null
    const cfg = getConfig()
    const tgt = targetOf(chatId)
    if (!tgt) return null
    if (!cfg.files?.enabled)
      throw new Error('发文件没打开（面板「聊天」页 → 发文件），打开后才能发')
    if (botOf()?.supports('file', tgt.kind) === false) throw new Error('这个平台不支持发文件')
    const checked = checkSendableFile(cfg, file)
    const { src, external, size } = checked
    const label = cleanOutboundText(fileLabel(name, src), cleaningFor(chatId)).trim() || '文件'
    const cap = activeCapture()
    if (cap) {
      cap.push({
        chatId,
        note: `[文件] ${label}`,
        message: [{ type: 'file', attrs: { url: src, name: label } }],
      })
      return { message_id: 'sim-' + cap.length, simulated: true }
    }
    if (!cfg.enabled) {
      log.info(`总开关关着，没发 → ${chatId}：[文件] ${label}`)
      return null
    }
    const srcLabel = external
      ? src.startsWith('base64://')
        ? 'base64'
        : '外部地址'
      : size < 1024
        ? size + ' B'
        : Math.round(size / 1024) + ' KB'
    const url = await mediaSource(cfg, checked)
    try {
      const r = await transmit(
        tgt,
        [{ type: 'file', attrs: { url, name: label } }],
        FILE_TIMEOUT_MS,
      )
      if (isDisposed()) return null
      bump('sent')
      log.info(`${chatId}：发文件「${label}」（${srcLabel}）`)
      return r
    } catch (error) {
      if (isDisposed()) return null
      if (outputScope.getStore()?.replyToken?.superseded) return null
      bump('errors')
      log.warn(
        `${chatId}：发文件「${label}」失败${isDefiniteFailure(error) ? '' : '，发送结果不确定，不再重发'}：`,
        error.message,
      )
      throw new Error(`发文件失败：${error.message}`)
    }
  }

  async function sendSticker(chatId, query, replyId?) {
    if (!getConfig().stickers.enabled) {
      log.debug(`表情包关着，「${typeof query === 'object' ? query?.name || '' : query}」不发`)
      return false
    }
    const item = query && typeof query === 'object' ? query : stickers.match(query)
    if (!item) {
      log.debug(`没找到「${query}」这张表情，跳过`)
      return false
    }
    const element = stickers.elementFor(item)
    if (!element) return false
    const sender = botOf(),
      self = sender?.selfId
    const isCurrent = () => !isDisposed() && sender === botOf() && self === sender?.selfId
    const receipt = await sendSegments(
      chatId,
      [...quote(chatId, replyId), element],
      `[表情] ${item.name || item.md5.slice(0, 8)}`,
      { isCurrent },
    )
    if (!isCurrent() || !reallySent(receipt)) return false
    stickers.markUsed?.(item.md5, chatId)
    if (!activeCapture()) bump('stickers')
    return true
  }

  function localImageBlocked(chatId, src) {
    const cfg = getConfig()
    if (isOwnerRoom(cfg, chatId)) return false
    const s = String(src ?? '').trim()
    if (!isAbsolute(s) && !/^file:/i.test(s)) return false
    try {
      const path = /^file:/i.test(s) ? fileURLToPath(s) : s
      if (/^(?:\\\\|\/\/)/.test(path)) return true
      const file = realpathSync(path)
      return !insideRoots(
        file,
        [...fileRootsOf(cfg), dataDir()].filter(existsSync).map((root) => realpathSync(root)),
      )
    } catch (error) {
      return true
    }
  }

  async function sendImage(
    chatId,
    src,
    replyId,
    _reserved?: undefined,
    opts: SendImageOptions = {},
  ) {
    if (isDisposed()) return null
    if (botOf()?.supports('image', roomOf(chatId)?.kind) === false) {
      if (opts.strict) throw new Error('这个平台不支持在当前会话发图片')
      return null
    }
    let url: string
    try {
      const cfg = getConfig()
      url = await mediaSource(cfg, checkSendableFile(cfg, src, false))
    } catch (error) {
      log.warn('图片发不出去：', error.message)
      if (opts.strict) throw error
      return null
    }
    const head = quote(chatId, replyId)
    try {
      return await sendSegments(chatId, [...head, { type: 'image', attrs: { url } }], '[图片]', {
        ...opts,
        throwOnError: true,
        ...(opts.strict && { queue: false }),
      })
    } catch (error) {
      if (!isDefiniteFailure(error)) {
        log.warn(`${chatId}：图片发送结果不确定，不再重发：`, error.message)
        if (opts.strict) throw new Error('图片可能已经发出去了，但网关没确认：' + error.message)
      }
      if (opts.strict) throw error
      return null
    }
  }

  function silenceTurn(chatId, reason = '她选择不说话') {
    log.info(`${chatId}：${reason}`)
    return { silent: true }
  }

  async function flushOutbox(maySend, onFlushed) {
    if (!outbox || botOf()?.status !== 'online') return { sent: 0, dropped: 0, left: 0 }
    return outbox.flush(
      (item) => {
        const tgt = targetOf(item.chatId)
        if (!tgt) throw Object.assign(new Error('补发目标无效'), { uncertain: true })
        return transmit(tgt, item.message, undefined)
      },
      maySend,
      onFlushed,
    )
  }

  return {
    targetOf,
    recordDeliveryTypes,
    reportDelivery,
    stripAcpSegments,
    sendSegments,
    settleOutboundFailed,
    quote,
    sendText,
    sendVoice,
    sendVoiceFile,
    sendFile,
    sendSticker,
    localImageBlocked,
    sendImage,
    sendReplyElements,
    silenceTurn,
    checkSendableFile,
    flushOutbox,
  }
}
