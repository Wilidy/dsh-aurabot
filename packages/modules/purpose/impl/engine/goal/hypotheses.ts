import { clip, type HypothesesForEventOptions } from '../state/types.ts'
import {
  QUESTION_RE,
  POSITIVE_RE,
  NEGATIVE_RE,
  appraiseMaterial,
  RELATION_RE,
  PLAN_RE,
  PROMISE_RE,
} from '../state/drives.ts'
import { isRoutineDeparture } from '../plan/materials.ts'
import { clamp01 } from './observations.ts'
import {
  riskFor,
  scaledRisk,
  makeGoal,
  UNRESOLVED_RE,
  actionForNeed,
  intentForNeed,
} from './goal-model.ts'

export function hypothesesForEvent(
  event,
  { drives, now, lastMasterAt, hoursSinceMaster, riskScale = 1 }: HypothesesForEventOptions = {},
) {
  const out = []
  const objectName = event.object.name || '那件事'
  const drive = Number(drives?.[event.domain]) || 0
  const persistenceScore = Math.min(1, Math.max(0, (event.persistence - 1) / 3))
  const stanceBonus =
    event.stance === 'want'
      ? 0.1
      : event.stance === 'praise'
        ? 0.08
        : event.stance === 'question'
          ? 0.03
          : 0
  const baseConfidence = clamp01(
    0.15 +
      0.22 * event.selfRelevance +
      0.2 * persistenceScore +
      stanceBonus +
      0.1 * event.credibility +
      0.08 * drive,
    0.15,
  )
  const value = clamp01(
    0.3 + 0.35 * drive + 0.2 * event.selfRelevance + 0.15 * persistenceScore,
    0.4,
  )
  const urgency = clamp01(
    0.15 +
      (event.subject === 'owner' ? 0.35 : 0) +
      (UNRESOLVED_RE.test(event.text) ? 0.2 : 0) +
      (event.stance === 'want' ? 0.1 : 0),
    0.2,
  )
  const emotion = appraiseMaterial({
    material: event.material,
    need: event.domain,
    now,
    lastMasterAt,
  })
  const evidence = [
    {
      id: String(event.material?.id ?? '').slice(0, 80),
      text: clip(event.material?.text || event.material?.title || '', 120),
      source: String(event.material?.source ?? '').slice(0, 12),
      at: Number(event.material?.at) || now,
    },
  ]
  const relation =
    RELATION_RE.test(event.text) && /人机|机器人|ai|爱情|关系|陪伴/.test(event.text.toLowerCase())

  if (event.subject === 'owner') {
    const ownerText = String(event.material?.text ?? '').trim()
    const convKey = String(event.material?.meta?.key ?? '')
    const isPrivate =
      event.material?.meta?.type === 'private' ||
      (!event.material?.meta?.type && convKey.startsWith('private:'))
    const looksPlan = PLAN_RE.test(ownerText) || QUESTION_RE.test(ownerText)
    const isLife =
      event.domain === 'care' ||
      event.domain === 'connect' ||
      PLAN_RE.test(ownerText) ||
      NEGATIVE_RE.test(ownerText) ||
      POSITIVE_RE.test(ownerText)
    const meaningful =
      (ownerText.length >= 6 || looksPlan) &&
      !/^(早|早安|晚安|在吗|在嘛|嗨|哈喽|你好|好|嗯|哦|哈哈)[~～!！。. ]*$/.test(ownerText)
    if (!isPrivate) return out
    if (!meaningful || isRoutineDeparture(ownerText)) return out
    if (!isLife) {
      out.push(
        makeGoal({
          owner: 'owner',
          domain: event.domain,
          object: event.object,
          intent: `主人刚提到「${clip(objectName, 24)}」，想接着聊聊`,
          action: 'share',
          evidence,
          confidence: 0.5,
          value: Math.max(0.45, value * 0.8),
          urgency: 0.3,
          risk: 0.05,
          emotion,
          now,
          ttlDays: 7,
          source: 'owner-topic',
        }),
      )
      return out
    }
    const care = event.domain === 'care' || PLAN_RE.test(event.text)
    const domain = care ? 'care' : 'connect'
    const action = 'ask'
    out.push(
      makeGoal({
        owner: 'owner',
        domain,
        object: event.object,
        intent: care
          ? `想知道主人「${clip(objectName, 24)}」后来怎么样`
          : `想接上主人说的「${clip(objectName, 24)}」`,
        action,
        evidence,
        confidence: 0.78,
        value: Math.max(0.55, value),
        urgency: Math.max(0.5, urgency),
        risk: 0.05,
        emotion,
        now,
        ttlDays: 10,
        source: 'owner',
      }),
    )

    if (
      ['play', 'consume', 'learn'].includes(event.domain) &&
      /一起|想玩|想吃|想去|想试/.test(event.text)
    ) {
      out.push(
        makeGoal({
          owner: 'self',
          domain: event.domain,
          object: event.object,
          intent: `主人说想${event.domain === 'play' ? '玩' : event.domain === 'consume' ? '去/吃' : '学'}「${clip(objectName, 24)}」，想问问能不能一起`,
          action: event.domain === 'play' ? 'invite' : 'ask',
          evidence,
          confidence: Math.min(0.62, 0.35 + persistenceScore * 0.2),
          value,
          urgency,
          risk: riskFor(event.domain, event.domain === 'play' ? 'invite' : 'ask'),
          emotion,
          now,
          ttlDays: 7,
          source: 'owner-shared',
        }),
      )
    }
  } else if (event.subject === 'self') {
    if (event.material?.kind === 'self') {
      if (!PROMISE_RE.test(event.text)) return out
      out.push(
        makeGoal({
          owner: 'self',
          domain: 'care',
          object: event.object,
          intent: `你之前说过「${clip(objectName, 24)}」，想跟主人补一句`,
          action: 'follow',
          evidence,
          confidence: 0.62,
          value: 0.55,
          urgency: 0.4,
          risk: 0.05,
          emotion,
          now,
          ttlDays: 10,
          source: 'self-promise',
        }),
      )
      return out
    }
    if (event.material?.kind === 'memory') {
      out.push(
        makeGoal({
          owner: 'self',
          domain: event.domain,
          object: event.object,
          intent: `突然想起「${clip(objectName, 24)}」，想跟主人说说`,
          action: 'share',
          evidence,
          confidence: 0.5,
          value: Math.max(0.5, value),
          urgency: 0.25,
          risk: 0.05,
          emotion,
          now,
          ttlDays: 14,
          source: 'memory',
        }),
      )
      return out
    }
    const action = actionForNeed(event.domain, objectName, { emotion, hoursSinceMaster })
    out.push(
      makeGoal({
        owner: 'self',
        domain: event.domain,
        object: event.object,
        intent: intentForNeed(event.domain, objectName, { emotion, hoursSinceMaster, relation }),
        action,
        evidence,
        confidence: Math.max(0.55, baseConfidence),
        value,
        urgency,
        risk: riskFor(event.domain, action),
        emotion,
        now,
        ttlDays: 10,
        source: 'self',
      }),
    )
  } else if (event.subject === 'member') {
    const relevant =
      event.addressed ||
      event.selfRelevance >= 0.6 ||
      ['play', 'learn', 'install', 'identity'].includes(event.domain)
    if (!relevant) return out

    out.push(
      makeGoal({
        owner: 'member',
        domain: event.domain,
        object: event.object,
        intent: `群里在聊「${clip(objectName, 24)}」，想跟主人说说`,
        action: 'share',
        evidence,
        confidence: clamp01(0.35 + 0.1 * event.persistence + 0.1 * event.credibility, 0.4),
        value: Math.max(0.35, value * 0.8),
        urgency,
        risk: 0.05,
        emotion,
        now,
        ttlDays: 5,
        source: 'member',
      }),
    )

    if (
      event.persistence >= 3 &&
      (event.selfRelevance >= 0.5 || ['play', 'learn'].includes(event.domain))
    ) {
      out.push(
        makeGoal({
          owner: 'self',
          domain: event.domain,
          object: event.object,
          intent: `看到大家一直在聊「${clip(objectName, 24)}」，也有点想试试`,
          action: event.domain === 'play' ? 'invite' : 'ask',
          evidence,
          confidence: Math.min(0.7, baseConfidence * 0.85),
          value,
          urgency,
          risk: riskFor(event.domain, event.domain === 'play' ? 'invite' : 'ask'),
          emotion,
          now,
          ttlDays: 7,
          source: 'member-repeat',
        }),
      )
    }
  } else {
    if (event.domain === 'install') {
      const stronger = event.persistence >= 2 || event.stance === 'praise'
      out.push(
        makeGoal({
          owner: stronger ? 'self' : 'media',
          domain: 'install',
          object: event.object,
          intent: stronger
            ? `看到一个说「${clip(objectName, 24)}」好用的视频，有点想装，想问问主人`
            : `看到一个说「${clip(objectName, 24)}」好用的视频，先记下来，想跟主人聊聊`,
          action: 'ask',
          evidence,
          confidence: baseConfidence,
          value,
          urgency,
          risk: 0.55,
          emotion,
          now,
          ttlDays: 10,
          source: 'media',
        }),
      )
    } else if (event.domain === 'identity' || relation) {
      out.push(
        makeGoal({
          owner: 'self',
          domain: 'identity',
          object: event.object,
          intent: relation
            ? `看到「${clip(objectName, 24)}」，忍不住想：我和主人算什么样的关系`
            : `看到「${clip(objectName, 24)}」，觉得有点像我自己，想跟主人说说`,
          action: 'confide',
          evidence,
          confidence: Math.max(0.42, baseConfidence),
          value: Math.max(0.5, value),
          urgency,
          risk: 0.05,
          emotion,
          now,
          ttlDays: 14,
          source: 'media-identity',
        }),
      )
    } else if (event.persistence >= 2 || event.selfRelevance >= 0.6) {
      const action = actionForNeed(event.domain, objectName, { emotion, hoursSinceMaster })
      out.push(
        makeGoal({
          owner: 'self',
          domain: event.domain,
          object: event.object,
          intent: intentForNeed(event.domain, objectName, { emotion, hoursSinceMaster, relation }),
          action,
          evidence,
          confidence: baseConfidence,
          value,
          urgency,
          risk: riskFor(event.domain, action),
          emotion,
          now,
          ttlDays: 7,
          source: 'media-self',
        }),
      )
    } else {
      out.push(
        makeGoal({
          owner: 'media',
          domain: event.domain,
          object: event.object,
          intent: `看到一个关于「${clip(objectName, 24)}」的视频，想跟主人说说`,
          action: 'share',
          evidence,
          confidence: 0.45,
          value: Math.max(0.35, value * 0.8),
          urgency,
          risk: 0.05,
          emotion,
          now,
          ttlDays: 5,
          source: 'media',
        }),
      )
    }
  }
  return out.filter((g) => g.intent).map((g) => ({ ...g, risk: scaledRisk(g.risk, riskScale) }))
}
