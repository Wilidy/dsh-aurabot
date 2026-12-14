import { admitModelImages, type AdmissionOptions, type ModelPart } from '../message/media/admission.ts'
import { caller } from './caller.ts'
import { ModelUnavailable, modelFailure, noModels, requireModel } from './availability.ts'
import { runToolTurn, type ToolTurn } from './tool-turn.ts'
import { randomUUID } from 'node:crypto'
import { cleanText } from '../support/util/text.ts'
import { modelProxy } from './usage/proxy.ts'
import type { ChatRequest } from './usage/context.ts'
import { moduleLabel } from './usage/usage.ts'

type ModelReasoningOptions = Partial<Record<'refresh', any>>

export function defaultModel(dsh, cfg) {
  if (cfg?.model?.provider && cfg?.model?.model)
    return { provider: cfg.model.provider, model: cfg.model.model }
  try {
    const svc = dsh.get('agentDefaultModel')
    const sel = svc && typeof svc.currentSelection === 'function' ? svc.currentSelection() : null
    if (sel && sel.provider && sel.model) return { provider: sel.provider, model: sel.model }
  } catch (error) {}
  return null
}

const VISION_TTL = 10 * 60_000
const visionCache = new Map()

export function clearVisionCache() {
  visionCache.clear()
}

export async function modelVision(dsh, provider, model) {
  const key = `${provider}::${model}`
  const hit = visionCache.get(key)
  if (hit && Date.now() - hit.at < VISION_TTL) return hit.value
  let value = null
  try {
    const llm = dsh.llm || dsh.get('llm')
    if (llm && typeof llm.resolveModelInfo === 'function') {
      const info = await llm.resolveModelInfo(provider, model)
      const mods = info && info.inputModalities
      if (Array.isArray(mods)) value = mods.includes('image')
    }
  } catch (error) {}
  visionCache.set(key, { at: Date.now(), value })
  return value
}

export async function canSeeImages(dsh, cfg, target?) {
  const t = target && target.provider && target.model ? target : defaultModel(dsh, cfg)
  if (!t) return null
  return modelVision(dsh, t.provider, t.model)
}

const REASONING_TTL = 10 * 60_000
const reasoningCache = new Map()

const temperatureCache = new Map()

export function clearReasoningCache() {
  reasoningCache.clear()
  temperatureCache.clear()
}

function cacheReasoning(provider, model, value) {
  reasoningCache.set(`${provider}::${model}`, { at: Date.now(), value })
}

function temperatureUnsupported(provider, model) {
  const hit = temperatureCache.get(`${provider}::${model}`)
  if (!hit) return false
  if (Date.now() - hit.at > REASONING_TTL) {
    temperatureCache.delete(`${provider}::${model}`)
    return false
  }
  return true
}

export async function modelReasoning(
  dsh,
  provider,
  model,
  { refresh = false }: ModelReasoningOptions = {},
) {
  const key = `${provider}::${model}`
  const hit = reasoningCache.get(key)
  if (!refresh && hit && Date.now() - hit.at < REASONING_TTL) return hit.value
  let value = null
  try {
    const llm = dsh.llm || dsh.get('llm')
    if (llm && typeof llm.resolveModelInfo === 'function') {
      const info = await llm.resolveModelInfo(provider, model)
      const r = info && info.reasoning
      if (r && Array.isArray(r.efforts) && r.efforts.length) {
        value = {
          efforts: r.efforts.map((e) => String(e && e.id ? e.id : e)).filter(Boolean),
          ...(r.defaultEffort ? { default: String(r.defaultEffort) } : {}),
        }
        if (!value.efforts.length) value = null
      }
    }
  } catch (error) {
    value = null
  }
  cacheReasoning(provider, model, value)
  return value
}

export async function pickReasoningEffort(dsh, provider, model, want) {
  const llm = dsh.llm || dsh.get('llm')
  const canProbe = Boolean(llm && typeof llm.resolveModelInfo === 'function')
  const r = await modelReasoning(dsh, provider, model)
  if (!r) {
    if (!canProbe) return String(want || '') || undefined
    return undefined
  }
  const w = String(want || '')
  if (w && r.efforts.includes(w)) return w
  return r.default && r.efforts.includes(r.default) ? r.default : undefined
}

const isUnsupportedEffort = (error) => {
  const msg = String((error && (error.message || error.code)) || '')
  return /UNSUPPORTED_REASONING_EFFORT|does not support reasoning effort|reasoning effort/i.test(
    msg,
  )
}

const isUnsupportedTemperature = (error) => {
  const msg = String((error && (error.message || error.code)) || '')
  return /unsupported parameter[^\n]*temperature|temperature[^\n]*(?:not supported|unsupported|does not support)/i.test(
    msg,
  )
}

let lastEmpty = ''
export const lastEmptyInfo = () => lastEmpty

async function runStream(llm, params) {
  let out = ''
  const types: Record<string, any> = {}
  let finish = ''
  for await (const chunk of llm.stream(params)) {
    params.signal?.throwIfAborted()
    if (!chunk) continue
    types[chunk.type] = (types[chunk.type] || 0) + 1
    if (chunk.type === 'finish') finish = JSON.stringify(chunk.reason || {}).slice(0, 120)
    if (chunk.type === 'text-delta') out += chunk.text
    if (chunk.type === 'finish' && chunk.reason && chunk.reason.kind === 'error') {
      const f = chunk.reason.failure || {}
      const error = new Error('模型报错：' + (f.message || f.code || '未知'))
      if (f.code) (error as Error & { code?: string }).code = f.code
      throw error
    }
  }
  if (!out.trim()) lastEmpty = `结束原因 ${finish || '无'}，数据块 ${JSON.stringify(types)}`
  return out.trim()
}

export interface LlmParams {
  signal?: AbortSignal
  provider: string
  model: string
  system: string
  messages: unknown[]
  maxTokens: number
  sessionId: string
  temperature?: number
  reasoningEffort?: string
}

export interface AskModelHistoryItem {
  role: 'user' | 'assistant'
  text: string
}

export interface AskModelOptions {
  signal?: AbortSignal
  observeChat?: (request: ChatRequest) => void
  turn?: ToolTurn
  system?: string
  text: string
  history?: AskModelHistoryItem[]
  images?: Array<{ data: string; mediaType: string }>
  maxTokens?: number
  temperature?: number
  reasoningEffort?: string
  cfg?: unknown
  model?: { provider: string; model: string }
  module?: string
  usageTask?: string
  sessionId?: string
}

export async function askModel(dsh, o: AskModelOptions): Promise<string> {
  const signal = o.signal
  if (!signal) return requestModel(dsh, o)
  signal.throwIfAborted()

  let cancel: () => void
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
  })
  try {
    return await Promise.race([requestModel(dsh, o), aborted])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

async function requestModel(dsh, o: AskModelOptions): Promise<string> {
  const llm = dsh.llm || dsh.get('llm')
  if (!llm || typeof llm.stream !== 'function') throw new Error('宿主没有 llm 服务')

  const t =
    o.model && o.model.provider && o.model.model
      ? { provider: o.model.provider, model: o.model.model }
      : defaultModel(dsh, o.cfg)
  if (!t) throw new ModelUnavailable(noModels)
  await requireModel(dsh, t)
  o.signal?.throwIfAborted()
  try {
    return await generateModel(dsh, llm, o, t)
  } catch (error) {
    throw modelFailure(dsh, t.provider, error)
  }
}

async function generateModel(dsh, llm, o: AskModelOptions, t): Promise<string> {
  let content: ModelPart[] = [{ type: 'text', text: cleanText(o.text) }]
  for (const img of o.images || [])
    content.push({ type: 'image', data: img.data, mediaType: img.mediaType, name: 'aurabot-image' })

  if (content.length > 1) {
    const att = dsh.attachments || dsh.get('attachments')
    if (!att || typeof att.admitPromptContent !== 'function')
      throw new Error('宿主没有附件服务，看不了图')
    const { blocks: admitted } = await admitModelImages(dsh, content, {
      signal: o.signal,
      config: o.cfg as AdmissionOptions['config'],
    })
    if (!admitted.some((c) => c.type === 'image')) throw Error('没有可用的图片附件')
    content = admitted
    o.signal?.throwIfAborted()
  }
  const priorMessages = (o.history || []).map((item) => ({
    role: item.role,
    id: randomUUID(),
    content: [{ type: 'text', text: cleanText(item.text) }],
    source:
      item.role === 'assistant'
        ? { kind: 'model', provider: t.provider, model: t.model }
        : { kind: 'plugin', plugin: 'aurabot' },
  }))
  const messages = [
    ...priorMessages,
    { role: 'user', id: randomUUID(), content, source: { kind: 'plugin', plugin: 'aurabot' } },
  ]
  const base: LlmParams = {
    ...(o.signal && { signal: o.signal }),
    provider: t.provider,
    model: t.model,
    system: cleanText(o.system || ''),
    messages,
    maxTokens: o.maxTokens || 600,

    sessionId: o.sessionId || 'aurabot-background',
  }
  let temperature = o.temperature ?? 0.3
  let effort = await pickReasoningEffort(
    dsh,
    t.provider,
    t.model,
    o.reasoningEffort === undefined ? 'low' : o.reasoningEffort,
  )
  let widened = false
  let temperatureTried = false
  o.signal?.throwIfAborted()

  const proxy = modelProxy(
    llm,
    {
      module: moduleLabel(caller.getStore() || o.module || 'background'),
      task: o.usageTask,
      provider: t.provider,
      model: t.model,
    },
    o.observeChat,
  )
  if (o.turn?.available().length) {
    return runToolTurn(
      proxy,
      {
        ...base,
        ...(temperature !== undefined &&
          !temperatureUnsupported(t.provider, t.model) && { temperature }),
        ...(effort && { reasoningEffort: effort }),
      },
      o.turn,
    )
  }
  for (let attempt = 0; ; attempt++) {
    o.signal?.throwIfAborted()
    const params = { ...base }
    if (temperature !== undefined && !temperatureUnsupported(t.provider, t.model))
      params.temperature = temperature
    if (effort) params.reasoningEffort = effort
    try {
      const out = await runStream(proxy, params)
      o.signal?.throwIfAborted()

      if (out || widened) return out
      widened = true
      base.maxTokens = Math.max(base.maxTokens, Math.min(4000, base.maxTokens * 3))
    } catch (error) {
      o.signal?.throwIfAborted()
      if (!temperatureTried && temperature !== undefined && isUnsupportedTemperature(error)) {
        temperatureTried = true
        temperatureCache.set(`${t.provider}::${t.model}`, { at: Date.now() })
        temperature = undefined
        continue
      }
      if (attempt === 0 && effort && isUnsupportedEffort(error)) {
        cacheReasoning(t.provider, t.model, null)
        effort = undefined
        continue
      }
      throw error
    }
  }
}
