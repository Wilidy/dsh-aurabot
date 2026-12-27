export interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface TurnReceipt {
  ok: boolean
  silent?: boolean
  text?: string
  error?: string
  result?: { sent?: string; queuedTypes?: string[] }
  generationFailed?: boolean
  suppressed?: boolean
}

export interface TurnToken {
  signature?: string
  version?: number
  blocked?: boolean
  interrupted?: boolean
  toolsBlocked?: boolean
  delivery?: AbortController
  steerId?: string
  steerVersion?: number
  steerReadOnly?: boolean
}

export function acceptSupplement(token: TurnToken, version: number) {
  if (token.version !== version) return
  token.blocked = false
  token.delivery = new AbortController()
  token.toolsBlocked = token.steerReadOnly
}

export interface PushToSessionOptions {
  assertAuthorized?: () => void
  turnToken?: TurnToken
  onTurnEnd?: (receipt: TurnReceipt) => void
  onDelivered?: (...args: unknown[]) => unknown
  steer?: boolean
  steerVersion?: number
  queryText?: string
  extraSenders?: Array<string | number>
  authoritySenders?: string[]
  speakers?: Array<string | number>
  directRequester?: unknown
  messageId?: string
  taskSourceId?: string
  inputIds?: string[]
  quoteIds?: string[]
  archiveMessages?: Record<string, unknown>[]
  turnNotes?: string[]
  suppressDelivery?: boolean
  wantVoice?: boolean
}

export interface RunTurnInChatOptions {
  revisit?: { since: number; watchUserId: string; current: () => boolean }
  noTools?: boolean
  timeoutMs?: number
  userText?: string
  kind?: string
  suppressDelivery?: boolean
}

export interface ReceiveOwnerMessageOptions {
  text?: string
  image?: Buffer
  wav?: Buffer
  via?: string
  originId?: string
  assertAuthorized?: () => void
}

export interface RunSystemTurnOptions {
  maxOutputTokens?: number
  roomTarget?: import('../../../../src/types/core/target.ts').Target
  timeoutMs?: number
  noTools?: boolean
  key?: string
  presetId?: string
  level?: string
  model?: ModelSelection
}
