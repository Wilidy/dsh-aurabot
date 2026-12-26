import { timeZoneId } from '../../support/time/time-zone.ts'
import { normalizeVolcanoCloneModel } from '../shape/volcano.ts'
import { normalizeRanges } from '../../bot/adapter-range.ts'
import { normalizeAdapterChats } from '../adapter-chat.ts'
import { isPluginImageProvider } from '../shape/imagegen.ts'
import { LEGACY_SATORI_PLATFORMS } from './satori-platform.ts'
import { migratePermissions, fileGrants } from '../permissions.ts'
import { proxyOptions } from '../github-mirrors.ts'
import { normalizeProactiveAccounts } from '../../../chat/proactive-settings.ts'
import { defaultPatterns, usesPreviousDefaultPatterns } from '../shape/outbound-patterns.ts'
import { mediaLimits } from '../../message/media/limits.ts'
import { ownersOf } from '../owners.ts'
import { normalizePools } from './key-pool.ts'
import type { RawPools } from './key-pool.ts'
import { normalizeMemberFilter } from '../../../chat/inbound/filter/member-filter.ts'
import { normalizeChatEfforts } from '../chat-effort.ts'
import { normalizeChatModels } from '../chat-model.ts'
import { normalizeCommandOverrides } from '../../pipeline/overrides.ts'
import { inputWaitLimit, normalizeInputWait, normalizeRoomSettings } from '../../../chat/policy/room-settings.ts'
import { DEFAULT_GROUP_POLICY } from '../../../chat/policy/rules/group.ts'
import { LEVELS } from '../../../chat/policy/rules/access.ts'
import { DELEGATED_COMMANDS, isDelegatedCommandKey } from '../../../chat/policy/rules/delegation.ts'
import { DEFAULT_TIER_DAYS } from '../../../persona/memory-tiers.ts'
import { normalizeEmotions } from '../../../persona/emotions.ts'
import {
  allowNewOwnerChats,
  validInboundAccess,
} from '../../../chat/inbound/filter/global-access.ts'
import { DEFAULTS } from '../shape/defaults.ts'
import { channelIdList, chatIdList } from '../../bot/id.ts'
import { sandboxAdapterId } from '../../bot/sandbox.ts'
import { migrateSandbox } from './sandbox.ts'
import { oneBotModule } from './onebot.ts'
import { migrateOneBot } from './migrate-onebot.ts'
import { deepMerge, isObj } from './shared.ts'
import type { AurabotConfig, NoticeWorkspace } from '../shape/defaults.ts'
import type { RawConfig } from './shared.ts'

const BIG = 1e6
const num = (v: unknown, d: number, lo: number, hi: number): number => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d
}
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d)
const hhmm = (v: unknown, d: string): string => (/^\d{1,2}:\d{2}$/.test(String(v)) ? String(v) : d)

const dateKey = (v: unknown): string => {
  const s = String(v ?? '').trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return ''
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.getUTCFullYear() === Number(m[1]) &&
    d.getUTCMonth() === Number(m[2]) - 1 &&
    d.getUTCDate() === Number(m[3])
    ? s
    : ''
}

const headerLines = (v: unknown): string => {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map((x) => String(x ?? '')).join('\n')
  if (isObj(v))
    return Object.entries(v)
      .map(([k, x]) => `${k}: ${x ?? ''}`)
      .join('\n')
  return v == null ? '' : String(v)
}

const bodyText = (v: unknown): string => {
  if (typeof v === 'string') return v
  if (isObj(v) || Array.isArray(v)) return JSON.stringify(v, null, 2)
  return v == null ? '' : String(v)
}

function normalizeNotice(v: unknown): AurabotConfig['notice'] {
  const o = isObj(v) ? v : {}
  const out: AurabotConfig['notice'] = {
    enabled: bool(o.enabled, true),
    approval: bool(o.approval, true),
    question: bool(o.question, true),
    windowSec: 8,
    workspaces: {},
  }

  const winSec = Number(o.windowSec)
  out.windowSec = Number.isFinite(winSec) ? Math.min(60, Math.max(1, Math.round(winSec))) : 8
  const ws = isObj(o.workspaces) ? o.workspaces : {}
  for (const [key, val] of Object.entries(ws)) {
    const path = String(key || '').trim()
    if (!path) continue
    const w = isObj(val) ? val : {}
    const item: NoticeWorkspace = {}
    if (typeof w.approval === 'boolean') item.approval = w.approval
    if (typeof w.question === 'boolean') item.question = w.question
    out.workspaces[path] = item
  }
  return out
}

export function normalize(raw: RawConfig | null | undefined): AurabotConfig {
  const c = deepMerge<AurabotConfig>(DEFAULTS, raw)
  migrateOneBot(c)
  const oneBot = c.ext?.[oneBotModule]
  if (Array.isArray(oneBot?.instances)) {
    oneBot.instances = oneBot.instances.map((row) => {
      if (!isObj(row)) return row
      const config = isObj(row.config) ? row.config : {}
      return { ...row, config: { connectionMode: 'external', ...config } }
    })
  }
  migrateSandbox(c)
  if (isObj(raw?.imageGen) && raw.imageGen.apiKey && !raw.imageGen.baseUrl) c.imageGen.baseUrl = ''

  const market = isObj(c.ext?.market) ? c.ext.market : undefined
  c.github = proxyOptions(isObj(raw?.github) ? raw.github : market)
  if (market) {
    const { proxyEnabled, proxies, ...settings } = market
    c.ext = { ...c.ext, market: settings }
  }
  const rawMemory = isObj(raw?.memory) ? raw.memory : ({} as RawConfig)
  c.enabled = bool(c.enabled, false)
  c.debug = bool(c.debug, false)

  const prefixes = Array.isArray(c.commandPrefixes) ? c.commandPrefixes : []
  const cleaned = []
  for (const item of prefixes) {
    if (item === null) {
      if (!cleaned.includes(null)) cleaned.push(null)
      continue
    }
    const p = String(item ?? '').trim()
    if (p && !cleaned.includes(p)) cleaned.push(p)
  }
  c.commandPrefixes = cleaned.length ? cleaned : [null, '/']
  c.middlewareAfterCommand = bool(c.middlewareAfterCommand, false)
  c.conversationContext = {
    enabled: bool(c.conversationContext?.enabled, false),
  }
  if (!isObj(c.persona)) c.persona = structuredClone(DEFAULTS.persona)
  delete (c.persona as RawConfig).bindings
  c.owners = ownersOf(raw || {})
  c.approvalNotify = bool(c.approvalNotify, true)
  c.notice = normalizeNotice(raw?.notice)
  c.approvalViaChat = bool(c.approvalViaChat, true)

  const approvalSec = Number(c.approvalTimeoutSec)
  c.approvalTimeoutSec = Number.isFinite(approvalSec)
    ? Math.min(1800, Math.max(30, Math.round(approvalSec)))
    : 300

  c.workspaceDir = String(c.workspaceDir || '').trim()
  if (c.workspaceDir && !/^([a-zA-Z]:[\\/]|\/)/.test(c.workspaceDir)) c.workspaceDir = ''
  c.media = mediaLimits(c.media)
  delete (c.model as Record<string, unknown>).vision
  c.ownerLevel = LEVELS.includes(c.ownerLevel) ? c.ownerLevel : 'full'
  c.permissions = migratePermissions(c.permissions, raw?.permissionVersion)
  c.permissionVersion = DEFAULTS.permissionVersion
  c.delegatedFiles = fileGrants(c.delegatedFiles)
  delete (c as RawConfig).longTasks
  delete (c as RawConfig).forceDelegation
  if (raw?.delegateAdminHost === true && Number(raw.permissionVersion ?? 0) < 3 &&
      !c.permissions.level4.includes('harness')) c.permissions.level4.push('harness')
  for (const key of ['delegateAdminHost', 'taskStrategy', 'subagentBackground']) delete (c as RawConfig)[key]
  c.delegatedTaskMinutes = Math.max(1, Math.min(1440, Math.round(Number(c.delegatedTaskMinutes) || 180)))
  c.timeZone = timeZoneId(c.timeZone)
  const minutes = Number(c.modelAlerts?.minutes)
  c.modelAlerts = {
    enabled: c.modelAlerts?.enabled !== false,
    minutes: Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440 ? minutes : 60,
  }
  c.chatModels = normalizeChatModels(c.chatModels)
  c.chatEfforts = normalizeChatEfforts(c.chatEfforts)
  delete (c as RawConfig).whitelistLevel
  delete (c as RawConfig).profilePerms
  delete (c as RawConfig).capabilityAllow
  const commandKeys = [
    ...new Set([
      ...DELEGATED_COMMANDS,
      ...Object.keys(c.commandAllow || {}).filter(isDelegatedCommandKey),
    ]),
  ]
  c.commandAllow = Object.fromEntries(
    commandKeys.map((key) => {
      const ids = Array.isArray(c.commandAllow?.[key]) ? c.commandAllow[key] : []
      return [key, chatIdList(ids)]
    }),
  )
  c.allow = {
    private: chatIdList(c.allow.private),
    groups: channelIdList(c.allow.groups),
  }

  c.consoleNetwork = { ...DEFAULTS.consoleNetwork }
  if (!isObj(c.files)) c.files = structuredClone(DEFAULTS.files)
  if (!isObj(c.security)) c.security = structuredClone(DEFAULTS.security)
  c.security.lanFileDirectory =
    typeof c.security.lanFileDirectory === 'string' ? c.security.lanFileDirectory.trim() : ''
  c.security.dangerConfirm = bool(c.security.dangerConfirm, true)
  delete (c.security as RawConfig).downloadMaxMB
  c.security.ssrfMode = c.security.ssrfMode === 'loose' ? 'loose' : 'strict'

  if (!isObj(c.browser)) c.browser = structuredClone(DEFAULTS.browser)
  c.browser.useDshSidebar = bool(c.browser.useDshSidebar, false)
  c.browser.executablePath = String(c.browser.executablePath || '').trim()
  c.browser.idleMinutes = num(c.browser.idleMinutes, 10, 1, 1440)
  c.browser.enableSearchTools = bool(c.browser.enableSearchTools, true)
  c.update = { channel: c.update?.channel === 'stable' ? 'stable' : 'development' }
  c.files.enabled = bool(c.files.enabled, true)
  c.files.folderEnabled = bool(c.files.folderEnabled, true)
  const legacyDownloadLimit = isObj(raw?.security) ? raw.security.downloadMaxMB : undefined
  const configuredLimit = isObj(raw?.files) ? raw.files.maxMB : undefined
  c.files.maxMB = num(
    configuredLimit == null || configuredLimit === 50
      ? (legacyDownloadLimit ?? configuredLimit)
      : configuredLimit,
    50,
    1,
    2048,
  )
  c.files.imageByPath = bool(c.files.imageByPath, true)
  c.files.dirs = (
    Array.isArray(c.files.dirs) ? c.files.dirs : String(c.files.dirs || '').split(/[\n,，;；]+/)
  )
    .map((s) => String(s).trim())
    .filter((s) => /^([a-zA-Z]:[\\/]|\/)/.test(s))
    .slice(0, 20)
  const g = c.group
  Reflect.deleteProperty(g, 'privateCommandsEnabled')
  Reflect.deleteProperty(g, 'disabledGroups')
  Reflect.deleteProperty(g, 'moduleOnlyGroups')
  delete (c as RawConfig).wakeWords
  delete (g as RawConfig).wakeWords
  delete (g as RawConfig).interests
  delete (g as RawConfig).minRelevance
  delete (g as RawConfig).minRecentMessages
  delete (g as RawConfig).activeWindowSec
  g.proactiveEnabled = bool(g.proactiveEnabled, true)
  g.engagedEnabled = typeof g.engagedEnabled === 'boolean' ? g.engagedEnabled : null
  g.interjectChance = num(g.interjectChance, DEFAULT_GROUP_POLICY.interjectChance, 0, 1)
  g.cooldownSec = num(g.cooldownSec, DEFAULT_GROUP_POLICY.cooldownSec, 0, BIG)
  g.maxPerHour = num(g.maxPerHour, DEFAULT_GROUP_POLICY.maxPerHour, 0, BIG)
  g.mustMaxPerHour = num(g.mustMaxPerHour, 100, 0, BIG)
  if (!Array.isArray(g.quietHours) || g.quietHours.length !== 2)
    g.quietHours = DEFAULT_GROUP_POLICY.quietHours
  g.quietHours = g.quietHours.map((h) => num(h, 0, 0, 23))

  const clockHour = (v: unknown): string | null => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim())
    if (!m) return null
    const h = Number(m[1])
    const mi = Number(m[2])
    if (!(h >= 0 && h <= 23 && mi >= 0 && mi <= 59)) return null
    return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0')
  }
  g.guestQuietFrom = clockHour(g.guestQuietFrom)
  g.guestQuietTo = clockHour(g.guestQuietTo)
  if (!g.guestQuietFrom || !g.guestQuietTo || g.guestQuietFrom === g.guestQuietTo) {
    g.guestQuietFrom = null
    g.guestQuietTo = null
  }
  delete g.guestQuietHours
  if (!isObj(g.overrides)) g.overrides = {}
  for (const o of Object.values(g.overrides)) {
    if (!isObj(o)) continue
    for (const key of ['proactiveEnabled', 'engagedEnabled']) {
      if (typeof o[key] !== 'boolean') delete o[key]
    }
  }
  if (!isObj(g.ownerBrief)) g.ownerBrief = { enabled: true, lines: 24, groups: [] }
  g.ownerBrief.enabled = bool(g.ownerBrief.enabled, true)
  g.ownerBrief.lines = num(g.ownerBrief.lines, 24, 1, 30)
  g.ownerBrief.groups = channelIdList(g.ownerBrief.groups)

  g.ownerTools = ['members', 'owner'].includes(g.ownerTools) ? g.ownerTools : 'off'
  Reflect.deleteProperty(g, 'ownerToolsGroups')
  c.memory.adaptStyle = c.memory.adaptStyle !== false
  c.voice.autoChance = num(c.voice.autoChance, 0, 0, 1)
  c.voice.autoMaxChars = num(c.voice.autoMaxChars, 80, 1, BIG)
  c.voice.emojiSeparate = c.voice.emojiSeparate !== false

  if (!isObj(c.voice.http)) c.voice.http = structuredClone(DEFAULTS.voice.http)
  c.voice.http.urlTemplate = String(c.voice.http.urlTemplate ?? '').trim()
  c.voice.http.method =
    String(c.voice.http.method ?? '')
      .trim()
      .toUpperCase() === 'POST'
      ? 'POST'
      : 'GET'
  c.voice.http.headers = headerLines(c.voice.http.headers)
  c.voice.http.body = bodyText(c.voice.http.body)
  c.voice.http.sampleRate = num(c.voice.http.sampleRate, 24000, 8000, 48000)

  if (!isObj(c.voice.volcano)) c.voice.volcano = structuredClone(DEFAULTS.voice.volcano)
  c.voice.volcano.apiKey = String(c.voice.volcano.apiKey ?? '')
    .trim()
    .slice(0, 400)
  c.voice.volcano.voiceType =
    String(c.voice.volcano.voiceType ?? '')
      .trim()
      .slice(0, 120) || DEFAULTS.voice.volcano.voiceType
  c.voice.volcano.resourceId = ['seed-tts-1.0', 'seed-tts-2.0'].includes(
    String(c.voice.volcano.resourceId),
  )
    ? String(c.voice.volcano.resourceId)
    : ''
  c.voice.volcano.customVoiceType = String(c.voice.volcano.customVoiceType ?? '').trim().slice(0, 120)
  c.voice.volcano.voiceSource =
    c.voice.volcano.voiceSource === 'preset' ? 'preset' : c.voice.volcano.customVoiceType ? 'clone' : ''
  c.voice.volcano.customResourceId = normalizeVolcanoCloneModel(c.voice.volcano.customResourceId)
  c.voice.volcano.speedRatio = num(c.voice.volcano.speedRatio, 1, 0.5, 2)

  if (!isObj(c.voice.breeze)) c.voice.breeze = structuredClone(DEFAULTS.voice.breeze)
  const bz = c.voice.breeze
  bz.mode = ['cloud', 'local'].includes(String(bz.mode)) ? String(bz.mode) : 'cloud'
  bz.url =
    String(bz.url ?? '')
      .trim()
      .slice(0, 400) || DEFAULTS.voice.breeze.url
  bz.key = String(bz.key ?? '')
    .trim()
    .slice(0, 400)
  bz.voiceId = String(bz.voiceId ?? '')
    .trim()
    .slice(0, 200)
  bz.siteUrl =
    String(bz.siteUrl ?? '')
      .trim()
      .slice(0, 400) || DEFAULTS.voice.breeze.siteUrl
  bz.email = String(bz.email ?? '')
    .trim()
    .slice(0, 200)
  bz.password = String(bz.password ?? '').slice(0, 400)
  bz.autoClaim = bz.autoClaim !== false
  bz.model =
    String(bz.model ?? '')
      .trim()
      .slice(0, 100) || DEFAULTS.voice.breeze.model
  bz.languageCode =
    String(bz.languageCode ?? '')
      .trim()
      .slice(0, 20) || DEFAULTS.voice.breeze.languageCode
  bz.instructions = String(bz.instructions ?? '')
    .trim()
    .slice(0, 500)
  bz.outputFormat =
    String(bz.outputFormat ?? '')
      .trim()
      .slice(0, 60) || DEFAULTS.voice.breeze.outputFormat
  bz.guidanceScale = num(bz.guidanceScale, 0, 0, 20)
  bz.timeoutMs = num(bz.timeoutMs, 60000, 5000, 600000)

  if (!isObj(c.voice.minimax)) c.voice.minimax = structuredClone(DEFAULTS.voice.minimax)
  c.voice.minimax.apiKey = String(c.voice.minimax.apiKey ?? '')
    .trim()
    .slice(0, 400)
  c.voice.minimax.baseUrl =
    String(c.voice.minimax.baseUrl ?? '')
      .trim()
      .slice(0, 400) || DEFAULTS.voice.minimax.baseUrl
  c.voice.minimax.voiceId =
    String(c.voice.minimax.voiceId ?? '')
      .trim()
      .slice(0, 200) || DEFAULTS.voice.minimax.voiceId
  c.voice.minimax.model = [
    'speech-2.8-turbo',
    'speech-2.8-hd',
    'speech-2.6-turbo',
    'speech-2.6-hd',
  ].includes(String(c.voice.minimax.model))
    ? String(c.voice.minimax.model)
    : DEFAULTS.voice.minimax.model
  c.voice.minimax.emotion = [
    'auto',
    'happy',
    'sad',
    'angry',
    'fearful',
    'disgusted',
    'surprised',
    'calm',
  ].includes(String(c.voice.minimax.emotion))
    ? String(c.voice.minimax.emotion)
    : 'auto'
  c.voice.minimax.speed = num(c.voice.minimax.speed, 1, 0.5, 2)
  c.voice.minimax.pitch = num(c.voice.minimax.pitch, 0, -12, 12)

  if (!isObj(c.voice.asrApi)) c.voice.asrApi = structuredClone(DEFAULTS.voice.asrApi)
  const asrApi = c.voice.asrApi
  asrApi.provider = ['', 'modelscope', 'huggingface', 'siliconflow', 'openai', 'custom'].includes(
    asrApi.provider,
  )
    ? asrApi.provider
    : ''
  for (const k of ['baseUrl', 'model', 'apiKey', 'modelscopeToken', 'language'])
    asrApi[k] = String(asrApi[k] ?? '').trim()
  asrApi.baseUrl = asrApi.baseUrl.replace(/\/+$/, '')
  asrApi.prefer = ['platform', 'cloud'].includes(asrApi.prefer) ? asrApi.prefer : 'platform'
  c.voice.http.fallback = ['edge', 'text'].includes(c.voice.http.fallback)
    ? c.voice.http.fallback
    : 'windows'
  c.stickers.autoChance = num(c.stickers.autoChance, 0, 0, 1)
  c.stickers.receiveMode = ['both', 'original'].includes(c.stickers.receiveMode)
    ? c.stickers.receiveMode
    : 'description'
  c.stickers.limitTagged = bool(c.stickers.limitTagged, false)
  c.stickers.keywordExemption = bool(c.stickers.keywordExemption, false)

  c.stickers.reactChance = num(c.stickers.reactChance ?? 0, 0, 0, 1)
  c.stickers.reactMaxPerHour = num(c.stickers.reactMaxPerHour, 10, 0, BIG)
  c.stickers.react = bool(c.stickers.react, true)
  Reflect.deleteProperty(c.stickers, 'faces')
  c.stickers.collectWho = ['trusted', 'owner', 'all', 'privateWhitelist'].includes(c.stickers.collectWho)
    ? c.stickers.collectWho
    : 'trusted'
  delete (c.stickers as RawConfig).collectMode
  c.stickers.maxPerHour = num(c.stickers.maxPerHour, 5, 0, BIG)
  c.stickers.maxLibrary = num(c.stickers.maxLibrary, 300, 1, BIG)
  c.stickers.maxSide = num(c.stickers.maxSide, 1024, 80, 4096)

  c.stickers.captionModel = (() => {
    const m = isObj(c.stickers.captionModel) ? c.stickers.captionModel : ({} as RawConfig)
    const provider = String(m.provider || '').trim()
    const model = String(m.model || '').trim()
    return provider && model ? { provider, model } : { provider: '', model: '' }
  })()
  const lookModel = isObj(c.personaLook?.visionModel)
    ? c.personaLook.visionModel
    : ({} as RawConfig)
  const lookProvider = typeof lookModel.provider === 'string' ? lookModel.provider.trim() : ''
  const lookName = typeof lookModel.model === 'string' ? lookModel.model.trim() : ''
  c.personaLook = {
    visionModel:
      lookProvider && lookName
        ? { provider: lookProvider, model: lookName }
        : { provider: '', model: '' },
  }
  c.speakUp.accounts = normalizeProactiveAccounts(c.speakUp.accounts)
  c.speakUp.idleMinutes = num(c.speakUp.idleMinutes, 40, 1, BIG)
  c.speakUp.nudge = bool(c.speakUp.nudge, true)
  c.speakUp.minIntervalMinutes = num(c.speakUp.minIntervalMinutes, 90, 1, BIG)
  c.speakUp.maxIntervalMinutes = Math.max(
    c.speakUp.minIntervalMinutes,
    num(c.speakUp.maxIntervalMinutes, 240, 1, BIG),
  )

  const perDayRaw = c.speakUp.maxPerDay as unknown
  c.speakUp.maxPerDay = perDayRaw === '' || perDayRaw == null ? 20 : num(perDayRaw, 20, 0, BIG)
  c.speakUp.reminderEnabled = bool(c.speakUp.reminderEnabled, true)
  c.speakUp.reminderLimit = Math.min(
    10,
    Math.max(1, Math.round(num(c.speakUp.reminderLimit, 5, 1, 10))),
  )
  c.speakUp.reminderRetry = bool(c.speakUp.reminderRetry, true)
  c.speakUp.allow = chatIdList(Array.isArray(c.speakUp.allow) ? c.speakUp.allow : [])
  c.mood.halfLifeHours = num(c.mood.halfLifeHours, 3, 0.1, BIG)
  c.mood.base = num(c.mood.base, 60, 0, 100)
  delete (c.mood as RawConfig).judge

  c.mood.emotions = normalizeEmotions(c.mood.emotions)
  for (const k of ['tts', 'image', 'song', 'asr', 'video']) c.local[k] = bool(c.local[k], false)
  c.local.videoTimeoutMin = num(c.local.videoTimeoutMin, 20, 1, BIG)
  c.local.ffmpegPath = String(c.local.ffmpegPath || '').trim()
  delete c.mood.maxInjectPerDay
  delete c.memory.consolidateAt
  delete c.memory.consolidateTimes
  delete c.memory.shortTermIdleMinutes
  delete c.memory.extractIdleMinutes
  delete c.memory.extractMinLines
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

  g.ignoreAtOthers = bool(g.ignoreAtOthers, DEFAULT_GROUP_POLICY.ignoreAtOthers)

  g.crossRead = ['off', 'group'].includes(g.crossRead) ? g.crossRead : 'private'
  delete (c as RawConfig).merge
  delete (c as RawConfig).forward

  if (
    isObj(raw?.inboundAccess) &&
    !Object.hasOwn(raw.inboundAccess, 'blacklistEnabled') &&
    Array.isArray(raw.inboundAccess.blockedUsers) &&
    raw.inboundAccess.blockedUsers.length
  )
    c.inboundAccess.blacklistEnabled = true
  if (!validInboundAccess(c.inboundAccess))
    c.inboundAccess = {
      ...structuredClone(DEFAULTS.inboundAccess),
      limitGroups: true,
      limitPrivate: true,
    }
  if (!isObj(raw?.inboundAccess) || !Object.hasOwn(raw.inboundAccess, 'allBots'))
    c.inboundAccess = allowNewOwnerChats(c.inboundAccess, c.owners)
  c.inboundAccess.limitGroups = true
  c.inboundAccess.limitPrivate = true
  const oldMembers = normalizeMemberFilter(raw?.memberFilter)
  if (oldMembers.enabled) {
    for (const row of oldMembers.rules) {
      if (row.scope === 'groups' && !row.groups.length) continue
      c.inboundAccess.blacklistEnabled = true
      c.inboundAccess.blockedUsers = [
        ...c.inboundAccess.blockedUsers,
        {
          platform: '*',
          id: row.userId,
          channels: row.scope === 'all' ? '*' : row.groups,
        },
      ]
    }
  }
  delete (c as Record<string, unknown>).memberFilter
  delete (c as RawConfig).titleFilter
  g.burstMax = num(g.burstMax, 8, 1, BIG)
  g.engagedMax = num(g.engagedMax, DEFAULT_GROUP_POLICY.engagedMax, 0, 10)
  g.burstWindowSec = num(g.burstWindowSec, 120, 1, BIG)
  if (c.voice.keyPools) c.voice.keyPools = normalizePools(c.voice.keyPools)
  c.voice.fishApiKey = String(c.voice.fishApiKey || '').trim()
  c.voice.fishReferenceId = String(c.voice.fishReferenceId || '').trim()
  if (
    ![
      'voxcpm',
      'auto',
      'edge',
      'windows',
      'cosyvoice',
      'gptsovits',
      'http',
      'volcano',
      'breeze',
      'minimax',
      'fish-free',
    ].includes(c.voice.engine)
  )
    c.voice.engine = DEFAULTS.voice.engine
  if (!isObj(c.voice.voxcpm)) c.voice.voxcpm = structuredClone(DEFAULTS.voice.voxcpm)
  c.voice.voxcpm.apiOrigin =
    String(c.voice.voxcpm.apiOrigin ?? DEFAULTS.voice.voxcpm.apiOrigin).trim() ||
    DEFAULTS.voice.voxcpm.apiOrigin
  c.voice.voxcpm.referenceAudio =
    String(c.voice.voxcpm.referenceAudio || '').trim() || DEFAULTS.voice.voxcpm.referenceAudio
  c.voice.voxcpm.transcript =
    typeof c.voice.voxcpm.transcript === 'string' && c.voice.voxcpm.transcript.trim()
      ? c.voice.voxcpm.transcript.trim()
      : DEFAULTS.voice.voxcpm.transcript
  Reflect.deleteProperty(c.voice, 'songVoice')
  Reflect.deleteProperty(c.voice, 'songPitch')
  c.voice.cosyvoice.sampleRate = num(c.voice.cosyvoice.sampleRate, 22050, 8000, 48000)
  if (!['sft', 'instruct'].includes(c.voice.cosyvoice.mode)) c.voice.cosyvoice.mode = 'sft'

  const signed = (n, unit) => (n < 0 ? '-' : '+') + Math.abs(n) + unit
  const pct = /^([+-]?\d{1,3})\s*%$/.exec(String(c.voice.rate || '').trim())
  c.voice.rate = signed(pct ? Math.max(-50, Math.min(50, Number(pct[1]))) : 0, '%')
  const hz = /^([+-]?\d{1,3})\s*Hz$/i.exec(String(c.voice.pitch || '').trim())
  c.voice.pitch = signed(hz ? Math.max(-80, Math.min(80, Number(hz[1]))) : 0, 'Hz')
  c.imageGen.fallbackEnabled = bool(c.imageGen.fallbackEnabled, false)
  c.imageGen.fallbacks = (Array.isArray(c.imageGen.fallbacks) ? c.imageGen.fallbacks : [])
    .map((e) => ({
      id: String(e?.id || '').slice(0, 100),
      provider: String(e?.provider || 'openai'),
      baseUrl: String(e?.baseUrl || '').trim(),
      apiKey: String(e?.apiKey || ''),
      model: String(e?.model || '').trim(),
    }))
    .filter((e) => e.id)
  c.imageGen.enabled = bool(c.imageGen.enabled, false)

  c.imageGen.baseUrl = String(c.imageGen.baseUrl || '')
    .trim()
    .slice(0, 500)
  c.imageGen.model = String(c.imageGen.model || '')
    .trim()
    .slice(0, 200)
  c.imageGen.apiKey =
    typeof c.imageGen.apiKey === 'string' ? c.imageGen.apiKey.trim().slice(0, 500) : ''
  const imageModule = c.modules.imagegen
  const explicitImageSwitch = isObj(raw?.modules) && isObj(raw.modules.imagegen)
  c.modules.imagegen = {
    ...imageModule,
    enabled:
      (isPluginImageProvider(c.imageGen.provider) || Boolean(c.imageGen.apiKey)) &&
      (explicitImageSwitch ? imageModule?.enabled === true : c.imageGen.enabled),
  }
  c.imageGen.stylePrompt = String(c.imageGen.stylePrompt || '')
    .trim()
    .slice(0, 500)
  c.imageGen.ownerOnly = bool(c.imageGen.ownerOnly, true)
  c.imageGen.seeOwn = bool(c.imageGen.seeOwn, true)
  c.imageGen.img2img = bool(c.imageGen.img2img, true)
  c.imageGen.allowGif = bool(c.imageGen.allowGif, false)
  if (!/^\d{3,4}x\d{3,4}$/.test(String(c.imageGen.size))) c.imageGen.size = '1024x1024'
  c.imageGen.galleryShown = Math.min(
    50,
    Math.max(1, Math.round(Number(c.imageGen.galleryShown) || 20)),
  )
  c.imageGen.shape = ['her', 'square', 'portrait', 'landscape', 'wide'].includes(c.imageGen.shape)
    ? c.imageGen.shape
    : 'her'

  if (!isObj(c.video)) c.video = structuredClone(DEFAULTS.video)
  if (!['local', 'minimax', 'custom'].includes(c.video.provider)) c.video.provider = 'local'
  c.video.confirm = bool(c.video.confirm, true)
  c.video.enhance = bool(c.video.enhance, true)
  c.video.selfView = bool(c.video.selfView, true)
  if (!isObj(c.video.minimax)) c.video.minimax = structuredClone(DEFAULTS.video.minimax)
  if (!isObj(c.video.custom)) c.video.custom = structuredClone(DEFAULTS.video.custom)
  if (
    !['MiniMax-H3', 'MiniMax-H3-Highspeed', 'MiniMax-H3-Lite', 'MiniMax-H3-Max'].includes(
      c.video.minimax.model,
    )
  )
    c.video.minimax.model = 'MiniMax-H3'
  if (!['480P', '768P', '2K'].includes(c.video.minimax.resolution))
    c.video.minimax.resolution = '768P'
  if (c.video.minimax.model !== 'MiniMax-H3' && c.video.minimax.resolution === '2K')
    c.video.minimax.resolution = '768P'
  if (!['16:9', '9:16', '4:3', '3:4', '1:1', '21:9', 'adaptive'].includes(c.video.minimax.ratio))
    c.video.minimax.ratio = '16:9'
  c.video.minimax.duration = num(c.video.minimax.duration, 5, 4, 15)
  c.video.minimax.pollMs = num(c.video.minimax.pollMs, 5000, 1000, 60000)
  c.video.minimax.apiKey = String(c.video.minimax.apiKey || '').trim()
  c.video.minimax.baseUrl = String(c.video.minimax.baseUrl || '').trim() || 'https://api.minimax.cn'
  c.video.custom.createUrl = String(c.video.custom.createUrl || '').trim()
  c.video.custom.queryUrl = String(c.video.custom.queryUrl || '').trim()
  c.video.custom.createMethod =
    String(c.video.custom.createMethod || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST'
  c.video.custom.pollMs = num(c.video.custom.pollMs, 5000, 1000, 60000)
  for (const k of ['taskIdPath', 'statusPath', 'successValue', 'failValue', 'urlPath']) {
    c.video.custom[k] = String(c.video.custom[k] || '').trim() || DEFAULTS.video.custom[k]
  }

  c.imageGen.provider =
    isPluginImageProvider(c.imageGen.provider) ||
    ['ark', 'custom', 'codex', 'minimax'].includes(c.imageGen.provider)
      ? c.imageGen.provider
      : 'openai'

  c.imageGen.baseUrlOptions = (
    Array.isArray(c.imageGen.baseUrlOptions) ? c.imageGen.baseUrlOptions : []
  )
    .map((o) =>
      typeof o === 'string'
        ? { name: '', url: o }
        : {
            name: String((o && o.name) || '')
              .trim()
              .slice(0, 60),
            url: String((o && o.url) || '')
              .trim()
              .slice(0, 500),
          },
    )
    .filter((o) => /^https?:\/\//.test(o.url) && o.url !== 'https://ntmd.cn/v1')
    .map((o) => {
      if (o.name) return o
      try {
        return { ...o, name: new URL(o.url).hostname }
      } catch {
        return { ...o, name: o.url }
      }
    })
    .filter((o, i, a) => a.findIndex((x) => x.url === o.url) === i)
    .slice(0, 20)
  if (!isObj(c.imageGen.codex)) c.imageGen.codex = { ...DEFAULTS.imageGen.codex }
  const igx = c.imageGen.codex

  igx.model = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(String(igx.model || '').trim())
    ? String(igx.model).trim()
    : DEFAULTS.imageGen.codex.model
  igx.quality = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'].includes(igx.quality)
    ? igx.quality
    : 'auto'
  igx.background = ['auto', 'transparent', 'opaque'].includes(igx.background)
    ? igx.background
    : 'auto'
  if (!c.imageGen.custom || typeof c.imageGen.custom !== 'object')
    c.imageGen.custom = { ...DEFAULTS.imageGen.custom }
  if (!isObj(c.imageGen.minimax || null))
    c.imageGen.minimax = structuredClone(DEFAULTS.imageGen.minimax)
  const igm = c.imageGen.minimax
  igm.apiKey = String(igm.apiKey || '')
    .trim()
    .slice(0, 400)

  igm.baseUrl =
    String(igm.baseUrl || '')
      .trim()
      .replace(/\/+$/, '')
      .replace(/\/v1$/i, '')
      .slice(0, 400) || DEFAULTS.imageGen.minimax.baseUrl
  igm.model = ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'].includes(String(igm.model))
    ? String(igm.model)
    : DEFAULTS.imageGen.minimax.model
  igm.n = num(igm.n, 1, 1, 10)
  igm.area = ['1K', '2K', '4K'].includes(String(igm.area))
    ? String(igm.area)
    : DEFAULTS.imageGen.minimax.area
  igm.enhance = bool(igm.enhance, true)
  const igc = c.imageGen.custom
  igc.method = String(igc.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET'
  igc.bodyType = igc.bodyType === 'form' ? 'form' : 'json'
  igc.url = String(igc.url || '')
    .trim()
    .slice(0, 2000)
  igc.responsePath = String(igc.responsePath || '')
    .trim()
    .slice(0, 200)
  igc.params = (Array.isArray(igc.params) ? igc.params : [])
    .map((p) => ({
      key: String((p && p.key) || '')
        .trim()
        .slice(0, 60),
      value: String(p && p.value != null ? p.value : '').slice(0, 500),
    }))
    .filter((p) => p.key)
    .slice(0, 30)

  c.song.enabled = bool(c.song.enabled, false)
  c.song.ownerOnly = bool(c.song.ownerOnly, true)
  c.song.pitch = num(c.song.pitch, 0, -24, 24)
  c.song.autoPitch = bool(c.song.autoPitch, true)
  if (!['female', 'male'].includes(c.song.selfVoice)) c.song.selfVoice = 'female'
  c.song.maxVoiceSec = num(c.song.maxVoiceSec, 120, 1, BIG)
  c.song.vocalVolume = num(c.song.vocalVolume, 1, 0, 10)
  c.song.instVolume = num(c.song.instVolume, 0.8, 0, 10)
  if (!['auto', 'head'].includes(c.song.clipStart)) c.song.clipStart = 'auto'
  if (!['auto', 'cn', 'off'].includes(c.song.pypiMirror)) c.song.pypiMirror = 'auto'
  c.song.root = String(c.song.root || '').trim()

  if (!isObj(c.backup)) c.backup = structuredClone(DEFAULTS.backup)
  if (!isObj(c.backup.remote)) c.backup.remote = { ...DEFAULTS.backup.remote }
  const br = c.backup.remote
  br.enabled = bool(br.enabled, false)
  br.owner = String(br.owner || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^gitee\.com\//i, '')
    .split(/[/?]/)[0]
    .replace(/\.git$/, '')
    .replace(/[^A-Za-z0-9_.-]/g, '')
    .slice(0, 100)
  br.repo = String(br.repo || '')
    .trim()
    .replace(/\.git$/, '')
    .replace(/[^A-Za-z0-9_.-]/g, '')
    .slice(0, 100)
  br.token = String(br.token || '').trim()
  br.branch =
    String(br.branch || '')
      .trim()
      .replace(/^refs\/heads\//, '')
      .replace(/[^A-Za-z0-9._/-]/g, '')
      .replace(/^[.\-]+/, '')
      .replace(/\.\.+/g, '.')
      .slice(0, 100) || 'master'
  br.time = hhmm(br.time, '03:30')
  br.keep = Math.round(num(br.keep, 7, 1, 365))
  br.autoCreate = bool(br.autoCreate, true)
  br.forceOverwrite = bool(br.forceOverwrite, false)
  if (!isObj(c.modules)) c.modules = {}
  c.modules[sandboxAdapterId] = {
    enabled: true,
    ...(isObj(c.modules[sandboxAdapterId]) ? c.modules[sandboxAdapterId] : {}),
  }
  for (const [id, m] of Object.entries(c.modules)) {
    if (!isObj(m)) {
      delete c.modules[id]
      continue
    }
    m.enabled = bool(m.enabled, true)
    if (m.baseEnabled !== undefined) m.baseEnabled = bool(m.baseEnabled, true)
    m.useBuiltin = bool(m.useBuiltin, false)
  }
  if (!isObj(c.ext)) c.ext = {}
  const satori = c.ext['adapter-satori']
  if (isObj(satori)) {
    const migrate = (settings, botId, inherited = '') => {
      if (!isObj(settings)) return
      if (LEGACY_SATORI_PLATFORMS.includes(String(settings.platform))) settings.platform = 'satori'
      const platform = String(settings.platform || inherited)
      if (!['satori', 'qq'].includes(platform)) return
      for (const row of c.owners) {
        if (
          row.botId === botId &&
          (LEGACY_SATORI_PLATFORMS.includes(row.platform) ||
            ['satori', 'qq'].includes(row.platform))
        )
          row.platform = platform
      }
    }
    migrate(satori, 'adapter-satori')
    for (const instance of Array.isArray(satori.instances) ? satori.instances : []) {
      migrate(instance?.config, 'adapter-satori@' + instance?.id, String(satori.platform || ''))
    }
    c.owners = ownersOf(c)
  }
  const outbound = c.ext['outbound-filter']
  if (isObj(outbound) && usesPreviousDefaultPatterns(outbound.patterns)) delete outbound.patterns
  if (isObj(outbound) && Array.isArray(outbound.keywords)) {
    const literals = outbound.keywords
      .filter((word): word is string => typeof word === 'string' && Boolean(word.trim()))
      .map((word) => word.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    if (literals.length)
      outbound.patterns = [
        ...new Set([
          ...(Array.isArray(outbound.patterns) ? outbound.patterns : defaultPatterns),
          ...literals,
        ]),
      ]
    delete outbound.keywords
  }
  for (const k of Object.keys(c.ext)) if (!isObj(c.ext[k])) delete c.ext[k]
  c.commands = normalizeCommandOverrides(c.commands)
  delete (c as RawConfig).botOverrides
  delete (c as RawConfig).runtimeProfiles
  delete c.ext['group-roles']
  delete c.modules['group-roles']
  c.adapterRanges = normalizeRanges(c.adapterRanges)
  c.adapterChat = normalizeAdapterChats(c.adapterChat)
  delete (c as RawConfig).pluginFilters
  delete (c as RawConfig).toolLoading
  c.safeMode = bool(c.safeMode, false)
  c.bridge.dshTools = bool(c.bridge.dshTools, false)
  c.bridge.http = bool(c.bridge.http, false)
  c.bridge.token = String(c.bridge.token || '')
  if (!['whitelist', 'owner'].includes(c.bridge.allowTargets)) c.bridge.allowTargets = 'whitelist'
  if (raw?.canvasInitialized === true) {
    for (const id of Object.keys(c.modules))
      if (!Object.hasOwn(isObj(raw.modules) ? raw.modules : {}, id)) delete c.modules[id]
  }
  c.chatRooms = normalizeRoomSettings(c.chatRooms)
  return c
}
