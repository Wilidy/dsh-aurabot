import { voiceUrl } from '../../../../src/core/message/element/voice-element.ts'
import { isOwnerRoom } from '../../../../src/core/config/owners.ts'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanOutboundText } from '../../../../src/chat/reply/index.ts'
import { chatFileRoots } from '../../../../src/core/config/workspace.ts'
import { activeCapture, failStore } from '../context/context.ts'
import { dataDir } from '../../../../src/core/store/index.ts'
import { assertPublicUrl, fetchImage } from '../../../../src/core/net/index.ts'
import { isLanFile } from '../../../../src/core/net/lan-file.ts'
import { roomOf } from '../../../../src/core/bot/room.ts'
import { reallySent } from '../../../../src/core/message/receipt.ts'
import { isDefiniteFailure } from '../../../../src/core/bot/delivery.ts'

type SendImageOptions = Record<string, any>

export const externalMedia = (s: unknown) =>
  /^(?:https?:\/\/|base64:\/\/|data:[\w.+/-]+;base64,)/i.test(String(s))

export function createMediaSender({
  isDisposed, sendSegments, getConfig, log, quote, targetOf, botOf, cleaningFor, transmit, bump,
  outputScope, stickers,
}) {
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
    [...chatFileRoots(cfg), ...(Array.isArray(cfg?.files?.dirs) ? cfg.files.dirs : [])]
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

  return {
    voicePart, sendVoiceFile, sendFile, sendSticker, localImageBlocked, sendImage,
    sendReplyElements, checkSendableFile,
  }
}
