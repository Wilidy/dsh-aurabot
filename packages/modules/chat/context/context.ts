import { replyMessageFrames } from '../../../../src/chat/reply/format/messages.ts'

import { AsyncLocalStorage } from 'node:async_hooks'
import { extractMarkedReply } from '../../../../src/chat/reply/context/reply-marker.ts'

export {
  WORKSPACE_DIR,
  WORKSPACE_TITLE,
  TOOL_WORKSPACE_DIR,
  TOOL_WORKSPACE_TITLE,
  workspaceDirOf,
  toolWorkspaceDirOf,
  allWorkspaceDirsOf,
} from '../../../../src/core/config/workspace.ts'
export const QUOTE_FORWARD_MAX_CHARS = 1200
export const SOURCE_KIND = 'aurabot'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const sessionKey = (id) => {
  const s = String(id ?? '')
  return s.startsWith('session-') ? s.slice(8) : s
}

export interface OutSegment {
  type: string
  attrs?: Record<string, any>
  children?: OutSegment[]
}
export type OutMessage = OutSegment[]

export interface CapturedSend {
  chatId: string
  note: string
  message: OutMessage
}

export interface OutputScope {
  chatId: string
  sources: import('../../../../src/security/leak-guard.ts').PromptSources
  incomingReply?: boolean
  replyToken?: {
    replyTo?: string
    superseded?: boolean
    replySenders?: Set<string>
    delivery?: AbortController
  }
  sent: number
  bubbles?: string[]
  messageIds?: string[]
  receipts?: { mid: string; text: string }[]
  textChanged?: boolean
  sentTypes: Set<string>
  queuedTypes: Set<string>
  blocked: boolean
  allowPromptEcho: boolean
}

export interface ReplyWait {
  timer: NodeJS.Timeout
  reject: (error: Error) => void
}

export interface MountedRec {
  agent: any
  chat: any
  level: string
  chatId: string
  offs: Array<() => void>
  toolsKey: string
  toolRound?: symbol
}

export type ContentBlock = {
  type: string
  text?: string
  data?: string | Buffer
  mediaType?: string
  name?: string
}

export interface GroupPromptResult {
  text: string
  query: string
  speakers: string[]
  directRequester: any
  images: any[]
  turnNotes?: string[]
  archiveMessages: Array<{ role: 'user'; text: string; speakerId: string; at?: number; id: string }>
  freshCount: number
}

export type CapturedList = CapturedSend[] & { closed?: boolean }

export const captureStore = new AsyncLocalStorage<CapturedList>()

export const activeCapture = (): CapturedList | null => {
  const cap = captureStore.getStore()
  return cap && !cap.closed ? cap : null
}

export const simulationStore = new AsyncLocalStorage<boolean>()
export const failStore = new AsyncLocalStorage<string[]>()
export function assistantReplyText(message, requireMarker = false) {
  if (!Array.isArray(message?.content)) return ''
  const text = message.content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
  return replyMessageFrames(requireMarker ? extractMarkedReply(text).text : text)
}

export { reallySent } from '../../../../src/core/message/receipt.ts'

export function chatImageRefs(segs, cap = 4) {
  const out = []
  for (const s of Array.isArray(segs) ? segs : []) {
    if (s?.type !== 'image') continue
    const d = s.data ?? {}
    let appid = ''
    let fileid = ''
    try {
      const u = new URL(String(d.url ?? ''))
      appid = u.searchParams.get('appid') ?? ''
      fileid = u.searchParams.get('fileid') ?? ''
    } catch (error) {}
    if (!appid || !fileid) continue
    out.push({ appid, fileid, ...(d.file ? { file: String(d.file).slice(0, 80) } : {}) })
    if (out.length >= cap) break
  }
  return out
}
