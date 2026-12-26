export function stageInput(state, id: string, sender, opts, messageId: string) {
  const pending = state.stagedInputs ??= new Map()
  pending.set(id, {
    senders: [sender, ...(opts.extraSenders || [])].filter(Boolean).map(String),
    authority: opts.authoritySenders || [],
    requester: opts.directRequester || null,
    messageId, taskSourceId: opts.taskSourceId,
  })
}

export function acceptInput(state, id: string) {
  const input = state.stagedInputs?.get(id)
  if (!input) return false
  state.stagedInputs.delete(id)
  const accepted = state.accepted ??= new Set<string>()
  if (!accepted.size) state.authoritySenders = []
  for (const sender of input.senders) accepted.add(sender)
  state.senders = new Set(accepted)
  state.toolRound ??= Symbol()
  state.authoritySenders = [...new Set([...(state.authoritySenders || []), ...input.authority])]
  state.directRequester = input.requester
  state.messageId = input.messageId
  state.taskSourceId = input.taskSourceId
  return true
}

export function actors(state): string[] {
  return [...(state?.accepted ?? state?.senders ?? [])]
}

export function participants(state): string[] {
  return [...new Set([...actors(state), ...(state?.authoritySenders || [])])]
}

export function currentInput(state) {
  const token = state?.turnToken
  return Boolean(state && !token?.blocked && !token?.superseded && !token?.toolsBlocked &&
    (state.directOwner || state.accepted?.size))
}
