import { commandPolicies } from '../access-policy.ts'
import { timeZoneId } from '../../support/time/time-zone.ts'
import { normalizeRanges } from '../../bot/adapter-range.ts'
import { normalizeAdapterChats } from '../adapter-chat.ts'
import { LEGACY_SATORI_PLATFORMS } from './satori-platform.ts'
import { accessRules, migratePermissions, fileGrants } from '../permissions.ts'
import { proxyOptions } from '../github-mirrors.ts'
import { normalizeProactiveAccounts } from '../../../chat/proactive-settings.ts'
import { defaultPatterns, usesPreviousDefaultPatterns } from '../shape/outbound-patterns.ts'
import { mediaLimits } from '../../message/media/limits.ts'
import { ownersOf } from '../owners.ts'
import { normalizeMemberFilter } from '../../../chat/inbound/filter/member-filter.ts'
import { normalizeChatEfforts } from '../chat-effort.ts'
import { normalizeChatModels } from '../chat-model.ts'
import { normalizeCommandOverrides } from '../../pipeline/overrides.ts'
import { normalizeRoomSettings } from '../../../chat/policy/room-settings.ts'
import { DEFAULT_GROUP_POLICY } from '../../../chat/policy/rules/group.ts'
import { LEVELS } from '../../../chat/policy/rules/access.ts'
import { DELEGATED_COMMANDS, isDelegatedCommandKey } from '../../../chat/policy/rules/delegation.ts'
import { normalizeEmotions } from '../../../persona/emotions.ts'
import { allowNewOwnerChats, validInboundAccess } from '../../../chat/inbound/filter/global-access.ts'
import { DEFAULTS } from '../shape/defaults.ts'
import { channelIdList, chatIdList } from '../../bot/id.ts'
import { sandboxAdapterId } from '../../bot/sandbox.ts'
import { migrateSandbox } from './sandbox.ts'
import { oneBotModule } from './onebot.ts'
import { migrateOneBot } from './migrate-onebot.ts'
import { deepMerge, isObj } from './shared.ts'
import type { AurabotConfig, NoticeWorkspace } from '../shape/defaults.ts'
import type { RawConfig } from './shared.ts'
import { BIG, num, bool } from './normalize-values.ts'
import { normalizeVoice, normalizeSpeech } from './normalize-voice.ts'
import { normalizeConversation } from './normalize-conversation.ts'
import { normalizeGeneration } from './normalize-generation.ts'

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
  c.commandPolicies = commandPolicies(raw?.commandPolicies)
  c.accessRules = accessRules(raw?.accessRules)
  c.permissions = migratePermissions(c.permissions, raw?.permissionVersion)
  c.permissionVersion = DEFAULTS.permissionVersion
  c.delegatedFiles = fileGrants(c.delegatedFiles)
  delete (c as RawConfig).longTasks
  delete (c as RawConfig).forceDelegation
  for (const key of ['delegateAdminHost', 'taskStrategy', 'subagentBackground']) delete (c as RawConfig)[key]
  c.separateTasks = raw?.separateTasks === true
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
  normalizeVoice(c)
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
  normalizeConversation(c, rawMemory)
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
  normalizeSpeech(c)
  normalizeGeneration(c, raw)
  if (!isObj(c.backup)) c.backup = structuredClone(DEFAULTS.backup)
  if (!isObj(c.backup.remote)) c.backup.remote = { ...DEFAULTS.backup.remote }
  const br = c.backup.remote
  const savedRemote = isObj(raw?.backup) && isObj(raw.backup.remote) ? raw.backup.remote : undefined
  // Older Gitee configurations predate the provider field.
  if (savedRemote && !savedRemote.provider && (savedRemote.owner || savedRemote.repo || savedRemote.token))
    br.provider = 'gitee'
  br.enabled = bool(savedRemote?.enabled, br.provider === 'local')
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
    if (c.canvasPluginPresetsV3) c.mood.enabled = !!c.modules.mood?.enabled && !c.modules.mood.removed
  }
  c.chatRooms = normalizeRoomSettings(c.chatRooms)
  return c
}
