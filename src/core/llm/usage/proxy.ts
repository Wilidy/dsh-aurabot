import { AsyncLocalStorage } from 'node:async_hooks'
import { AURA_TOOL_PREFIX } from '../../../tools/index.ts'
import type { ChatRequest } from './context.ts'
import { moduleLabel, recordUsage, type RecordUsageOptions } from './usage.ts'

const directDispatch = new AsyncLocalStorage<boolean>()
type Usage = RecordUsageOptions['usage']
type Attribution = Omit<RecordUsageOptions, 'usage' | 'id' | 'at'>

async function* meter<T extends { type?: string; usage?: Usage; reason?: { failure?: unknown } }>(
  stream: AsyncIterable<T>,
  source: Attribution,
  onFailure?: (provider: string, error: unknown) => void,
) {
  let last: Usage
  try {
    for await (const chunk of stream) {
      if (chunk?.type === 'usage' && chunk.usage) last = chunk.usage
      if (chunk?.type === 'finish' && chunk.reason?.failure)
        onFailure?.(source.provider, chunk.reason.failure)
      yield chunk
    }
  } catch (error) {
    onFailure?.(source.provider, error)
    throw error
  } finally {
    if (last) recordUsage({ ...source, usage: last })
  }
}

export function modelProxy(llm, source: Attribution, observeChat?: (request: ChatRequest) => void) {
  return {
    stream: (params) => {
      observeChat?.(params)
      return meter<any>(directDispatch.run(true, () => llm.stream(params)), source)
    },
  }
}

function modelRequest(options) {
  const hidden = new Set<string>()
  const active = new Set<string>()
  for (const tool of options.tools ?? []) {
    if (!tool.name.startsWith(AURA_TOOL_PREFIX)) continue
    if (tool.deferLoading === true) hidden.add(tool.name)
    else active.add(tool.name)
  }
  const history = options.toolHistory
  if (history) {
    const excludeStale = ({ name }) => {
      if (name.startsWith(AURA_TOOL_PREFIX) && !active.has(name)) hidden.add(name)
    }
    history.tools.forEach(excludeStale)
    for (const update of history.updates) update.additions.forEach(excludeStale)
  }
  if (!hidden.size) return options

  const visible = ({ name }) => !hidden.has(name)
  const request = { ...options, tools: options.tools?.filter(visible) }
  if (history) {
    request.toolHistory = {
      ...history,
      tools: history.tools.filter(visible),
      updates: history.updates.map(update => ({
        ...update, additions: update.additions.filter(visible),
      })),
    }
    request.messages = options.messages.map(message => {
      if (message.role !== 'developer') return message
      const content = message.content.filter(block => !hidden.has(block.toolName))
      return content.length === message.content.length ? message : { ...message, content }
    })
  }
  return Object.freeze(request)
}

export function sessionStreamProxy(
  chatOfSession: (id: string) => string,
  parentOf?: (id: string) => string | undefined,
  observeChat?: (request: ChatRequest) => void,
  onFailure?: (provider: string, error: unknown) => void,
  stream?: (request: any) => AsyncIterable<any>,
) {
  function owningChat(id?: string) {
    const seen = new Set<string>()
    while (id && !seen.has(id)) {
      seen.add(id)
      const chat = chatOfSession(id)
      if (chat) return chat
      id = parentOf?.(id)
    }
  }
  return (options, next) => {
    let chat: string | undefined
    let request = options
    if (!directDispatch.getStore()) {
      try {
        chat = chatOfSession(options.sessionId)
        if (chat && /^(private|group|channel):/.test(chat)) {
          if (stream) request = modelRequest(options)
          observeChat?.(request)
        }
        if (!chat) chat = owningChat(parentOf?.(options.sessionId))
      } catch {}
    }
    const upstream = stream && request !== options
      ? directDispatch.run(true, () => stream(request))
      : next()
    return chat
      ? meter(upstream, {
          chat,
          module: moduleLabel(chat),
          provider: options.provider,
          model: options.model,
        }, onFailure)
      : upstream
  }
}

type HttpAttribution = Pick<RecordUsageOptions, 'module' | 'provider' | 'model' | 'task' | 'id'>

export function providerFetch(
  source: HttpAttribution,
  transport: typeof fetch = (...args) => globalThis.fetch(...args),
): typeof fetch {
  return async (input, init) => {
    const response = await transport(input, init)
    let settled = false
    function account(payload) {
      const u = payload?.usage ?? payload?.usageMetadata
      if (settled || !u || typeof u !== 'object') return
      const output = u.output_tokens ?? u.completion_tokens ?? u.candidatesTokenCount ?? 0
      const input =
        u.input_tokens ??
        u.prompt_tokens ??
        u.promptTokenCount ??
        (Number.isSafeInteger(u.total_tokens) ? Math.max(0, u.total_tokens - output) : 0)
      const cached =
        u.input_tokens_details?.cached_tokens ??
        u.prompt_tokens_details?.cached_tokens ??
        u.cachedContentTokenCount ??
        0
      if (input || output || cached) {
        recordUsage({
          ...source,
          usage: { inputTokens: input, outputTokens: output, cacheReadTokens: cached },
        })
        settled = true
      }
    }
    return new Proxy(response, {
      get(target, key) {
        if (key === 'json')
          return async () => {
            const json = await target.json()
            account(json)
            return json
          }
        if (key === 'text')
          return async () => {
            const raw = await target.text()
            if (raw.includes('"usage"') || raw.includes('"usageMetadata"')) {
              try {
                account(JSON.parse(raw))
              } catch {}
            }
            return raw
          }
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }
}
