import { existsSync, renameSync } from 'node:fs'
import { contactHint } from './follow-up.ts'
import { isOn } from '../../../../../src/core/config/state/switch.ts'
import {
  ownerRoom,
  personRoom,
  ownerId as configOwner,
} from '../../../../../src/core/config/owners.ts'
import { roomKey } from '../../../../../src/core/bot/room.ts'
import type { OwnerChannel } from '../../owners.ts'
import { readJson, writeJson } from '../../../../../src/core/store/index.ts'
import { personaDataDir, personaNow } from '../../../../../src/persona/personas.ts'
import {
  PURPOSE_NEEDS,
  NEED_LABELS,
  normalizePurposeState,
  ensurePurposeDay,
  ensurePurposeSchedule,
  evaluatePurposeTick,
  markPurposeSkip,
  applyPersonaOverrides,
  inQuietHours,
  summarizePurposeState,
} from '../engine/index.ts'
import { normalizeEmotions } from '../../../../../src/persona/emotions.ts'
import { purposeConfig, cleanPurposeMessages } from './config.ts'
import { createReminders } from './reminders.ts'
import { createNudge } from './nudge.ts'
import { createBroker } from './broker.ts'
import { createPurposeContext } from './context.ts'
import { createPurposeRunner } from './runner.ts'

export { purposeConfig, cleanReply } from './config.ts'

export function createPurpose({
  getConfig,
  hub,
  log,
  isMuted,
  mood,
  memory,
  personaText,
  use,
  socialRandom = Math.random,
  channel = undefined as OwnerChannel | undefined,
}) {
  const moodOf = () => {
    try {
      return mood?.() || null
    } catch {
      return null
    }
  }

  const emotionItems = () => normalizeEmotions(getConfig().mood?.emotions)
  const memoryOf = () => {
    try {
      return memory?.() || null
    } catch {
      return null
    }
  }

  const ownerId = (cfg) => channel?.target.id || configOwner(cfg)
  const chatIdOf = (cfg, friend?) =>
    channel ? roomKey(channel.target) : friend ? personRoom(cfg, friend) : ownerRoom(cfg)
  const lastPrivateAt = (cfg, friend) =>
    channel
      ? channel.recent().at(-1)?.at || 0
      : friend
        ? hub.lastPrivateAt(friend)
        : Math.max(hub.lastOwnerChatAt, hub.lastBotToOwner.at)

  const purposeDir = (...parts) => {
    const cfg = getConfig()
    const persona = personaNow(cfg)
    const base = (...path) => personaDataDir(cfg, persona, 'purpose', ...path)
    if (!channel) return base(...parts)
    const home = base('rooms', channel.namespace)
    if (channel.legacyNamespace && !existsSync(home)) {
      const old = base('rooms', channel.legacyNamespace)
      if (existsSync(old)) renameSync(old, home)
    }
    return base('rooms', channel.namespace, ...parts)
  }
  const stateFile = (friend?) =>
    purposeDir(...(!channel && friend ? ['friends', `${friend}.json`] : ['purpose-state.json']))
  const nudgeFile = () => purposeDir('nudge.json')

  const {
    addReminder,
    reschedule,
    addIntention,
    closeReminder,
    completeIntention,
    closeIntention,
    reminderList,
    intentionList,
    tickReminders,
    tickAppointments,
    claimCare,
  } = createReminders({
    getConfig,
    log,
    hub,
    purposeDir,
    channel,
    quiet: () => inQuietHours(Date.now(), purposeConfig(getConfig())),
    contactAdvice: () => {
      const now = Date.now()
      const config = purposeConfig(getConfig())
      const state = loadState(config, now)
      observeInbound(state, '')
      return [
        contactHint(channel?.recent() || [], now, state.lastInboundAt, config.idleThresholdMs, state.lastSentAt),
        inQuietHours(now, config) ? '现在是安静时段，除明确预约外建议保持沉默。' : '',
      ].filter(Boolean).join('')
    },
    noteSocialDelivery: () => {
      const state = loadState(purposeConfig(getConfig()))
      state.lastSentAt = Date.now()
      saveState(state)
    },
    clean: (raw) => cleanPurposeMessages(raw, {}, getConfig()),
  })

  function loadState(
    config,
    now = Date.now(),
    friend = '',
    raw = readJson(stateFile(friend), null),
  ) {
    const state = normalizePurposeState(raw, now)
    if (state.lastOutcome === 'pending') {
      state.lastOutcome = 'interrupted'
      state.nextFireAt = 0
    }
    ensurePurposeDay(state, now)
    ensurePurposeSchedule(state, { now, config })
    return state
  }
  const saveState = (state, friend = '') => writeJson(stateFile(friend), state)

  const { prepare, promptFor, personaOf, preview } = createPurposeContext({
    channel, memoryOf, moodOf, chatIdOf, hub, personaText, emotionItems, getConfig,
    log, use, ownerId, lastPrivateAt, loadState,
  })
  const runOnce = createPurposeRunner({
    channel, hub, chatIdOf, getConfig, prepare, use, reminderList, saveState, log, emotionItems,
    claimCare, promptFor, observeInbound, ownerId, engineCredential, memoryOf, moodOf,
  })

  const { brokerReview } = createBroker({
    channel,
    moodOf,
    memoryOf,
    chatIdOf,
    getConfig,
    hub,
    log,
    mood,
    memory,
    personaText,
  })

  function recentInbound(cfg, friend = '', limit = 2) {
    if (channel)
      return channel
        .recent()
        .filter((row) => row.role === 'user')
        .slice(-limit)
    const ownerKey = chatIdOf(cfg, friend)
    try {
      const rows = []
      for (const day of (hub.chatLogDays?.() || []).slice(-2)) {
        for (const e of hub.chatLogOf?.(day) || []) {
          if (!e || e.forgottenAt) continue
          if (String(e.chatId) !== ownerKey) continue
          if (e.who === 'bot') continue
          const text = String(e.text || '')
            .replace(/\s+/g, ' ')
            .trim()
          if (text) rows.push({ text, at: Number(e.t) || 0 })
        }
      }
      return rows.slice(-limit)
    } catch {
      return []
    }
  }

  const { maybeNudge } = createNudge({
    channel,
    chatIdOf,
    nudgeFile,
    recentInbound,
    getConfig,
    hub,
    log,
  })

  let enginePolicySource = null
  function setEnginePolicySource(p) {
    enginePolicySource = p || null
  }
  function engineCredential() {
    return enginePolicySource
  }

  function observeInbound(state, friend) {
    const at =
      channel || friend ? recentInbound(getConfig(), friend, 1).at(-1)?.at : hub.lastOwnerChatAt
    state.lastInboundAt = Math.max(state.lastInboundAt, Number(at) || 0)
  }

  async function tickOne(cfg, config, friend = '') {
    const now = Date.now()
    const saved = readJson(stateFile(friend), null)
    const state = loadState(config, now, friend, saved)
    observeInbound(state, friend)
    if (!friend && (await maybeNudge(cfg, config, state, now))) {
      saveState(state, friend)
      return true
    }
    if (channel ? channel.busy() : hub.systemSessionCooldown?.('purpose', { key: friend }))
      return false
    const env = {
      enabled: true,
      modeOk: true,
      dshReady: true,
      paused: false,
      ownerAllowed: true,
      busy: false,
      friendOk: true,
      budgetBlocked: false,
      socialRandom,
    }
    const verdict = evaluatePurposeTick({ now, config, state, env })
    if (verdict.action !== 'run') {
      if (verdict.reason !== 'waiting')
        markPurposeSkip(state, {
          now,
          reason: verdict.reason,
          nextFireAt: verdict.nextFireAt || state.nextFireAt,
        })
      if (
        verdict.reason !== 'waiting' ||
        saved?.nextFireAt !== state.nextFireAt ||
        saved?.day !== state.day ||
        saved?.lastInboundAt !== state.lastInboundAt ||
        saved?.socialDay !== state.socialDay
      )
        saveState(state, friend)
      return false
    }
    await runOnce({ reason: friend ? '定时（白名单）' : '定时', config, state, friend })
    return true
  }

  async function tick() {
    if (channel && (!channel.available() || isMuted?.(roomKey(channel.target)))) return false
    if (!channel?.friend && (await tickReminders())) return true
    const cfg = getConfig()
    const config = purposeConfig(cfg)
    if (!config.enabled || !ownerId(cfg)) return false
    const ownerConfig = applyPersonaOverrides(config, personaOf(cfg))
    if (channel)
      return channel.friend ? tickOne(cfg, config, channel.target.id) : tickOne(cfg, ownerConfig)
    if (
      !isMuted?.(chatIdOf(cfg)) &&
      !memoryOf()?.dislikes?.(ownerId(cfg)) &&
      (await tickOne(cfg, ownerConfig))
    )
      return true
    for (const qq of cfg.speakUp?.allow || []) {
      if (
        String(qq) === String(ownerId(cfg)) ||
        isMuted?.(chatIdOf(cfg, qq)) ||
        memoryOf()?.dislikes?.(qq)
      )
        continue
      if (await tickOne(cfg, config, String(qq))) return true
    }
  }

  async function fire(reason = '手动') {
    const cfg = getConfig()
    const config = applyPersonaOverrides(purposeConfig(cfg), personaOf(cfg))
    if (!config.enabled) return { outcome: 'disabled' }
    if (isMuted?.(chatIdOf(cfg))) return { outcome: 'muted' }
    if (!channel && memoryOf()?.dislikes?.(ownerId(cfg))) return { outcome: 'disliked' }
    if (!ownerId(cfg)) return { outcome: 'no-owner' }
    const state = loadState(config)
    return runOnce({ reason, config, state, force: true })
  }

  function state() {
    const normalized = loadState(purposeConfig(getConfig()))
    return {
      count: normalized.countToday,
      countToday: normalized.countToday,
      day: normalized.day,
      nextFireAt: normalized.nextFireAt,
      lastOutcome: normalized.lastOutcome,
      lastPurpose: normalized.lastPurpose,

      reminders: reminderList(),
      intentions: intentionList(),
    }
  }

  function status() {
    const config = purposeConfig(getConfig())
    return summarizePurposeState(loadState(config), { config, emotions: emotionItems() })
  }

  function drivesRule() {
    const cfg = getConfig()
    if (cfg.enabled === false) return ''

    if (!isOn(cfg.ext?.purpose)) return ''
    const s = readJson(stateFile(), null)
    if (!s) return ''
    const drives = s.drives || {}
    const top = PURPOSE_NEEDS.map((need) => ({
      need,
      label: NEED_LABELS[need] || need,
      score: Number(drives[need]) || 0,
    }))
      .filter((x) => x.score >= 0.35)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
    if (!top.length) return ''
    return `（你最近心里比较想要：${top.map((t) => t.label).join('、')}。它会自然影响你想聊什么，不用说出来。）`
  }

  {
    const bootConfig = purposeConfig(getConfig())
    log.info?.(
      `目的：醒着窗口派生安静时段 ${bootConfig.quietStart} ~ ${bootConfig.quietEnd}（起止相同 = 不启用安静时段）`,
    )
  }

  return {
    tick,
    checkPlans: () => {
      if (channel?.friend || channel?.busy() || isMuted?.(chatIdOf(getConfig()))) return false
      return tickReminders()
    },
    tickAppointments: () => {
      if (channel?.friend || isMuted?.(chatIdOf(getConfig()))) return false
      return tickAppointments()
    },
    fire,
    state,
    status,
    preview,
    run: fire,
    drivesRule,
    brokerReview,
    setEnginePolicySource,
    addReminder,
    closeReminder,
    addIntention,
    completeIntention,
    reschedule,
    closeIntention,
    intentions: intentionList,
    reminders: reminderList,
  }
}
