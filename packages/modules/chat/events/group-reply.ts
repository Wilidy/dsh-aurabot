import { recordStep } from '../../../../src/core/message/receipt.ts'
import { chatPolicy } from '../../../../src/core/module/context/chat-policy.ts'
import { personaScope, personaGroupPolicy, personaWakeWords } from '../../../../src/persona/personas.ts'
import { policyFor, decideGroupReply } from '../../../../src/chat/policy/rules/group.ts'
import { createGroupScenes } from '../../../../src/chat/policy/rules/group-scene.ts'
import { sleep } from '../context/context.ts'
import { interestWeight } from '../../../../src/chat/interest.ts'

export function createGroupReply({ groups, policy, turnGuard, log, pnow, isDisposed }) {
  const scenes = groups.scenes ?? createGroupScenes()
  const { groupBuf, groupSaid, groupEngaged, groupEngagedRun, groupInterjects, groupMusts } = groups
  const { random, hooks, maybeReact, mood } = policy

  return async function groupReply({
    cfg, msg, groupEntry, quotedBot, quoteDeleted, account, admin, botSender, pace, poke,
    requested, now, logIncoming, wasCleared,
  }) {
    const triggers = cfg.chat?.triggers || {}
    const effectiveWakeWords = personaWakeWords(cfg, pnow())
    const personaGroup = personaGroupPolicy(cfg, pnow())
    const basePolicy = policyFor(
      { ...personaGroup, ...cfg.group, wakeWords: effectiveWakeWords },
      cfg.group.overrides,
      msg.groupId,
    )

    const pol0 =
      pace === 'quiet'
        ? { ...basePolicy, interjectChance: 0, proactiveEnabled: false, engagedEnabled: false }
        : pace === 'chatty'
          ? {
              ...basePolicy,
              interjectChance: 0.4,
              proactiveEnabled: true,
              engagedEnabled: true,
            }
          : basePolicy
    if (groupEntry?.voicePromise) {
      await Promise.race([groupEntry.voicePromise, sleep(2000)])
      if (groupEntry.voiceText) msg.wakeText += ' ' + groupEntry.voiceText
      if (isDisposed() || wasCleared()) return
    }
    const wakeText = msg.forwardCaption !== undefined && triggers.forwardName === false
      ? [msg.forwardCaption, groupEntry.voiceText].filter(Boolean).join(' ')
      : msg.wakeText
    const wake =
      pol0.wakeWords?.some((word) => word && wakeText.includes(word)) &&
      !(pol0.ignoreAtOthers && msg.atOthers && !msg.mentioned)
    const called = msg.mentioned || quotedBot || wake
    const enabledCall =
      (msg.mentioned && triggers.mention !== false) ||
      (quotedBot && triggers.quote !== false) ||
      (wake && triggers.name !== false)
    if (!poke && called && !enabledCall) {
      recordStep(msg, '对应的提及、引用或唤醒词触发已关闭')
      await logIncoming()
      return
    }
    const pluginCall = requested && pace !== 'quiet' && !msg.atOthers
    const pol = {
      ...pol0,
      wakeWords: triggers.name === false ? [] : pol0.wakeWords,
      interjectChance: Math.min(1, pol0.interjectChance * mood().chatty),
    }

    const scope = JSON.stringify([
      msg.platform,
      msg.botId,
      personaScope.getStore() || pnow(),
      msg.chatId,
      chatPolicy.getStore()?.signature,
    ])
    const pending = turnGuard.pending.get(msg.chatId)
    const batches = [pending, ...(pending?.following || []), turnGuard.busyTurns.get(msg.chatId)]
    const collecting = batches.filter((batch) => batch?.sceneScope === scope)
    if (quotedBot && msg.replyId && !quoteDeleted)
      groupEntry.verifiedBotQuote = scenes.confirmedQuote(scope, msg.replyId, now)
    const retries = collecting.filter(
      (batch) => batch.retryContent && batch.senders?.has(msg.userId),
    )
    const scene = scenes.observe(scope, {
      retrySceneId: retries.length === 1 ? retries[0].sceneId : undefined,
      mid: msg.messageId,
      uid: msg.userId,
      pendingSceneIds: collecting
        .filter((batch) => batch !== turnGuard.busyTurns.get(msg.chatId))
        .map((batch) => batch.sceneId),
      text: groupEntry.text,
      at: now,
      replyId: quoteDeleted ? '' : msg.replyId,
      atIds: msg.atTargets.map((target) => target.id),
      called: Boolean(enabledCall || poke || pluginCall),
      activeSceneId:
        turnGuard.busyTurns.get(msg.chatId)?.sceneScope === scope
          ? turnGuard.busyTurns.get(msg.chatId).sceneId
          : undefined,
      quotedBot,
      hasImage: msg.images.length > 0,
      mediaOnly: groupEntry.mediaOnly,
    })
    if (scene.duplicate) {
      recordStep(msg, '重复消息已忽略')
      const entries = groupBuf.get(msg.chatId)
      if (entries?.includes(groupEntry)) entries.splice(entries.indexOf(groupEntry), 1)
      return
    }
    const correcting = collecting.find(batch =>
      batch.recallBy === String(msg.userId) && now <= batch.recallUntil)
    if (correcting && !msg.atOthers && !msg.replyId) {
      scene.sceneId = correcting.sceneId
      scene.kind = 'continue'
      scene.reason = '撤回后的更正'
    }
    groupEntry.sceneScope = scope
    groupEntry.account = account
    groupEntry.scene = scene
    const recent = (groupBuf.get(msg.chatId) || []).filter(
      (row) => row.sceneScope === scope && now - row.t < pol.activeWindowSec * 1000,
    )
    const continuing = collecting.some((batch) => batch.sceneId === scene.sceneId)
    const weight = interestWeight(
      hooks?.groupInterest?.(msg.chatId, msg.userId, wakeText),
      wakeText,
      pol.interests,
      recent,
      now,
    )
    if (pol.interjectChance > 0 && pol.interjectChance < 1)
      pol.interjectChance = Math.min(1, pol.interjectChance * weight)
    const decision = decideGroupReply({
      policy: pol,
      botSender,
      addressed: Boolean(msg.mentioned || quotedBot),
      scene,
      continuing,
      now,
      hour: new Date(now).getHours(),
      fromOwner: admin,
      engagedRun: groupEngagedRun.get(msg.chatId) || 0,
      joined: now < (groupEngaged.get(msg.chatId) || 0),
      recentCount: recent.length,
      rand: random,
      interjectTimes: [
        ...(groupInterjects.get(msg.chatId) || []),
        ...[pending, ...(pending?.following || [])]
          .filter((batch) => batch?.mode === 'interject')
          .map((batch) => batch.firstAt),
      ],
      botReplyTimes: groupSaid.get(msg.chatId) || [],
      mustTimes: groupMusts.get(msg.chatId) || [],
    })
    const initialReason = decision.reply ? '' : decision.reason
    if (hooks?.groupDecide) {
      try {
        const next = await hooks.groupDecide(decision, {
          msg,
          policy: pol,
          recentTexts: recent.slice(-6).map((row) => row.text),
          scene,
        })
        if (next && typeof next === 'object') Object.assign(decision, next)
      } catch (error) {
        log.warn('扩展模块改群聊决定出错：', error.message)
      }
    }
    if (isDisposed() || wasCleared()) return
    const priority =
      (decision.mode === 'must' ? 5 : decision.mode === 'engaged' ? 3 : 1) + (admin ? 2 : 0) + weight
    hooks?.attention?.focus(pnow(), msg.chatId, account.selfId, scene.sceneId, priority, decision.reply)
    void maybeReact(msg)
    if (!decision.reply) {
      recordStep(msg, initialReason && initialReason === decision.reason ? '未接话 · ' + initialReason : '扩展插件选择不接话')
      log.debug(
        `群 ${msg.groupId} 消息 ${msg.messageId}：${scene.kind}（${scene.reason}），${decision.reason}`,
      )
      await logIncoming()
      return
    }
    groupEntry.direct = Boolean(
      msg.messageId &&
        msg.messageId !== '0' &&
        msg.userId &&
        ((msg.mentioned && triggers.mention !== false) ||
          (quotedBot && triggers.quote !== false)),
    )
    groupEntry.wake = Boolean(enabledCall || poke || pluginCall)
    groupEntry.budgetPolicy = pol
    groupEntry.scene = { ...scene, reason: decision.reason }
    log.info(
      `群 ${msg.groupId} / ${msg.messageId}：${decision.reason}，合批等待 ${scene.waitMs}ms`,
    )
    return decision.mode
  }
}
