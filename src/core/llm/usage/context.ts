import { currentPromptSources } from '../../../security/leak-guard.ts'
import { AURA_TOOL_PREFIX } from '../../../tools/index.ts'
import type { ToolCounts } from '../../module/kernel/chat-tools.ts'

interface RequestTool {
  name: string
  description?: string
  parameters?: unknown
}

export interface ChatRequest {
  sessionId?: string
  tools?: readonly RequestTool[]
  messages?: readonly unknown[]
  system?: string
}

export function estimateText(text: string) {
  let units = text.length
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 127) units++
  }
  return Math.ceil(units / 4)
}

export function estimateDefinition({ name, description, parameters }: RequestTool) {
  return estimateText(JSON.stringify({ name, description, parameters }))
}

function contentTokens(content: unknown): number {
  if (typeof content === 'string') return estimateText(content)
  if (!Array.isArray(content)) return 0
  let tokens = 0
  for (const block of content) {
    if (typeof block === 'string') tokens += estimateText(block)
    else if (typeof block?.text === 'string') tokens += estimateText(block.text)
    else if (block?.type === 'tool-call')
      tokens += estimateText(JSON.stringify({ name: block.name, arguments: block.arguments }))
  }
  return tokens
}

export type ChatParts = Record<
  'system' | 'persona' | 'speakers' | 'history' | 'other',
  number
> & Partial<Record<'definitions' | 'results' | 'tools', number>>

function measure(request: ChatRequest, registered: Set<string>, counts?: ToolCounts, persona = '', dialogue = true) {
  const parts: ChatParts = { system: 0, persona: 0, speakers: 0, history: 0, results: 0, other: 0 }
  const countPersona = (text: unknown) => {
    if (persona && typeof text === 'string' && text.includes(persona))
      parts.persona += estimateText(persona)
  }
  countPersona(request.system)
  let systemTokens = contentTokens(request.system)
  let messageTokens = 0
  let otherToolTokens = 0
  let toolTokens = 0
  const visible = new Set<string>()
  for (const message of request.messages || []) {
    if (!message || typeof message !== 'object' || !('content' in message)) continue
    const size = contentTokens(message.content)
    const role = 'role' in message ? message.role : ''
    const source = (message as { source?: { kind?: string } }).source?.kind
    if (role === 'system') {
      systemTokens += size
      if (Array.isArray(message.content))
        for (const block of message.content) countPersona(block?.text ?? block)
      else countPersona(message.content)
      continue
    }
    messageTokens += size
    if (role === 'assistant') parts.history += size
    else if (role === 'tool') parts.results += size
    else if (role === 'developer' || source === 'runtime-context' || source === 'time-context')
      parts.system += size
    else if (
      dialogue && role === 'user' &&
      (!source || source === 'aurabot' || source === 'plugin' || source === 'user')
    ) {
      const blocks = Array.isArray(message.content) ? message.content : [message.content]
      let spoken = 0
      for (const block of blocks) {
        const text = typeof block === 'string' ? block : block?.text
        if (typeof text !== 'string') continue
        if (!text.includes('<message')) {
          if (source !== 'aurabot') spoken += estimateText(text)
          continue
        }
        for (const match of text.matchAll(/<message\b([^>]*)>([\s\S]*?)<\/message>/g)) {
          if (!/\brole="bot"/.test(match[1])) spoken += estimateText(match[2])
        }
      }
      parts.speakers += Math.min(spoken, size)
      parts.other += Math.max(0, size - spoken)
    } else parts.other += size
  }
  for (const { name, description, parameters } of request.tools || []) {
    const size = estimateDefinition({ name, description, parameters })
    if (name.startsWith(AURA_TOOL_PREFIX)) {
      visible.add(name)
      registered.add(name)
      toolTokens += size
    } else otherToolTokens += size
  }
  parts.persona = Math.min(parts.persona, systemTokens)
  parts.system += systemTokens - parts.persona
  parts.definitions = toolTokens + otherToolTokens
  const inputTokens = systemTokens + messageTokens + toolTokens + otherToolTokens
  return {
    at: Date.now(),
    parts,
    registered: registered.size,
    available: visible.size,
    ...(counts && visible.size ? counts : {}),
    toolTokens,
    systemTokens,
    messageTokens,
    inputTokens,
    toolShare: inputTokens ? toolTokens / inputTokens : null,
  }
}

export function estimateRequestParts(request: ChatRequest, persona = '', dialogue = false) {
  try {
    return measure(request, new Set(), undefined, persona, dialogue).parts
  } catch {
    return undefined
  }
}

export function createContextUsage(
  registeredNames: () => Iterable<string>,
  toolCounts?: (sessionId: string) => ToolCounts | undefined,
  personaFor?: (sessionId: string) => string,
  ownerFor?: (sessionId: string) => string,
) {
  let latest: ReturnType<typeof measure> | undefined
  let latestOwner = ''
  const pending = new Map<string, { owner: string; parts: ChatParts }>()
  function observe(request: ChatRequest) {
    if (!Array.isArray(request.messages)) return
    try {
      const persona =
        currentPromptSources()?.system.get('aurabot_persona') ||
        personaFor?.(request.sessionId || '')
      latestOwner = ownerFor?.(request.sessionId || '') || ''
      latest = measure(
        request,
        new Set(registeredNames()),
        toolCounts?.(request.sessionId || ''),
        persona,
      )
      return latest.parts
    } catch {
      return undefined
    }
  }
  return {
    observe,
    remember(id: string, parts?: ChatParts) {
      pending.delete(id)
      if (parts) pending.set(id, { owner: latestOwner, parts })
      if (pending.size > 512) pending.delete(pending.keys().next().value)
    },
    settle(session, event) {
      const parts = pending.get(session.id)?.parts
      pending.delete(session.id)
      if (parts) return parts
      try {
        const header = session.requestHeader?.()
        const messages = session.deriveMessages?.()
        if (!header || !Array.isArray(messages)) return
        const last = messages.at(-1)
        const appended = event.type === 'assistant/message' && last?.role === 'assistant'
        return observe({
          sessionId: session.id,
          system: header.config?.system,
          tools: header.tools,
          messages: appended ? messages.slice(0, -1) : messages,
        })
      } catch {
        return undefined
      }
    },
    reset(keys: Set<string>) {
      if (keys.has(latestOwner)) latest = undefined
      for (const [id, entry] of pending) {
        if (keys.has(entry.owner)) pending.delete(id)
      }
    },
    latest: () => latest,
  }
}
