import type { InboundMessage } from '../../../src/types/adapter/adapter.ts'
import type { ConnectedBot as BotLike } from '../../../src/types/adapter/protocol.ts'

export function addressedToBot(bot: BotLike, message: InboundMessage, wakeWords: string[]) {
  if (message.type === 'private') return true
  const elements = message.elements ?? []
  if (
    bot.selfId &&
    elements.some(
      (el) =>
        (el.type === 'at' && el.attrs.type !== 'all' && String(el.attrs.id) === bot.selfId) ||
        (el.type === 'quote' &&
          el.children?.some(
            (child) => child.type === 'author' && String(child.attrs.id) === bot.selfId,
          )),
    )
  )
    return true
  if (elements.some((el) => el.type === 'at')) return false
  const text = elements.length
    ? elements
        .filter((el) => el.type === 'text')
        .map((el) => el.attrs.content)
        .join('')
    : message.content || ''
  return wakeWords.some((word) => word && text.includes(word))
}
