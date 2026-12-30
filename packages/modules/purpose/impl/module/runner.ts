import { followUpStatus } from './follow-up.ts'
import { isSessionBackoff } from '../../../../../src/chat/session-backoff.ts'
import {
  PURPOSE_NEEDS,
  ensurePurposeDay,
  planNextFire,
  markPurposeDelivered,
  markPurposeSkip,
  applyPurposeOutcome,
  inQuietHours,
  selectPurpose,
  parsePurposeMemo,
  recordOwnerReplyHours,
} from '../engine/index.ts'
import { resolveEmotion } from '../../../../../src/persona/emotions.ts'
import { MOOD_PREFIX, clampInt, cleanPurposeMessages } from './config.ts'

type RunOnceOptions = Partial<Record<'reason' | 'config' | 'state' | 'force' | 'friend', any>>

export function createPurposeRunner({
  channel, hub, chatIdOf, getConfig, prepare, use, reminderList, saveState, log, emotionItems,
  claimCare, promptFor, observeInbound, ownerId, engineCredential, memoryOf, moodOf,
}) {
  async function runOnce({
    reason = '定时',
    config,
    state,
    force = false,
    friend = '',
  }: RunOnceOptions = {}) {
    if (channel && !channel.available()) return { outcome: 'unavailable' }
    if (channel?.busy()) return { outcome: 'skipped-busy' }
    const cooldown = !channel && (
      hub.proactiveCooldown?.(chatIdOf(getConfig(), friend), 'purpose') ||
      hub.systemSessionCooldown?.('purpose', { key: friend })
    )
    if (cooldown) return { outcome: 'skipped-cooldown', retryAt: cooldown.retryAt }

    const cfg = getConfig()
    const roomCooldown = friend || channel ? null : hub.chatCooldown?.(chatIdOf(cfg))
    if (roomCooldown) return { outcome: 'skipped-cooldown', retryAt: roomCooldown.retryAt }
    const now = Date.now()
    ensurePurposeDay(state, now)
    if (!force && state.waitForInboundAt && state.lastInboundAt <= state.waitForInboundAt) {
      markPurposeSkip(state, {
        now,
        reason: 'waiting-inbound',
        nextFireAt: now + Math.max(config.gapMinMs, 60000),
      })
      saveState(state, friend)
      return { outcome: 'waiting-inbound' }
    }
    if (state.lastInboundAt > state.waitForInboundAt) state.waitForInboundAt = 0
    const startedAt = channel?.recent().at(-1)
    const ctx = await prepare(cfg, config, state, now, friend)
    const latest = channel?.recent().at(-1)
    if (
      channel &&
      (!channel.available() ||
        channel.busy() ||
        startedAt?.at !== latest?.at ||
        startedAt?.text !== latest?.text ||
        startedAt?.role !== latest?.role)
    )
      return { outcome: 'skipped-busy' }
    state.drives = ctx.drives
    state.drivesAt = now
    state.goals = ctx.goals
    state.observations = ctx.observations

    recordOwnerReplyHours(state, ctx.materials.items, now)
    mergeNeedFeedback(state, ctx.needFeedback)

    const planner =
      channel &&
      !friend &&
      !channel.friend &&
      cfg.speakUp?.reminderEnabled &&
      use?.('upcoming-care')
    const upcoming = planner?.suggest?.(
      reminderList(now).filter((row) => row.owner === channel.target.id),
      now,
    )
    const careSeed = upcoming && {
      kind: 'care',
      need: 'connect',
      action: 'care',
      text: upcoming.careTopic,
      source: 'reminder',
      sourceId: upcoming.id,
      weight: 3,
      at: upcoming.createdAt || 0,
      evidence: upcoming.careTopic,
    }
    const hasEnough =
      Boolean(careSeed || ctx.followUp || ctx.seeds.some((s) => ['work', 'interval'].includes(s.source))) ||
      (friend
        ? ctx.materials.items.length >= Math.max(1, config.minMaterials)
        : ctx.materials.items.length >= config.minMaterials ||
          state.pending.length > 0 ||
          ctx.persona.hasText)
    if (!hasEnough) {
      markPurposeSkip(state, {
        now,
        reason: 'materials',
        nextFireAt: planNextFire({
          now,
          config,
          lastRunAt: now,
          countToday: state.countToday,
          replyHours: state.replyHours,
          replyWeekday: state.replyWeekday,
        }),
      })
      saveState(state, friend)
      log.info?.(`目的（${reason}）：素材太少，改约下一次`)
      return { outcome: 'skipped-materials' }
    }

    const select = (seeds, goals, pending) =>
      selectPurpose({
        weigh: ctx.motives.weigh,
        seeds,
        goals,
        pending,
        history: state.history,
        config,
        drives: ctx.drives,
        now,
        lastMasterAt: ctx.lastMasterAt,
        emotions: emotionItems(),
      })
    const suggestion = careSeed && select([careSeed], [], [])
    const picked = suggestion?.purpose ? suggestion : select(ctx.seeds, ctx.goals, state.pending)
    ctx.motives.save()
    state.lastMaterialCount = ctx.materials.items.length
    state.lastCandidateCount = picked.candidates.length
    const firstContact =
      !friend &&
      !ctx.lastMasterAt &&
      !state.lastInboundAt &&
      !state.lastRunAt &&
      !state.lastSentAt &&
      !ctx.materials.items.length &&
      ctx.persona?.hasText
    if (!force && !picked.purpose && !firstContact) {
      markPurposeSkip(state, {
        now,
        reason: 'no-motive',
        nextFireAt: planNextFire({
          now,
          config,
          lastRunAt: now,
          countToday: state.countToday,
          replyHours: state.replyHours,
          replyWeekday: state.replyWeekday,
        }),
      })
      saveState(state, friend)
      return { outcome: 'skipped-no-candidate' }
    }
    if (
      picked.purpose && channel &&
      followUpStatus(
        channel.recent(),
        picked.purpose.evidence || picked.purpose.text,
        picked.purpose.at || 0,
        now,
      ) === 'declined'
    ) {
      markPurposeSkip(state, {
        now,
        reason: 'topic-closed',
        nextFireAt: planNextFire({
          now,
          config,
          lastRunAt: now,
          countToday: state.countToday,
          replyHours: state.replyHours,
          replyWeekday: state.replyWeekday,
        }),
      })
      saveState(state, friend)
      return { outcome: 'skipped-topic-closed' }
    }

    const care = upcoming && picked.purpose?.sourceId === upcoming.id
    if (care && !claimCare(upcoming.id)) return { outcome: 'skipped-no-candidate' }
    const careInstruction = care
      ? '\n这是明天的安排，可以自然关心一句或保持沉默。正式提醒尚未到点，到点会有单独的决策机会。'
      : ''
    const prompt =
      promptFor(
        cfg,
        config,
        picked.purpose,
        { ...ctx, candidates: picked.candidates },
        state,
        now,
        friend,
      ) + careInstruction

    const beforeAttempt = { ...state }
    markPurposeDelivered(state, { now, planned: picked.purpose })
    saveState(state, friend)

    const draftTurn = {}
    let raw = ''
    let genError = null
    const inChat = !channel && typeof hub.runTurnInChat === 'function'
    try {
      log.info?.(`目的（${reason}）：${picked.purpose?.text || '结合近期对话自主判断'}`)
      if (channel) {
        raw = await channel.generate(prompt, draftTurn)
      } else if (inChat) {
        const r = await hub.runTurnInChat(chatIdOf(cfg, friend), prompt, {
          noTools: true,
          timeoutMs: 180000,
          kind: 'purpose',
          suppressDelivery: true,
          userText: MOOD_PREFIX,
        })
        if (r && r.ok === false && r.reason === 'busy') {
          Object.assign(state, beforeAttempt)
          saveState(state, friend)
          log.info?.(`目的（${reason}）：主人在说话，这一轮让位`)
          return { outcome: 'skipped-busy' }
        }
        if (r && r.ok === false)
          throw Object.assign(new Error(r.error || '在私聊里生成失败'), { code: 'IN_CHAT_FAILED' })
        raw = String(r?.raw || '')
      } else {
        raw = await hub.runSystemTurn('purpose', 'QQ · 主动搭话（目的回合）', prompt, {
          timeoutMs: 180000,
          noTools: true,
          key: friend,
        })
      }
    } catch (error) {
      if (isSessionBackoff(error)) {
        Object.assign(state, beforeAttempt)
        saveState(state, friend)
        return { outcome: 'skipped-cooldown', retryAt: error.retryAt }
      }
      genError = error
      log.warn?.('目的：生成出错：', error?.message)
    }
    const memo = parsePurposeMemo(raw)
    const text = memo?.decision ? '' : cleanPurposeMessages(
      raw,
      { warn: (message) => log.warn?.(`目的：${message}`) },
      getConfig(),
    )
    let outcome
    const recent = channel?.recent() || []
    const inboundBefore = state.lastInboundAt
    observeInbound(state, friend)
    const finishedAt = Date.now()
    ensurePurposeDay(state, finishedAt)
    const skip = !force && inQuietHours(finishedAt, config) ? 'quiet' : ''
    const topicClosed = picked.purpose && channel && followUpStatus(
      recent,
      picked.purpose.evidence || picked.purpose.text,
      picked.purpose.at || 0,
      finishedAt,
    ) === 'declined'
    if (skip) markPurposeSkip(state, { now: finishedAt, reason: skip })
    if (skip || !text || topicClosed || state.lastInboundAt > Math.max(now, inboundBefore || 0)) {
      outcome = genError ? 'failed' : 'silent'
    } else {
      const live = getConfig()
      const careCancelled =
        care &&
        (!live.speakUp?.reminderEnabled ||
          use?.('upcoming-care') !== planner ||
          !reminderList().some((row) => row.id === upcoming.id && row.at > Date.now()))
      if (
        careCancelled ||
        !live.enabled ||
        (!channel && !friend && ownerId(cfg) !== ownerId(live))
      ) {
        Object.assign(state, beforeAttempt)
        saveState(state, friend)
        return { outcome: 'unavailable' }
      }
      if (channel) {
        const sent = await channel.send(text, 'purpose', draftTurn).catch((error) => {
          log.warn('主动投递失败', error.message)
          return false
        })
        outcome = sent ? 'sent' : 'delivery-failed'
      } else {
        try {
          const cred = friend ? null : engineCredential()

          const deliverOpts: Record<string, any> = { userText: MOOD_PREFIX, modelReply: true }
          if (cred) {
            deliverOpts.enginePolicy = cred
            deliverOpts.enginePolicyName = 'purpose'
          }
          const r = await hub.deliver(chatIdOf(cfg, friend), text, deliverOpts)

          outcome = r && typeof r === 'object' && String(r.sent || '').trim() ? 'sent' : 'silent'
        } catch (error) {
          outcome = 'delivery-failed'
          log.warn?.('目的：投递失败：', error?.message)
        }
      }
    }
    const following = picked.purpose?.kind === 'memory-follow-up'
    if (following && outcome === 'sent' && ctx.followUp) {
      try {
        await ctx.markFollowUp(ctx.followUp.id)
      } catch (e) {
        log.warn?.('更新跟进记录失败', e.message)
      }
    }

    applyPurposeOutcome(state, {
      now: Date.now(),
      config,
      outcome,
      text,
      memo: following || care || topicClosed || skip ? null : memo,
      planned: picked.purpose,
    })
    if (!friend) reportMood(picked.purpose, outcome, memo, chatIdOf(cfg, friend))
    saveState(state, friend)
    log.info?.(`目的：回合结束 ${outcome}（今天第 ${state.countToday} 次）`)
    return { outcome, text, memo }
  }

  function mergeNeedFeedback(state, stats) {
    if (!stats || typeof stats !== 'object') return
    const cur =
      state.needFeedback && typeof state.needFeedback === 'object' ? state.needFeedback : {}
    for (const need of PURPOSE_NEEDS) {
      const s = stats[need]
      if (!s || typeof s !== 'object') continue
      const slot = cur[need] || (cur[need] = { positive: 0, negative: 0, neutral: 0 })
      slot.positive = clampInt((Number(slot.positive) || 0) + (Number(s.positive) || 0), 0, 0, 9999)
      slot.negative = clampInt((Number(slot.negative) || 0) + (Number(s.negative) || 0), 0, 0, 9999)
      slot.neutral = clampInt((Number(slot.neutral) || 0) + (Number(s.neutral) || 0), 0, 0, 9999)
    }
    state.needFeedback = cur
  }

  function reportMood(purpose, outcome, memo = null, chatId = '') {
    if (outcome !== 'sent') return
    const m = moodOf()
    if (!m) return
    const emotion = resolveEmotion(emotionItems(), purpose?.emotion)

    if (emotion && typeof m.feel === 'function') {
      try {
        m.feel(emotion, { weight: 0.45, chatId })
      } catch {}
    }
    if (typeof m.nudge !== 'function') return
    const item = emotionItems().find((e) => e.key === emotion)
    const delta = item ? Math.round(item.valence * (4 + item.arousal * 2)) : 0
    const feel = Math.max(-10, Math.min(10, Number(memo?.feelings?.moodDelta) || 0))
    const total = delta + feel
    if (!total) return
    try {
      m.nudge(total, `主动搭话：${String(purpose?.text || '').slice(0, 20)}`, chatId)
    } catch {}
  }

  return runOnce
}
