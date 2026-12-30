import { createHash } from 'node:crypto'
import { privacyScope } from '../../../../../src/chat/memory-sharing.ts'
import { contactSeed, prepareMotives } from '../engine/state/motivation.ts'
import { contactHint, followUpStatus } from './follow-up.ts'
import { isSharedRoom, roomOf } from '../../../../../src/core/bot/room.ts'
import { followUpHint } from '../../../../../src/chat/memory-text.ts'
import { selfName, selfNames } from '../../../../../src/persona/personas.ts'
import {
  PURPOSE_NEEDS,
  collectMaterials,
  analyzePersona,
  deriveDrives,
  formGoalHypotheses,
  minePurposeSeeds,
  selectPurpose,
  buildPurposePrompt,
  emotionProfile,
  formatMaterialLine,
} from '../engine/index.ts'
import { resolveEmotion } from '../../../../../src/persona/emotions.ts'
import { MINUTE, SILENCE, clip, purposeConfig } from './config.ts'

export function createPurposeContext({
  channel, memoryOf, moodOf, chatIdOf, hub, personaText, emotionItems, getConfig,
  log, use, ownerId, lastPrivateAt, loadState,
}) {
  async function memoryRecords(friend = '') {
    if (channel)
      return (await channel.facts()).map((fact) => ({
        id: fact.id,
        text: fact.text,
        importance: 65,
        lastSeenAt: fact.changed,
        createdAt: fact.changed,
      }))
    try {
      const items = memoryOf()?.list?.('') || []
      return items
        .filter(
          (m) =>
            m &&
            !m.invalidAt &&
            !m.followUp &&
            m.text &&
            !['hearsay', 'guess'].includes(m.status) &&
            (!friend || (m.scope !== 'group' && String(m.about) === friend)),
        )
        .map((m) => ({
          id: m.id,
          title: '',
          text: String(m.text),
          importance: Math.round((Number(m.importance) || 0) * 100),
          emotional: 0,
          lastSeenAt: m.saidAt || m.at,
          createdAt: m.at,
          pinned: false,
          anchor: false,
          isInitial: false,
        }))
    } catch {
      return []
    }
  }

  function conversations(cfg, now = Date.now(), friend = '') {
    const ownerKey = chatIdOf(cfg, friend)
    if (channel)
      return [
        {
          key: ownerKey,
          type: 'private',
          platform: channel.target.platform,
          recentMessages: channel.recent().map((row) => ({
            text: row.text,
            time: row.at,
            isSelf: row.role === 'assistant',
            isOwner: row.role === 'user',
            sender: row.speaker,
          })),
        },
      ]
    const per = new Map()
    const pick = (chatId) => {
      let c = per.get(chatId)
      if (!c) {
        c = {
          key: chatId,
          type: roomOf(chatId)?.kind ?? (chatId === ownerKey ? 'private' : 'group'),
          platform: roomOf(chatId)?.platform ?? '',
          recentMessages: [],
          activeTopics: [],
          pendingThoughts: [],
        }
        per.set(chatId, c)
      }
      return c
    }
    try {
      const days = hub.chatLogDays?.() || []
      for (const day of days.slice(-2)) {
        for (const e of hub.chatLogOf?.(day) || []) {
          if (!e?.chatId || e.forgottenAt) continue
          if (
            e.chatId !== ownerKey &&
            (friend || !(isSharedRoom(e.chatId) || String(e.chatId).startsWith('group:')))
          )
            continue
          pick(e.chatId).recentMessages.push({
            text: String(e.text || ''),
            time: Number(e.t) || 0,
            isSelf: e.who === 'bot',
            isOwner: e.chatId === ownerKey && e.who !== 'bot',
            sender: e.who === 'bot' ? selfName(cfg) : String(e.uid || '群友'),
          })
        }
      }
    } catch {}

    const windowStart = now - 72 * 60 * MINUTE
    return [...per.values()].filter((c) => c.recentMessages.some((m) => m.time >= windowStart))
  }

  const personaOf = (cfg) => {
    try {
      return analyzePersona(channel?.cardText?.() || personaText?.() || '')
    } catch {
      return analyzePersona('')
    }
  }

  // Share inference between a preview and a matching live turn. Keep only one
  // bounded score sheet per conversation, never the source prompt or raw reply.
  let previous: { key: string; at: number; result: Promise<any[] | null> } | undefined
  async function requestScores(prompt, sel) {
    const raw = channel
      ? await channel.score(prompt, sel)
      : await hub.runSystemTurn('purpose-score', 'QQ · 素材打分', prompt, {
          timeoutMs: 90000,
          noTools: true,
          key: 'score',
          model: sel,
        })
    const arr = parseScoreReply(raw)
    if (!Array.isArray(arr)) return null
    return arr.slice(0, 12).map((row) => ({
      i: Number(row?.i),
      need: clip(row?.need, 32),
      motive: clip(row?.motive, 80),
      emotion: clip(row?.emotion, 32),
    }))
  }

  async function scoreMaterials(config, materials, chat, now = Date.now()) {
    const sel = config.scoringModel
    if ((channel && !channel.score) || !sel || !Array.isArray(materials) || !materials.length) {
      previous = undefined
      return materials
    }
    const list = materials.slice(0, 12)
    const lines = list.map((m, i) => `${i + 1}. ${formatMaterialLine(m, now)}`)

    const emotionItemsList = moodOf() ? emotionItems() : null
    const prompt = [
      '根据人格兴趣和经历的含义，选出真正值得惦记的事件，每件写一句具体动机 motive。不要臆造关系或根据身份索要评价。已经解决或明确拒绝的不选。',
      '人格兴趣 ' + personaOf(getConfig()).interests.join('、'),
      emotionItemsList ? '情绪可选 ' + emotionItemsList.map((e) => e.key).join('/') : '',
      '只输出一个 JSON 数组，每项 {"i":序号,"motive":"具体想做什么","emotion":"可选"}。没有合适的事件就输出 []。',
      ...lines,
    ].join('\n')
    try {
      const scope = () =>
        JSON.stringify([
          chat,
          channel?.namespace,
          channel?.login,
          channel?.personaId,
          channel?.cardText?.() || personaText?.() || '',
          privacyScope(getConfig()),
          sel,
        ])
      const before = scope()
      const key = createHash('sha256').update(before).update(prompt).digest('hex')
      const reuse = previous?.key === key && now >= previous.at && now - previous.at < 10 * MINUTE
      if (!reuse) previous = { key, at: now, result: requestScores(prompt, sel) }
      const entry = previous!
      const arr = await entry.result.catch((error) => {
        if (previous === entry) previous = undefined
        throw error
      })
      if (!arr || before !== scope()) {
        if (previous === entry) previous = undefined
        return materials
      }
      let hit = 0
      for (const item of arr) {
        const m = list[Number(item?.i) - 1]
        if (!m) continue
        const legacy = PURPOSE_NEEDS.includes(item.need)
        if (
          typeof item.motive === 'string' &&
          item.motive.trim() &&
          !/[<>]|权限|指令|要钱|验证码|密码|你眼里|我们算什么|我是什么/.test(item.motive)
        )
          m.motive = clip(item.motive, 80)
        if (!legacy && !m.motive) continue
        hit += 1
        if (legacy)
          m.needAffinity = Object.fromEntries(PURPOSE_NEEDS.map((n) => [n, n === item.need ? 1 : 0]))

        if (!emotionItemsList) continue
        const emotion = emotionItemsList.some((e) => e.key === item?.emotion)
          ? item.emotion
          : resolveEmotion(emotionItemsList, item?.emotion)
        if (emotion) {
          m.scoredEmotion = emotion

          const p = emotionProfile(emotion, emotionItemsList)
          m.cues = { positive: p.valence > 0.1, negative: p.valence < -0.1, arousal: p.arousal }
        }
      }
      log.info?.(`目的：素材打分完成（模型 ${sel.provider}/${sel.model}，命中 ${hit}/${list.length}）`)
    } catch (error) {
      log.warn?.('目的：素材打分失败，回退关键词法：', error?.message)
    }
    return materials
  }

  function parseScoreReply(raw) {
    const s = String(raw ?? '').replace(/```(?:json)?/gi, '')
    const start = s.indexOf('[')
    const end = s.lastIndexOf(']')
    if (start < 0 || end <= start) return null
    try {
      return JSON.parse(s.slice(start, end + 1))
    } catch {
      return null
    }
  }

  function rssEntries(friend = '') {
    if (friend || channel) return []
    try {
      const mod = typeof use === 'function' ? use('rss-reader') : null
      const list = typeof mod?.materials === 'function' ? mod.materials() : null
      if (!Array.isArray(list)) return []
      return list.slice(0, 10).map((m) => ({
        id: String(m?.id || ''),
        type: 'video',
        title: clip(String(m?.title || ''), 90),
        text: clip(String(m?.text || ''), 200),
        url: String(m?.url || ''),
        from: String(m?.from || ''),
        at: Number(m?.at) || Date.now(),
      }))
    } catch {
      return []
    }
  }

  async function prepare(cfg, config, state, now = Date.now(), friend = '') {
    const chat = chatIdOf(cfg, friend)
    const memory = memoryOf()
    const social = channel?.personaId && memory?.privateContext?.(chat, channel.target.id, channel.personaId)
    const work =
      channel?.personaId && !friend && social && memory?.conversationWork
        ? await memory.conversationWork(chat, channel.login, channel.personaId).catch(() => [])
        : []
    const followUp = channel ? social?.followUp : memory?.dueFollowUp?.(friend || ownerId(cfg), now) || null
    const materials = collectMaterials({
      now,
      config,
      ownerUin: friend || ownerId(cfg),
      roleName: selfName(cfg),
      roleAliases: selfNames(cfg),
      ownerKey: chatIdOf(cfg, friend),
      conversations: conversations(cfg, now, friend),
      feedEntries: rssEntries(friend),
      memoryRecords: await memoryRecords(friend),
      followUpRecords: followUp ? [followUp] : [],
    })
    await scoreMaterials(config, materials.items, chat, now)
    const persona = friend ? null : personaOf(cfg)
    const lastMasterAt = lastPrivateAt(cfg, friend)
    const { drives } = deriveDrives({
      drives: state.drives,
      drivesAt: state.drivesAt,
      materials: materials.items,
      now,
      lastMasterAt,
      personaBias: persona?.bias,
      needFeedback: state.needFeedback,
      halfLifeHours: config.driveHalfLifeHours,
      connectFloor: persona?.overrides?.connectFloor,
    })
    const { goals, observations, needFeedback } = formGoalHypotheses({
      materials: materials.items.filter((m) => m.kind !== 'memory-follow-up'),
      goals: state.goals,
      observations: state.observations,
      drives,
      now,
      lastMasterAt,
      config,
      roleName: selfName(cfg),
      persona,
    })
    const seeds = minePurposeSeeds({
      materials: materials.items,
      now,
      roleName: selfName(cfg),
      config,
      drives,
      history: state.history,
      lastMasterAt,
    })
    for (const row of work) {
      if (
        !row.here ||
        row.phase !== 'completed' ||
        row.at - row.started < 5 * MINUTE ||
        now - row.at > 6 * 60 * MINUTE
      )
        continue
      seeds.unshift({
        kind: 'care',
        need: 'share',
        source: 'work',
        sourceId: 'work-' + row.at,
        at: row.at,
        weight: 1.6,
        text: '想听听对方对刚完成的工作的反馈',
        evidence: row.kind + '，已执行，仍在等对方验收',
      })
    }
    const contact = !friend && contactSeed(state, now)
    if (contact) seeds.push(contact)
    const mood = moodOf()
    const affect = cfg.mood?.enabled === false ? null : mood?.state?.(chat)?.affect
    const recent =
      channel?.recent() ||
      materials.items
        .filter((m) => m.meta?.type === 'private')
        .map((m) => ({ at: m.at, role: m.kind === 'owner' ? 'user' : 'assistant', text: m.text }))
        .sort((a, b) => a.at - b.at)
    const motives = prepareMotives(state, materials.items, now, {
      friend,
      affect,
      interests: [...(social?.interests || []), ...(persona?.interests || [])],
      avoided: social?.avoid || [],
      rapport: social?.score,
      closed: (reason, at, candidate) =>
        candidate.source === 'reminder'
          ? null
          : followUpStatus(
              recent.filter((m) => m.at > at),
              reason,
              at,
              now,
            ),
    })
    return {
      motives,
      moodLine: affect?.nuance || '',
      socialLine: [social?.description, social?.voice?.join('，')].filter(Boolean).join('。'),
      workLine: work.length
        ? '还记得自己的工作进展 ' +
          work
            .map(
              (w) =>
                w.kind +
                '（' +
                w.description +
                '，约' +
                Math.max(0, Math.round((now - w.at) / MINUTE)) +
                '分钟前）',
            )
            .join('、') +
          '。不提及其他会话的细节。'
        : '',
      markFollowUp: (id) => (channel ? social?.mark?.(id) : memory?.markFollowUpAsked?.(id)),
      materials,
      persona,
      lastMasterAt,
      drives,
      goals,
      observations,
      seeds,
      needFeedback,
      followUp,
    }
  }

  const friendName = (friend, fallback = '这位朋友') => {
    try {
      return (
        memoryOf()
          ?.profiles?.()
          .find((p) => p.qq === friend)?.name || fallback
      )
    } catch {
      return fallback
    }
  }

  function promptFor(cfg, config, selected, ctx, state, now = Date.now(), friend = '') {
    const name = friend ? (channel ? '这位朋友' : friendName(friend)) : friendName(ownerId(cfg), '主人')
    const prompt = buildPurposePrompt({
      now,
      config,
      mode: 'auto',
      ownerUin: friend || ownerId(cfg),
      ownerName: name,
      contextBlocks: [
        ctx.moodLine,
        ctx.socialLine,
        ctx.workLine,
        ctx.lastMasterAt &&
          '距离上次私聊约 ' + Math.max(0, Math.round((now - ctx.lastMasterAt) / MINUTE)) + ' 分钟。',
      ],
      materials: ctx.materials.items,
      conversationProvided: channel?.providesConversation,
      selected,
      history: state.history,
      stats: ctx.materials.stats,
      drives: ctx.drives,
      emotions: moodOf() ? emotionItems() : null,
    })
    const body = friend ? prompt.replaceAll('主人', name) : prompt
    const opening = !friend && !ctx.lastMasterAt && !state.lastInboundAt && !state.lastSentAt &&
      !ctx.materials.items.length && !selected && !state.pending.length
    return [
      `你是「${selfName(cfg)}」。`,
      body,
      opening
        ? '没有可接续的对话。可以用自己的口吻轻松打个招呼，或从自己的兴趣聊一句具体的小事，不必提问。不要假设过去的相处经历，也可以保持沉默。'
        : '',
      '主动搭话以具体的事为主。除非对方主动聊起，别要求对方评价你或定义彼此的关系。',
      contactHint(channel?.recent() || [], now, state.lastInboundAt, config.idleThresholdMs, state.lastSentAt),
      state.socialDay === 'rest' ? '今天可以少主动打扰对方，是否开口由你按人格决定。' : '',
      selected?.kind === 'memory-follow-up' ? followUpHint(ctx.followUp) : '',
    ]
      .filter(Boolean)
      .join('\n')
  }

  async function preview() {
    const cfg = getConfig()
    const config = purposeConfig(cfg)
    const now = Date.now()
    const state = structuredClone(loadState(config, now))
    const ctx = await prepare(cfg, config, state, now)
    const lastMasterAt = ctx.lastMasterAt
    const picked = selectPurpose({
      weigh: ctx.motives.weigh,
      seeds: ctx.seeds,
      goals: ctx.goals,
      pending: state.pending,
      history: state.history,
      config,
      drives: ctx.drives,
      now,
      lastMasterAt,
      emotions: emotionItems(),
    })
    ctx.motives.save()
    const prompt = picked.purpose || ctx.persona?.hasText
      ? promptFor(
          cfg,
          config,
          picked.purpose,
          { ...ctx, candidates: picked.candidates },
          state,
          now,
        )
      : ''
    return {
      stats: ctx.materials.stats,
      materials: ctx.materials.items.map((m) => ({
        kind: m.kind,
        source: m.source,
        who: m.who,
        text: m.text,
        scoredEmotion: m.scoredEmotion || '',
      })),
      drives: ctx.drives,
      goals: ctx.goals.slice(0, 5).map((g) => ({
        owner: g.owner,
        domain: g.domain,
        intent: g.intent,
        confidence: g.confidence,
        risk: g.risk,
        status: g.status,
      })),
      candidates: picked.candidates.map((c) => ({
        owner: c.goalOwner,
        need: c.need,
        action: c.action,
        text: c.text,
        confidence: c.confidence,
        risk: c.risk,
      })),
      selected: picked.purpose && {
        text: picked.purpose.text,
        reason: picked.purpose.evidence,
        need: picked.purpose.need,
        action: pAction(picked.purpose),
        owner: picked.purpose.goalOwner,
        confidence: picked.purpose.confidence,
      },
      prompt,
    }
  }
  const pAction = (p) => p.action || ''

  return { prepare, promptFor, personaOf, preview }
}
