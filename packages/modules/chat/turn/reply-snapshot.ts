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
  return {
    ...token,
    answeredIds: (state.answeredIds ??= new Set<string>()),
    get superseded() {
      return (
        token.superseded ||
        token.blocked ||
        token.backgroundValid?.() === false ||
        token.version !== version ||
        Boolean(!token.sent && token.expires && Date.now() >= token.expires)
      )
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
}
