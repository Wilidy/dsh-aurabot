import { targetOfRoom } from '../../../src/core/bot/room.ts'
import { observationScope, observationWindows, ticketEvidence } from './impl/observe/evidence.ts'
import { registerRevisits } from './revisit.ts'
import { careSuggestion } from './impl/plan/upcoming.ts'
import { join } from 'node:path'
import { createObserve, createChatCollector, createEmotionBridge } from './impl/observe/index.ts'
import { resolveTags } from './impl/feedback/tags.ts'
import { createSchedule } from './impl/plan/schedule.ts'
import { check as constraintCheck, rulesText as rulesTextOf } from './impl/exec/constraint.ts'
import { createPrefixCache } from './impl/feedback/prefix.ts'
import { findFlipped, repressTakeover, takeoverView } from './impl/exec/takeover.ts'
import { createJournal } from './impl/observe/reflect.ts'
import { dataDir, writeJson } from '../../../src/core/store/index.ts'
import { ownerRoom, isSandboxBot, isSandboxRoom } from '../../../src/core/config/owners.ts'
import { personaDataDir, personaNow, currentPersonaText } from '../../../src/persona/personas.ts'
import { registerRoutes } from './routes.ts'
import { createPlanningEngine } from './planning-engine.ts'
import { readJsonSafe, createObservationFeedback } from './observation-feedback.ts'
import { registerPlanningTools } from './tools.ts'

export { createAuditor } from './impl/observe/audit.ts'

export const name = '自主计划'
export const usage =
  '聊天时可安排一次延时回看，例如“15 分钟后看看他回来了没”。到点先查看本会话的最新消息，再决定是否接话。每个会话同时只保留一次回看。设置计划检查和安静时段后，可手动运行一次，再查看计划与复盘记录。需要执行 Python 脚本时，请确保本机已安装 Python 3。脚本使用统一的本机命令权限。'

export const version = '0.5.0'

export const platforms = ['*']

export const description =
  '根据近期观察提出计划、筛选行动并复盘。默认开启。每分钟检查排程，到期且有新观察才调用模型；也可以手动运行。'

export const tab = 'autotelic'

export { config } from './config.ts'

export function apply(ctx, config) {
  registerRevisits(ctx)
  ctx.provide('upcoming-care', { suggest: careSuggestion })
  const auditDir = () => ctx.dataDir('audit')
  const audit = () => ctx.get('autotelic-audit')
  const auditWired = () => Boolean(audit())
  const note = (entry) => audit()?.note?.(entry)
  const log = ctx.logger

  const own = (...parts) => {
    const dir = personaDataDir(ctx.root.config, personaNow(ctx.root.config))
    return dir === dataDir() ? ctx.dataDir(...parts) : join(dir, 'autotelic', ...parts)
  }
  const hub = ctx.chat
  const hasBackgroundBot = () =>
    ctx.bots.list().some((bot) => !isSandboxBot(bot)) && !isSandboxRoom(ownerRoom(ctx.root.config))
  const settings = () => ({ ...ctx.config, enabled: true })

  const tagsOf = () => {
    try {
      return resolveTags((...p) => ctx.dataDir(...p))
    } catch {
      return undefined
    }
  }
  const observe = createObserve({
    file: () => own('observations.jsonl'),
    tagsOf,
    hooks: {
      onCorrection: (c) => {
        try {
          ctxOf()?.feedback.ingestCorrection(c.text, { tags: [c.tag] })
        } catch (e) {
          log.debug?.('自驱v5：纠偏入表失败：', e?.message)
        }
      },
    },
  })
  function scopeOf(room: string, row?) {
    const cfg = ctx.root.config
    const target = targetOfRoom(room)
    if (!target || !hub.backgroundScope) return observationScope(cfg, room)
    const scope = hub.backgroundScope(target)
    if (!scope || (row && (row.selfId !== scope.selfId || row.personaId !== scope.persona))) return ''
    return observationScope(cfg, room, scope.identity)
  }
  const chatCollector = createChatCollector({
    hub,
    identity: { owner: () => ctx.chat.owner(), scopeId: scopeOf },
    observe,
  })

  let lastEmoAt = 0
  let lastEmoKey = ''
  const emotionBridge = createEmotionBridge({
    observe,
    fetchEmotions: () => {
      let s: any = null
      try {
        s = ctx.get('mood')?.state?.()
      } catch {
        s = null
      }
      if (!s || !Number(s.emotionsAt) || Number(s.emotionsAt) <= lastEmoAt) return []
      lastEmoAt = Number(s.emotionsAt)
      const top =
        s.emotionTop?.[0]?.key ||
        (s.emotions &&
          Object.entries(s.emotions as Record<string, number>).sort(
            (a, b) => (b[1] || 0) - (a[1] || 0),
          )[0]?.[0]) ||
        ''
      if (!top || top === lastEmoKey) return []
      lastEmoKey = top
      return [
        {
          text: `这阵子心里主要的感觉是「${top}」`,
          tag: '牵挂',
          salience: 0.6,
          ts: Number(s.emotionsAt),
        },
      ]
    },
  })

  const constraintFile = () => own('constraints.txt')
  const prefixCache = createPrefixCache()

  const journal = createJournal(() => own())

  let igniteQueuedAt = 0
  function queueIgnite() {
    igniteQueuedAt = Date.now()
  }

  const { ctxOf, getBook, exec, makeReviewer, syncConstraints, isCurrent } = createPlanningEngine({
    ctx, own, settings, log, constraintFile, note, hub, queueIgnite,
  })
  const { recordParked, scanOwnerReplies, scanParkMentions } = createObservationFeedback({
    own, observe, ctx, hub, scopeOf, ctxOf, note,
  })

  async function runRound(reason, meta: { scheduled?: boolean } = {}) {
    if (!hasBackgroundBot()) return { outcome: 'skipped-no-bot' }
    const c = ctxOf()
    const s = settings()

    await syncConstraints()
    const chg = await c.watcher.detectChange().catch(() => ({ changed: false }))
    if (chg.changed && chg.event) {
      observe.append({
        source: 'note',
        tag: '牵挂',
        text: `主人改了规矩：${(chg.event.added || []).length} 增 ${(chg.event.removed || []).length} 删`,
        salience: 1,
      })
      queueIgnite()
    }
    const rules = (await c.watcher.load()).rules
    const constraintRulesText = rulesTextOf(rules)

    if (c.feedback.isSilent()) return { outcome: 'silent', why: '熔断静默期' }

    const since = Date.now() - 3 * 24 * 3600_000
    const kept = observe
      .list({ since, limit: 100000 })
      .filter((r) => c.feedback.weightOf(r.tag) > 0)
    const windows = observationWindows(kept, scopeOf)
    if (!windows.length) return { outcome: 'skipped-no-observation' }
    const cursor = own('last-planned-observations.json')
    const prior = readJsonSafe(cursor, {})
    const seen = new Set<string>(Array.isArray(prior?.seen) ? prior.seen : [])
    const chosen = windows.find(w => !seen.has(w.signature)) ?? (!meta.scheduled ? windows[0] : null)
    if (!chosen) return { outcome: 'skipped-unchanged' }
    const roomTarget = targetOfRoom(chosen.room) ?? undefined
    const current = () => ctx.scope?.isActive !== false && isCurrent(c) && c.dir === own('') &&
      (!chosen.room || chosen.scopeId === scopeOf(chosen.room))
    const waiting = own('waiting-observations.json')
    const blocked = () => new Set<string>(readJsonSafe(waiting, []))

    let personaSummary = ''
    try {
      if (!roomTarget) personaSummary = String(currentPersonaText(personaNow(ctx.root.config)) || '').slice(0, 1200)
    } catch {
      personaSummary = ''
    }
    const instincts = roomTarget ? [] : c.skillsStore
      .list('instinct')
      .map((d) => ({ id: d.id, title: d.meta.title, content: String(d.body || '').slice(0, 300) }))
    const instinctExtra = instincts.map((d) => `【本能·${d.title}】${d.content}`).join('\n')
    const prefixText = prefixCache.build({
      personaSummary,
      instincts,
      constraints: constraintRulesText,
    })
    const skillIndex = roomTarget ? '' : (c.skillsStore.index().items || [])
      .filter((i) => i.layer === 'skills' || i.layer === 'instinct')
      .map((i) => `${i.id} | ${i.title || ''} | ${(i.tags || []).join('/')}`)
      .join('\n')
    const selfState = roomTarget ? '本会话观察数 ' + chosen.rows.length : `近期行动：${
      getBook()
        .list()
        .slice(-3)
        .map((t) => `${t.title}:${t.status}`)
        .join('；') || '（无）'
    }；观察总量 ${observe.stats().total}`

    const round = Math.floor(Date.now() / 60000)
    const res = await c.planner.decideRound({
      round,
      persona: { summary: personaSummary, instinctExtra },
      constraintRulesText,
      observations: chosen.rows,
      current, roomTarget,
      selfState,
      skillIndex,
      ticketBudget: { maxSteps: 4, timeoutMs: Number(s.scriptTimeoutMs) || 120000 },

      systemPrefix: prefixText,
    })
    if (!current()) return { outcome: 'skipped-stale' }
    seen.add(chosen.signature)
    writeJson(cursor, { seen: windows.map(w => w.signature).filter(key => seen.has(key)) })
    const dead = res.outcome !== 'tickets'
    const breaker = c.feedback.recordRound({ dead })
    if (dead)
      return { outcome: res.outcome, deadReasons: res.deadReasons, dropped: res.dropped, breaker }

    for (const p of res.parked || []) recordParked(p)

    const reviewer = makeReviewer(roomTarget, current)
    const results = []
    for (const tk of res.tickets) {
      const veto = constraintCheck(rules, tk)
      if (veto.vetoed) {
        note({
          kind: 'autotelic/constraint-veto',
          args: { ticket: tk.id, tag: tk.tag, rules: veto.hits.map((h) => h.index) },
          outcome: 'constraintRules 前置否决：在念头阶段就停下',
        })
        c.feedback.recordStop()
        results.push({ ticket: tk.id, status: 'rejected', why: '触犯强制约束规则' })
        continue
      }
      if (c.feedback.weightOf(tk.tag) <= 0) {
        results.push({ ticket: tk.id, status: 'skipped', why: '该方向被抑制/park 中' })
        continue
      }

      tk.constraintRulesText = constraintRulesText

      const method = !roomTarget && c.skillsStore.resolveMethod(tk.tag, {
        kind: tk.tag,
        text: `${tk.intent} ${tk.reason}`,
      })
      if (method?.doc?.meta?.id) tk.skillId = method.doc.meta.id

      const snapshot = ticketEvidence(chosen, tk.evidence)
      if (!current() || !snapshot || blocked().has(snapshot.signature)) {
        results.push({ ticket: tk.id, status: 'blocked', why: '等待新的同会话观察' })
        continue
      }
      const outcome = await exec.run(tk, { plan: {
        reviewRound: reviewer,
        resolveEvidence: () => current() ? snapshot : undefined,
        onBlocked() {
          const keys = blocked()
          keys.add(snapshot.signature)
          writeJson(waiting, [...keys].slice(-256))
        },
      } })

      if (!tk.skillId && (outcome.status === 'done' || outcome.status === 'failed')) {
        try {
          const rec = await c.skillsStore.recordOutcome({
            tag: tk.tag,
            status: outcome.status,
            ownerResponse: outcome.ownerResponse || '',
          })
          if (!rec.ok && String(rec.why || '').includes('落不到任何条目')) {
            await c.skillsStore.ingestReflection({
              topic: tk.tag,
              text: `行动「${tk.intent}」真实复用终态 ${outcome.status}（立为候选经验）`,
              finalStatus: outcome.status,
            })
          }
        } catch (e) {
          log.debug?.('自驱v5：终态记账失败：', e?.message)
        }
      }
      results.push({ ticket: tk.id, status: outcome.status, why: outcome.why || '' })
      if (outcome.status === 'aborted' || outcome.status === 'rejected') c.feedback.recordStop()
    }
    return {
      outcome: 'tickets',
      tickets: res.tickets.map((t) => ({ id: t.id, intent: t.intent, tag: t.tag })),
      results,
      breaker,
    }
  }

  const schedule = createSchedule({
    settings,
    file: () => own('schedule.json'),
    run: runRound,
    hooks: { onError: (e) => log.debug?.('自驱v5：回味出错：', e?.message) },
  })

  ctx.setInterval(
    async () => {
      const s = settings()
      if (!s.enabled || !hasBackgroundBot()) return

      try {
        const flipped = findFlipped({ getConfig: () => ctx.root.config, backup: takeoverBackup() })
        if (flipped.length) {
          repressTakeover({
            getConfig: () => ctx.root.config,
            setConfig: ctx.root.update,
            backup: takeoverBackup(),
          })
          note({
            kind: 'autotelic/takeover',
            args: { action: 'resuppress', targets: flipped.map((f) => f.id) },
            outcome: '主人手动改回，接管期间被压回',
          })
          log.info?.(`自驱：接管兜底，压回 ${flipped.map((f) => f.id).join('、')}`)
        }
      } catch (error) {
        log.debug?.('自驱：接管兜底出错：', error?.message)
      }

      try {
        const c = ctxOf()
        c.feedback.tick()
        scanOwnerReplies()
        scanParkMentions()
        chatCollector.collect()
        emotionBridge.collect()
        getBook().heartbeat('等待下一拍')
        if (igniteQueuedAt && Date.now() - igniteQueuedAt > 1000) {
          igniteQueuedAt = 0
          await schedule.ignite('沉淀完成').catch(() => {})
        }
        await schedule.tick()
      } catch (error) {
        log.debug?.('自驱：心跳出错：', error?.message)
      }
    },
    60_000,
    '自主计划心跳',
  )

  const {
    oldSkills, quietNow, liveModuleIds, takeoverProbe, takeoverBackup, repressIfNeeded,
  } = registerPlanningTools({ ctx, getBook, settings, note, log, hasBackgroundBot, own, observe })

  const { run, skills } = registerRoutes({
    auditDir,
    audit,
    auditWired,
    note,
    log,
    own,
    settings,
    observe,
    constraintFile,
    ctxOf,
    getBook,
    journal,
    exec,
    schedule,
    oldSkills,
    quietNow,
    liveModuleIds,
    takeoverProbe,
    takeoverBackup,
    ctx,
  })

  return {
    auditDir,
    schedule,
    observe,

    get planner() {
      return ctxOf().planner
    },
    exec,
    runRound,
    ctxOf,
    getBook,
    takeover: {
      probe: takeoverProbe,
      status: () => ({ on: Boolean(settings().takeover), ...takeoverView(takeoverBackup()) }),
      repress: repressIfNeeded,
    },
  }
}
