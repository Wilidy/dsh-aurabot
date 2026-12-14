import { createImageReader } from './images.ts'
import { createQuoteResolver } from '../format/quote.ts'
import { elementBytes } from '../../../../src/core/net/index.ts'
import { fileLimitBytes } from '../../../../src/core/message/media/limits.ts'
import { groupImageBatches } from '../context/group-media.ts'
import { createGroupPromptBuilder } from '../context/group-prompt.ts'

export function createMessageMedia({
  currentMedia,
  getConfig,
  log,
  bot,
  store,
  groups,
  faces,
  activity,
  sentIds,
  assertActive,
  asr,
  quoteSource,
  personMeta,
}) {
  const { isBeforeMemoryReset, historyVisible } = store
  const { groupNames, groupBuf, groupRefs, groupEngagedRun } = groups

  const recentMediaOf = (chatId, userId?) =>
    currentMedia()
      ?.images.get(chatId, userId)
      .filter((item) => !isBeforeMemoryReset(chatId, item.userId, item.at)) ?? []

  const { imagesOf, animatedNote } = createImageReader({
    bot,
    getConfig,
    log,
    recentMediaOf,
    currentMedia,
  })

  async function groupName(gid) {
    if (groupNames.has(gid)) return groupNames.get(gid)
    try {
      const info = await bot()?.getGuild(String(gid))
      if (info?.name) groupNames.set(gid, info.name)
    } catch (error) {}
    return groupNames.get(gid) || gid
  }

  const quotes = createQuoteResolver({
    currentMedia,
    bot,
    log,
    selfId: () => activity.selfId,
    faceName: faces.nameOf,
    historyVisible,
    imagesOf,
    quoteSource,
  })

  const { info: quotedInfo, images: quoteImages } = quotes

  async function referenceImage(chat, source = 'last') {
    assertActive()
    const sourceAccount = currentMedia()
    let element
    if (String(source).startsWith('msg:')) {
      const match = /^msg:(-?[1-9]\d*):([1-9]\d*)$/.exec(source)
      const item =
        match &&
        recentMediaOf(chat.chatId).find(
          (x) => x.messageId === match[1] && x.imageIndex === Number(match[2]),
        )
      if (!item)
        throw new Error(
          '这张指定图片已过期、已被缓存淘汰或不在当前聊天中，请重新发送或引用目标原图；不会改用其他图片',
        )
      element = item.element
    } else if (source === 'quote') {
      const now = Date.now()
      const q = [...(sourceAccount?.quotes.values() || [])].findLast(
        (item) =>
          item.chatId === chat.chatId && item.ok && item.at <= now && now - item.at < 30 * 60_000,
      )
      element = q?.images.at(-1) || q?.stickers.at(-1)
    } else {
      element = recentMediaOf(chat.chatId).at(-1)?.element
    }
    if (!element)
      throw new Error(
        source === 'quote'
          ? '当前聊天没有可用的引用图片，请引用带图的消息再试'
          : '当前聊天最近半小时没有收到图片，请先发一张图',
      )
    const bytes = await elementBytes(element, bot(), {
      maxBytes: fileLimitBytes(getConfig()),
      allowLocal: false,
    })
    if (!sourceAccount || currentMedia() !== sourceAccount)
      throw Error('读取图片期间登录账号已改变')
    return bytes
  }

  async function repliedToBot(replyId, msg) {
    if (!replyId) return false
    if (sentIds.has(replyId)) return true
    const q = await quotedInfo(replyId, msg)
    return Boolean(q && q.ok && q.isBot)
  }

  async function recognize(el, messageId?, wav?, localOnly = false) {
    const service = asr?.()
    if (!service?.active()) return ''
    const current = bot()
    const input = wav
      ? { read: async () => wav }
      : current &&
        service.resolve(
          current.platform,
          current.id,
          { type: 'voice', attrs: { ...el.attrs, url: el.attrs?.url || el.attrs?.file } },
          messageId,
        )
    if (!input) return ''
    return (await service.recognize(input, localOnly)).text
  }
  async function transcribe(msg, wav?) {
    if (!msg.records?.length) return ''
    const text = await recognize(msg.records[0], msg.messageId, wav)
    return text ? '[语音] ' + text : '[语音未能识别，内容可能有误]'
  }
  const localTranscribe = (el) => recognize(el, undefined, undefined, true)

  async function freshGroupImages(fresh, room, chatId, refOffset, triggers) {
    const account = currentMedia()
    const batches = groupImageBatches(fresh, triggers)
    if (!batches.length) return { blocks: [], notes: [] }

    const primarySize = batches[0].reduce((n, entry) => n + entry.media.length, 0)
    let remaining = Math.min(room, Math.max(2, primarySize))
    const selected = new Map()
    const notes: string[] = []
    for (const batch of batches) {
      if (!remaining && selected.size) break
      const count = batch.reduce((n, entry) => n + entry.mediaCount, 0)
      let included = 0
      for (const entry of batch) {
        if (!remaining) break
        if (!account || currentMedia() !== account) throw Error('群聊登录账号已改变')
        const media = entry.media.slice(0, remaining)
        remaining -= media.length
        const images = await imagesOf({ media, chatId, messageId: entry.mid })
        const attachments = []
        for (const image of images) {
          const row = fresh.indexOf(entry) + 1 + refOffset
          attachments.push(
            { type: 'text', text: `[${row}] 第 ${image.index} 张图` },
            {
              type: 'image',
              data: image.data,
              mediaType: image.mediaType,
              name: image.name || `qq-${entry.uid}-${entry.mid}-${image.index}`,
            },
          )
        }
        const note = animatedNote(images)
        if (note && !notes.includes(note)) notes.push(note)
        selected.set(entry, attachments)
        included += images.length
      }
      const first = batch[0]
      const rows = batch.map((entry) => fresh.indexOf(entry) + 1 + refOffset).join('、')
      selected.set(first, [
        {
          type: 'text',
          text: `消息 [${rows}] 的图片，发送者 ${first.nick}(${first.uid})，共收到 ${count} 张，读取成功 ${included} 张。`,
        },
        ...(selected.get(first) || []),
      ])
    }
    return { blocks: fresh.flatMap((entry) => selected.get(entry) || []), notes }
  }

  const { groupPrompt } = createGroupPromptBuilder({
    currentMedia,
    scenes: groups.scenes,
    groupBuf,
    groupRefs,
    groupEngagedRun,
    groupName,
    platform: () => bot()?.platform,
    getSelfId: () => bot()?.selfId || activity.selfId,
    quotedInfo,
    quoteImages,
    freshGroupImages,
    personMeta,
  })

  return {
    recentMediaOf,
    groupName,
    quotes,
    referenceImage,
    repliedToBot,
    transcribe,
    localTranscribe,
    imagesOf,
    animatedNote,
    groupPrompt,
  }
}
