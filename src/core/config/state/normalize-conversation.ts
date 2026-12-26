import { inputWaitLimit, normalizeInputWait } from '../../../chat/policy/room-settings.ts'
import { DEFAULT_TIER_DAYS } from '../../../persona/memory-tiers.ts'
import { DEFAULTS } from '../shape/defaults.ts'
import { channelIdList } from '../../bot/id.ts'
import { isObj } from './shared.ts'
import type { AurabotConfig } from '../shape/defaults.ts'
import type { RawConfig } from './shared.ts'
import { BIG, num, bool, headerLines } from './normalize-values.ts'

export function normalizeConversation(c: AurabotConfig, rawMemory: RawConfig) {
  const g = c.group
  if (!isObj(c.chat)) c.chat = structuredClone(DEFAULTS.chat)
  c.chat.triggers = { ...DEFAULTS.chat.triggers, ...c.chat.triggers }
  for (const key of Object.keys(DEFAULTS.chat.triggers))
    c.chat.triggers[key] = bool(c.chat.triggers[key], DEFAULTS.chat.triggers[key])
  c.chat.seedHistory = bool(c.chat.seedHistory, true)
  c.chat.seedHistoryCount = num(c.chat.seedHistoryCount, 20, 1, BIG)

  c.chat.everyStep = 'auto'

  const dupRaw = c.chat.dupSimilarity as unknown
  c.chat.dupSimilarity =
    dupRaw === undefined || dupRaw === null || dupRaw === ''
      ? 0.45
      : Number.isFinite(Number(dupRaw))
        ? Math.min(1, Math.max(0, Number(dupRaw)))
        : 0.45
  delete c.chat['rescueFromThinking']
  delete (c.chat as RawConfig).retryEmptyReply
  c.chat.thinkingGuard = { enabled: bool(c.chat.thinkingGuard?.enabled, true) }
  c.chat.replyMarker = { enabled: bool(c.chat.replyMarker?.enabled, false) }

  c.chat.acpSanitize = {
    enabled: bool(c.chat.acpSanitize?.enabled, true),
    modelFallback: bool(c.chat.acpSanitize?.modelFallback, false),
    modelMaxChars: Math.round(num(c.chat.acpSanitize?.modelMaxChars, 800, 100, 4000)),
    modelTimeoutMs: Math.round(num(c.chat.acpSanitize?.modelTimeoutMs, 4000, 500, 15000)),
  }
  c.chat.maxInputWaitSec = inputWaitLimit(c.chat.maxInputWaitSec, DEFAULTS.chat.maxInputWaitSec)
  c.chat.inputWait = normalizeInputWait(c.chat.inputWait)
  c.chat.turnTimeoutMinutes = num(c.chat.turnTimeoutMinutes, 30, 0, 180)
  const extraction = c.memory.extractionModel
  const provider = typeof extraction?.provider === 'string' ? extraction.provider.trim() : ''
  const model = typeof extraction?.model === 'string' ? extraction.model.trim() : ''
  c.memory.extractionModel = provider && model ? { provider, model } : { provider: '', model: '' }
  c.memory.recallCount = num(c.memory.recallCount, 6, 0, BIG)

  c.memory.recallTotal = Math.round(num(c.memory.recallTotal, 0, 0, BIG))

  c.memory.recallMinRelevance = num(
    c.memory.recallMinRelevance,
    DEFAULTS.memory.recallMinRelevance,
    0,
    1,
  )
  c.memory.recallMode = c.memory.recallMode === 'trigger' ? 'trigger' : 'always'

  c.memory.retentionBase = Math.round(num(c.memory.retentionBase, 20, 1, 365))
  c.memory.recallTriggers = [
    ...new Set(
      (Array.isArray(c.memory.recallTriggers)
        ? c.memory.recallTriggers
        : String(c.memory.recallTriggers || '').split(/[\n,，;；]+/)
      )
        .filter((x) => typeof x === 'string')
        .map((x) => x.trim().slice(0, 40))
        .filter(Boolean),
    ),
  ].slice(0, 100)
  for (const k of [
    'dailyConsolidate',
    'reviewFallback',
    'chatImpression',
    'gistEnabled',
    'shortTerm',
    'followUp',
    'profileOnlyAcquainted',
  ])
    c.memory[k] = bool(c.memory[k], true)
  c.memory.dislikeSilence = num(c.memory.dislikeSilence, 0.85, 0, 1)
  c.memory.shortTermHours = num(c.memory.shortTermHours, 2, 0.1, BIG)
  c.memory.shortTermChars = Math.round(num(c.memory.shortTermChars, 150, 1, BIG))
  c.memory.recallHintMaxChars = Math.round(num(c.memory.recallHintMaxChars, 900, 300, 4000))
  for (const k of [
    'profileFieldChars',
    'profilePeople',
    'profileChars',
    'chatImpressionChars',
    'gistDays',
    'impressionDays',
    'gistDailyBatches',
  ])
    c.memory[k] = Math.round(num(c.memory[k], DEFAULTS.memory[k], 0, BIG))
  if (!isObj(c.memory.tierDays)) c.memory.tierDays = {}
  for (const k of Object.keys(DEFAULT_TIER_DAYS))
    c.memory.tierDays[k] = Math.round(num(c.memory.tierDays[k], DEFAULT_TIER_DAYS[k], 0, BIG))

  Object.defineProperty(c.memory, 'passiveGroups', {
    value: Object.freeze([]), configurable: true, enumerable: false, writable: true,
  })
  const keepUnset = rawMemory.keepChatlogDays === 0 && !rawMemory.keepChatlogSet
  c.memory.keepChatlogDays = keepUnset ? 7 : num(c.memory.keepChatlogDays, 7, -1, 3650)
  c.memory.keepChatlogSet = true
  c.memory.mergeGroups = bool(c.memory.mergeGroups, false)
  c.memory.residentMaxChars = num(c.memory.residentMaxChars, 1200, 200, 4000)
  c.memory.preferPersonal = bool(c.memory.preferPersonal, true)
  for (const k of ['instantCommands', 'groupMemory', 'searchRrf'])
    c.memory[k] = bool(c.memory[k], true)
  c.memory.sharing = rawMemory.sharing === 'off' || (!rawMemory.sharing && g.ownerBrief.enabled === false)
    ? 'off' : 'owner'
  c.memory.sharedGroups = channelIdList(rawMemory.sharedGroups ?? g.ownerBrief.groups)
  c.memory.sharedLines = num(rawMemory.sharedLines ?? g.ownerBrief.lines, 24, 1, 30)
  c.memory.crossContext = bool(c.memory.crossContext, false)
  c.memory.extractDailyBatches = Math.round(num(c.memory.extractDailyBatches, 24, 0, BIG))
  if (!isObj(c.memory.capacity)) c.memory.capacity = structuredClone(DEFAULTS.memory.capacity)
  for (const k of ['auto', 'event', 'diary'])
    c.memory.capacity[k] = Math.round(
      num(c.memory.capacity[k], DEFAULTS.memory.capacity[k], 0, BIG),
    )
  c.memory.eventExpireDays = num(c.memory.eventExpireDays, 90, -1, BIG)

  c.memory.compress = bool(c.memory.compress, true)
  c.memory.compressAfterDays = Math.round(num(c.memory.compressAfterDays, 14, 1, 365))
  if (!isObj(c.memory.vector)) c.memory.vector = structuredClone(DEFAULTS.memory.vector)
  const vector = c.memory.vector
  vector.enabled = bool(vector.enabled, false)
  vector.provider = ['siliconflow', 'ark', 'openai', 'ollama', 'custom'].includes(vector.provider)
    ? vector.provider
    : 'siliconflow'
  for (const k of ['baseUrl', 'model', 'apiKey']) vector[k] = String(vector[k] || '').trim()
  vector.baseUrl = vector.baseUrl.replace(/\/+$/, '')
  vector.dimensions = Math.round(num(vector.dimensions, 0, 0, 8192))
  vector.batchSize = Math.round(num(vector.batchSize, 10, 1, 64))
  vector.queryTimeoutMs = Math.round(num(vector.queryTimeoutMs, 3000, 500, 15000))
  vector.headers = headerLines(vector.headers)

  const rawVec = isObj(rawMemory.vector) ? rawMemory.vector : ({} as RawConfig)
  const declaredMode = String(rawVec.mode || '')
    .trim()
    .toLowerCase()

  const explicitMode =
    (declaredMode === 'remote' || declaredMode === 'local') && rawVec.modeExplicit !== false
  Object.defineProperty(vector, 'mode', {
    value: explicitMode ? declaredMode : vector.baseUrl ? 'remote' : 'local',
    enumerable: false,
    writable: true,
    configurable: true,
  })

  Object.defineProperty(vector, 'modeExplicit', {
    value: explicitMode,
    enumerable: false,
    writable: true,
    configurable: true,
  })
  if (!isObj(c.memory.rerank)) c.memory.rerank = structuredClone(DEFAULTS.memory.rerank)
  const rerank = c.memory.rerank
  rerank.enabled = bool(rerank.enabled, false)
  for (const k of ['baseUrl', 'model', 'apiKey']) rerank[k] = String(rerank[k] || '').trim()
  rerank.baseUrl = rerank.baseUrl.replace(/\/+$/, '').replace(/\/rerank$/i, '')
  rerank.model = rerank.model || DEFAULTS.memory.rerank.model
  rerank.topN = Math.round(num(rerank.topN, 20, 2, 50))
  rerank.timeoutMs = Math.round(num(rerank.timeoutMs, 2000, 500, 10_000))

  if (!isObj(c.memory.assoc)) c.memory.assoc = structuredClone(DEFAULTS.memory.assoc)
  c.memory.assoc.enabled = bool(c.memory.assoc.enabled, true)
  c.memory.assoc.minSim = num(c.memory.assoc.minSim, DEFAULTS.memory.assoc.minSim, 0.3, 0.95)
  c.memory.assoc.limit = Math.round(num(c.memory.assoc.limit, DEFAULTS.memory.assoc.limit, 1, 8))
  c.memory.assoc.recall = Math.round(num(c.memory.assoc.recall, DEFAULTS.memory.assoc.recall, 0, 5))

  c.memory.assoc.hops = Math.round(num(c.memory.assoc.hops, DEFAULTS.memory.assoc.hops, 0, 3))
  c.memory.assoc.hopDecay = num(c.memory.assoc.hopDecay, DEFAULTS.memory.assoc.hopDecay, 0.1, 1)

  c.memory.recallTotal = Math.round(num(c.memory.recallTotal, 0, 0, BIG))

  if (!isObj(c.memory.tierGrow)) c.memory.tierGrow = structuredClone(DEFAULTS.memory.tierGrow)
  c.memory.tierGrow.enabled = bool(c.memory.tierGrow.enabled, true)
  c.memory.tierGrow.perDay = num(c.memory.tierGrow.perDay, DEFAULTS.memory.tierGrow.perDay, 0, 0.2)
  c.memory.tierGrow.minHitDays = Math.round(
    num(c.memory.tierGrow.minHitDays, DEFAULTS.memory.tierGrow.minHitDays, 0, 60),
  )
  c.memory.tierGrow.cap = num(c.memory.tierGrow.cap, DEFAULTS.memory.tierGrow.cap, 0, 1)

  c.memory.tierGrow.assocPerHitDay = Math.round(
    num(c.memory.tierGrow.assocPerHitDay, DEFAULTS.memory.tierGrow.assocPerHitDay, 1, 20),
  )
  for (const key of ['tier2', 'tier3']) {
    if (!isObj(c.memory.tierGrow[key]))
      c.memory.tierGrow[key] = { ...DEFAULTS.memory.tierGrow[key] }
    c.memory.tierGrow[key].hitDays = Math.round(
      num(c.memory.tierGrow[key].hitDays, DEFAULTS.memory.tierGrow[key].hitDays, 0, 365),
    )
    c.memory.tierGrow[key].imp = num(
      c.memory.tierGrow[key].imp,
      DEFAULTS.memory.tierGrow[key].imp,
      0,
      1,
    )
  }

}
