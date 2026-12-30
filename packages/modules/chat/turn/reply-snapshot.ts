import { linkReceipt } from '../../../../src/core/message/receipt.ts'
export function replySenders(state) {
  return [...new Set([...(state.senders || []), ...(state.authoritySenders || [])])]
}

export function replyAuthor(state): string | undefined {
  return (
    state.directRequester?.uid ||
    (state.senders?.size === 1 ? state.senders.values().next().value : undefined)
  )
}

export function replySnapshot(token, state) {
  if (!token) return token
  const version = token.version
  const snapshot = {
    ...token,
    answeredIds: (state.answeredIds ??= new Set<string>()),
    get superseded() {
      const invalid = token.superseded || token.blocked ||
        token.backgroundValid?.() === false || token.version !== version
      if (invalid) {
        if (!token.sent) token.onDiscard?.('轮次已失效或被替代')
        return true
      }
      if (!token.sent && token.expires && Date.now() >= token.expires) {
        token.onDiscard?.('处理超时')
        return true
      }
      return false
    },
    set sending(value) {
      token.sending = value
    },
    get sending() {
      return token.sending
    },
    get sent() {
      return token.sent
    },
    set sent(value) {
      token.sent = value
    },
  }
  linkReceipt(token, snapshot)
  return snapshot
}
