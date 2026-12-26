import { sessionKey } from '../context/context.ts'
import { withinQuoteBudget } from '../../../../src/core/pipeline/quote-fetch.ts'
import { flatHistory, historyBeforeTurn, sentLine } from '../history.ts'
import { clockLabel } from '../../../../src/chat/reply/index.ts'

export function createHistorySeed({ historySeeded, getConfig, store, targetOf, botOf, filterHistory, shownIn, log }) {
  async function seedHistoryOnce(sessionId, chat, content, currentIds: Set<string>, sent) {
    const key = sessionKey(sessionId)
    if (historySeeded.has(key)) return content
    historySeeded.add(key)
    try {
      const cfg = getConfig()
      if (!cfg.enabled) return content
      if ((store.rejection?.(chat.chatId)?.failures || 0) >= 2 || !cfg.chat?.seedHistory) return content
      const count = Math.min(50, Math.max(1, Number(cfg.chat?.seedHistoryCount) || 20))
      const tgt = targetOf(chat.chatId)
      if (!tgt) return content
      const bot = botOf()
      if (!bot) return content
      const list = await withinQuoteBudget(() => bot.getMessageList(tgt.id, {
        address: tgt.kind === 'private' ? 'user' : 'channel',
        channelType: tgt.kind,
        limit: Math.min(100, count + currentIds.size),
      }))
      if (!Array.isArray(list)) return content
      const sentIds = new Set(sent.map((row) => row.id))
      const combined = list.filter((row) => !sentIds.has(String(row.id)))
      const previous = historyBeforeTurn([...combined, ...sent], currentIds)
      const lines = filterHistory(chat.chatId, previous).slice(-count).flatMap((row) => {
        if (!sentIds.has(row.id))
          return flatHistory([row], bot.selfId, { channelType: tgt.kind, clockLabel })
        shownIn.set(row, key)
        return [sentLine(row)]
      })
      if (!lines.length) return content
      log.info(`${chat.chatId}：新会话，补看最近 ${lines.length} 条历史`)
      const block = `【你刚上线，先补看最近 ${lines.length} 条${tgt.kind === 'private' ? '私聊' : tgt.kind === 'channel' ? '频道' : '群'}记录】\n${lines.join('\n')}\n【补看结束，接着回下面这条】`
      return [{ type: 'text', text: block }, ...content]
    } catch (error) {
      log.debug?.('补历史失败（不影响正常回复）：', error.message)
      return content
    }
  }

  return { seedHistoryOnce }
}
