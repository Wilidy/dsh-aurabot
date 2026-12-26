import { stripAuraToolPrefix } from '../../../src/tools/index.ts'
import { createPythonRuntime } from '../../../src/core/runtime/python/index.ts'
import { fullHost } from '../../../src/core/config/permissions.ts'
import { targetOfRoom } from '../../../src/core/bot/room.ts'
import { observationScope, observationWindows, ticketEvidence } from './impl/observe/evidence.ts'
import { createHash } from 'node:crypto'
import { registerRevisits } from './revisit.ts'
import { careSuggestion } from './impl/plan/upcoming.ts'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile as readFileP, writeFile as writeFileP } from 'node:fs/promises'
import { join } from 'node:path'
export { createAuditor } from './impl/observe/audit.ts'
import { createObserve, createChatCollector, createEmotionBridge } from './impl/observe/index.ts'
import { resolveTags } from './impl/feedback/tags.ts'
import { createSchedule, scheduleConfig, quietOf } from './impl/plan/schedule.ts'
import { createPlanner, reviewRound, verifyDecisionLog } from './impl/plan/index.ts'
import {
  createConstraintWatcher,
  check as constraintCheck,
  rulesText as rulesTextOf,
} from './impl/exec/constraint.ts'
import { createExecV5 } from './impl/exec/index.ts'
import { createFeedback } from './impl/feedback/index.ts'
import { createSkillStore, createSkills, writeUserModule } from './impl/feedback/skills.ts'
import { createPrefixCache } from './impl/feedback/prefix.ts'
import { createBook } from './impl/plan/book.ts'
import { runPython } from './impl/exec/python.ts'
import { probeTakeovers, findFlipped, repressTakeover, takeoverView } from './impl/exec/takeover.ts'
import { createJournal } from './impl/observe/reflect.ts'
import { inQuietHours } from '../../../src/core/support/time/clock.ts'
import { dataDir, writeJson } from '../../../src/core/store/index.ts'
import { isOwnerRoom, ownerRoom, isSandboxBot, isSandboxRoom } from '../../../src/core/config/owners.ts'
import { personaDataDir, personaNow, currentPersonaText } from '../../../src/persona/personas.ts'

export const name = '自主计划'
export const usage =
  '聊天时可安排一次延时回看，例如“15 分钟后看看他回来了没”。到点先查看本会话的最新消息，再决定是否接话。每个会话同时只保留一次回看。设置计划检查和安静时段后，可手动运行一次，再查看计划与复盘记录。需要执行 Python 脚本时，请确保本机已安装 Python 3。脚本使用统一的本机命令权限。'

export const version = '0.5.0'

export const platforms = ['*']

export const description =
  '根据近期观察提出计划、筛选行动并复盘。默认开启。每分钟检查排程，到期且有新观察才调用模型；也可以手动运行。'

export const tab = 'autotelic'

export { config } from './config.ts'

import { registerRoutes } from './routes.ts'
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

  let engine = null
  function ctxOf() {
    const dir = own('')
    if (engine?.dir === dir) return engine
    const originalOwner = ownerRoom(ctx.root.config)
    const active = () => ctx.scope.isActive && dir === own('')
    const feedback = createFeedback({
      file: own('feedback.json'),

      decisionsFile: own('feedback-events.jsonl'),
      settings,
      log,
    })
    const watcher = createConstraintWatcher({ file: constraintFile(), onAudit: note })
    const skillsStore = createSkillStore(ctx.dataDir('skills'), {
      distill: (entries) => distillViaLlm(entries),
      personaFile: personaCardPath(),
      log: (...v) => log.warn?.(...v),
    })

    const planner = createPlanner({ decisionFile: own('decisions.jsonl'), hub, settings, log })

    const exec = createExecV5({
      settings,
      hub,
      book: getBook(),
      skills: skillsStore,
      feedback,
      auditNote: note,
      dataDir: own(''),
      hooks: {
        selfCheck: selfCheckOwner,
        saveNote({ ticket, index }, text) {
          if (!active()) return false
          const id = createHash('sha256').update(String(ticket.id)).digest('hex')
          const file = own('notes', id + '-' + index + '.json')
          writeJson(file, { ticket: ticket.id, title: ticket.intent, text, at: Date.now() })
          return true
        },
        async sendOwner(text) {
          const cfg = ctx.root.config
          const room = ownerRoom(cfg)
          if (
            !room || isSandboxRoom(room) ||
            room !== originalOwner ||
            !active() ||
            !cfg.enabled ||
            !isOwnerRoom(cfg, room)
          )
            return null
          return hub.deliver(room, '<message>' + text + '</message>', {
            modelReply: true,
            userText: '自主计划',
          })
        },
      },
      log,
    })
    engine = { dir, feedback, watcher, skillsStore, planner, exec }
    return engine
  }
  function personaCardPath() {
    try {
      const id = personaNow(ctx.root.config)
      return personaDataDir(ctx.root.config, id, `${id}.md`)
    } catch {
      return ''
    }
  }

  async function distillViaLlm(entries) {
    if (!hub?.runSystemTurn) return null
    const raw = await hub.runSystemTurn(
      'autotelic-distill',
      '自驱 · 技能提炼',
      [
        '把下面这几条同主题的经历片段，提炼成一条她自己的做事方法论。',
        '只输出 JSON 数组：[{"title":"方法名（≤20字）","content":"分步怎么做（≤300字）"}]',
        JSON.stringify(entries),
      ].join('\n'),
      { timeoutMs: 60000, noTools: true, key: 'distill' },
    )
    const m = String(raw ?? '').match(/\[[\s\S]*\]/)
    return m ? JSON.parse(m[0]) : null
  }

  async function selfCheckOwner({ ticket, step, text, roomTarget }) {
    if (!hub?.runSystemTurn) return { pass: false, loss: '' }
    const raw = await hub.runSystemTurn(
      'autotelic-selfcheck',
      '自驱 · 发言自查',
      [
        '你想对主人说下面这句话。回答一个问题：删掉这条消息，主人会损失什么？',
        '答不出具体损失就输出 {"loss":""}（那就不该发）；答得出输出 {"loss":"一句话"}。只输出 JSON。',
        `场景：${ticket?.intent || ''}；内容：${String(text || '').slice(0, 400)}`,
      ].join('\n'),
      { timeoutMs: 60000, noTools: true, key: 'selfcheck', roomTarget },
    )
    const m = String(raw ?? '').match(/\{[\s\S]*\}/)
    const loss = m ? String(JSON.parse(m[0]).loss || '') : ''
    return { pass: loss.length > 0, loss }
  }

  let bookInst = null
  let bookKey = ''
  function getBook() {
    const dir = own('')
    if (!bookInst || bookKey !== dir) {
      bookInst = createBook({
        file: join(dir, 'ledger.json'),
        maxActive: Number(settings().maxTasksActive) || 8,
        maxSteps: Number(settings().maxSteps) || 8,
        actionsPerHour: Number(settings().budgetActionsPerHour) || 12,
        log,
      })
      bookKey = dir
    }
    return bookInst
  }

  const journal = createJournal(() => own())

  let igniteQueuedAt = 0
  function queueIgnite() {
    igniteQueuedAt = Date.now()
  }

  function makeReviewer(roomTarget, current: () => boolean) {
    const c = ctxOf()
    return async (review) => {
      if (!current()) return
      const artifact = await reviewRound(review, {
        roomTarget,
        decisionFile: own('decisions.jsonl'),
        hub,
        settings,
        log,
      })
      if (!current()) return
      const ing = await c.skillsStore.ingestReflection(artifact)
      if (ing.ok) {
        note({
          kind: 'autotelic/reflect',
          args: { ticket: review.ticketId, next: artifact.suggestions?.next },
          outcome: `沉淀：${ing.id}`,
        })
        if ((ing.promoted || []).length) queueIgnite()
      }
      return artifact
    }
  }

  const exec = {
    run: (ticket, opts) => ctxOf().exec.run(ticket, opts),
    confirm: (id) => ctxOf().exec.confirm(id),
    cancel: (id) => ctxOf().exec.cancel(id),
    pendingList: () => (engine ? engine.exec.pendingList() : []),
  }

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
    const current = () => ctx.scope?.isActive !== false && c === engine && c.dir === own('') &&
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

  function recordParked(p) {
    const file = own('parked.json')
    const list = readJsonSafe(file, [])
    const at = Date.now()
    const entry = {
      title: String(p.title || '').slice(0, 120),
      tag: String(p.tag || ''),
      evidence: Array.isArray(p.evidence) ? p.evidence : [],
      gateWhy: String(p.gateWhy || '').slice(0, 160),
      parkedAt: at,
    }

    const revive = []
    const keep = []
    for (const e of [...list, entry]) {
      if (at - (e.parkedAt || 0) >= 90 * 24 * 3600_000) revive.push(e)
      else keep.push(e)
    }
    writeJsonSafe(file, keep.slice(-50))
    const tagOf = (t) => (isValidParkTag(t) ? t : '未完成')
    for (const e of revive) {
      observe.append({
        source: 'note',
        tag: tagOf(e.tag),
        text: `这个念头挂了 90 天，重新想想：${e.title}`,
        salience: 0.9,
      })
    }
    observe.append({
      source: 'note',
      tag: tagOf(entry.tag),
      text: `有个念头被自己挂起了（等换个时机或主人松口）：${entry.title}`,
      salience: 0.8,
    })
  }
  function isValidParkTag(tag) {
    try {
      return resolveTags((...p) => ctx.dataDir(...p)).includes(tag)
    } catch {
      return false
    }
  }

  async function syncConstraints() {
    const text = String(settings().constraintRules ?? '')
    try {
      const cur = await readFileP(constraintFile(), 'utf8').catch(() => null)
      if (cur !== text) {
        await writeFileP(constraintFile(), text, 'utf8')
        note({
          kind: 'autotelic/constraint-sync',
          args: { chars: text.length },
          outcome: '面板约束已同步落盘',
        })
      }
    } catch (e) {
      log.debug?.('自驱v5：约束同步失败：', e?.message)
    }
  }

  const schedule = createSchedule({
    settings,
    file: () => own('schedule.json'),
    run: runRound,
    hooks: { onError: (e) => log.debug?.('自驱v5：回味出错：', e?.message) },
  })

  const keywordsOf = (text) =>
    String(text || '')
      .split(/[，。！？、；：,.!?;:\s（）()"「」''—…]+/)
      .map((s) => s.trim())
      .filter((s) => [...s].length >= 2)
  function ownerMessages() {
    if (!ctx.chat.owner()) return []
    const allowed = new Map<string, boolean>()
    try {
      return hub.chatLogDays().slice(-2).flatMap(day => hub.chatLogOf(day)).filter(row => {
        if (!row?.chatId || row.forgottenAt || row.who === 'bot' || isSandboxRoom(row.chatId)) return false
        const key = JSON.stringify([row.chatId, row.selfId, row.personaId])
        if (!allowed.has(key)) allowed.set(key, isOwnerRoom(ctx.root.config, row.chatId) && !!scopeOf(row.chatId, row))
        return allowed.get(key)
      })
    } catch {
      return []
    }
  }
  function scanOwnerReplies() {
    const c = ctxOf()
    const windows = c.feedback.snapshot().windows
    if (!windows.length) return
    const entries = ownerMessages()
    for (const w of windows) {
      const replies = entries.filter(e => (Number(e.t) || 0) >= w.at)
      if (!replies.length) continue

      const kws = keywordsOf(w.text || '')
      const related = replies.filter((e) => {
        const t = String(e.text || '')
        return kws.some((k) => t.includes(k))
      })
      if (!related.length) continue
      const last = related[related.length - 1]
      const text = String(last.text || '').trim()
      const perfunctory =
        text.length < 6 || /^(嗯+|哦+|好+|行+|噢+|哈+|6+|666+)[。！~\s]*$/i.test(text)
      c.feedback.recordResponse(w.id, perfunctory ? 'perfunctory' : 'replied')
    }
  }

  function scanParkMentions() {
    const c = ctxOf()
    const park = c.feedback.snapshot().park || {}
    const tags = Object.keys(park)
    if (!tags.length) return
    const ownerMsgs = ownerMessages()
    for (const tag of tags) {
      const sinceAt = park[tag]?.at || 0
      const hit = ownerMsgs.find(
        (e) => (Number(e.t) || 0) >= sinceAt && String(e.text || '').includes(tag),
      )
      if (hit) {
        c.feedback.resume(tag, 'mention')
        note({
          kind: 'autotelic/resume-mention',
          args: { tag },
          outcome: `主人主动提及相关话题，${tag} 解封`,
        })
      }
    }
  }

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

  const oldSkills = createSkills(ctx.dataDir())
  const userModulesDir = () => {
    try {
      return ctx.chat.modules.dir()
    } catch {
      return ''
    }
  }
  const python = createPythonRuntime(ctx)
  const spend = (what) => {
    const bk = getBook()
    if (bk.actionsInLastHour() >= settings().budgetActionsPerHour)
      return {
        ok: false,
        message: `动作预算到顶（${settings().budgetActionsPerHour}/小时），这小时不再动手`,
      }
    bk.recordAction()
    note({ kind: 'autotelic/tool', tool: what, outcome: '动作预算内' })
    return { ok: true }
  }
  const isHer = (where) => String(where?.chat?.chatId || '').startsWith('system:autotelic')
  const clip = (s, n) => {
    const t = String(s || '')
    return t.length > n ? t.slice(0, n) + '…' : t
  }

  const quietNow = () => {
    const cfg = scheduleConfig(settings())
    const q = quietOf(cfg)
    return inQuietHours(Date.now(), { quietStart: q.quietStart, quietEnd: q.quietEnd })
  }

  const liveModuleIds = () => {
    try {
      const list = ctx.chat.modules.status()
      return list
        .filter((m) => m && m.running !== false)
        .map((m) => m.id)
        .filter(Boolean)
    } catch {
      return []
    }
  }
  const takeoverProbe = () =>
    probeTakeovers({
      getConfig: () => ctx.root.config,
      liveIds: liveModuleIds(),
      extra: settings().takeoverExtra || [],
    })
  const takeoverBackup = () => {
    const current = settings()
    return current.takeover ? current.takenOver : {}
  }
  function repressIfNeeded() {
    const backup = takeoverBackup()
    if (!Object.keys(backup).length) return []
    const done = repressTakeover({
      getConfig: () => ctx.root.config,
      setConfig: ctx.root.update,
      backup,
    })
    if (done.length) {
      log.info?.(`自驱：恢复接管，重压 ${done.map((d) => d.id).join('、')}`)
      note({
        kind: 'autotelic/takeover',
        args: { action: 'repress', targets: done },
        outcome: '重启后恢复接管（幂等重压）',
      })
    }
    return done
  }
  if (hasBackgroundBot()) repressIfNeeded()

  ctx.tool(
    (where) => {
      if (!settings().enabled) return []
      const autonomous = isHer(where)
      const canExecute = () => fullHost(ctx.root.config, where.session?.authority ?? 0)
      if (!autonomous && !canExecute()) return []
      return [
        ctx.defineTool({
          name: 'autotelic_note',
          description:
            '写一篇笔记到你自己的目录（notes/ 年月日-标题.md）。用于记录你查到的东西、想留给以后的想法。',
          properties: {
            title: { type: 'string', description: '标题（做文件名用）' },
            text: { type: 'string', description: '正文' },
          },
          required: ['title', 'text'],
          execute: async ({ title, text }) => {
            const spendR = spend('autotelic_note')
            if (!spendR.ok) return spendR
            try {
              const day = new Date()
              const p2 = (n) => String(n).padStart(2, '0')
              const safe =
                String(title || '无题')
                  .replace(/[\\/:*?"<>|\s]+/g, '-')
                  .slice(0, 40) || '无题'
              mkdirSync(own('notes'), { recursive: true })
              const file = own(
                'notes',
                `${day.getFullYear()}-${p2(day.getMonth() + 1)}-${p2(day.getDate())}-${safe}.md`,
              )
              const { writeFileSync } = await import('node:fs')
              writeFileSync(file, `# ${title}\n\n${text}\n`, 'utf8')
              return { ok: true, message: `写好了：${file}` }
            } catch (error) {
              return { ok: false, message: `写不了：${error.message}` }
            }
          },
        }),
        ctx.defineTool({
          name: 'autotelic_run_python',
          description:
            '跑一段 Python 脚本（子进程，超时会杀，不继承主程序的任何密钥环境变量）。stdout 会回给你；要留产物就写到你目录的 out/ 附近。',
          properties: {
            code: { type: 'string', description: 'Python 3 源码' },
            saveAs: {
              type: 'string',
              description:
                '可选：保存为技能（id，小写字母/数字/-）。跑成功会累计，连续 2 次成功就学会',
            },
          },
          required: ['code'],
          execute: async ({ code, saveAs }) => {
            const s = settings()
            if (!canExecute()) return { ok: false, message: '当前会话没有本机命令权限' }
            const env = python.detect()
            if (!env) return { ok: false, message: '未找到 Python 3，请确认已安装且可从命令行运行' }
            const spendR = spend('autotelic_run_python')
            if (!spendR.ok) return spendR
            const r: any = await runPython({
              dir: ctx.dataDir(),
              pythonBin: env.path,
              code,
              timeoutMs: Number(s.scriptTimeoutMs) || 120000,
            })
            note({
              kind: 'autotelic/python',
              tool: 'run_python',
              args: { bytes: String(code || '').length, saveAs: saveAs || '' },
              outcome: r.ok ? 'ok' : r.error || 'failed',
            })
            let skillMsg = ''
            if (saveAs && String(saveAs).trim()) {
              const saved: any = oldSkills.save({ id: saveAs, script: code })
              skillMsg = saved.ok
                ? `；技能「${saveAs}」${oldSkills.recordRun(saveAs, r.ok).status}`
                : `；技能没存上：${saved.why}`
            } else {
              const m = (oldSkills.list() || []).find((x) => {
                const g = oldSkills.get(x.id)
                return g && g.script === code && g.status !== 'learned'
              })
              if (m) skillMsg = `；技能「${m.id}」${oldSkills.recordRun(m.id, r.ok).status}`
            }
            return {
              ok: r.ok,
              message: `${r.ok ? '跑完了' : '没跑成'}（${r.ms}ms）${r.error ? '：' + r.error : ''}${r.stdout ? '\n输出：' + clip(r.stdout, 3000) : ''}${skillMsg}`,
            }
          },
        }),
        ctx.defineTool({
          name: 'autotelic_write_module',
          description:
            '给自己写一个单文件 JS 脚本插件（落盘为 data/modules/<id>.js，无需 package.json）。只允许写单文件 ESM JS，可使用 aurabot（Schema、h）与具名导出 name/description/usage/config/apply(ctx, config)；框架代码永远写不到。',
          properties: {
            id: {
              type: 'string',
              description:
                '脚本 id（小写字母开头，小写字母/数字/-，2~40 字），写入 data/modules/<id>.js',
            },
            code: {
              type: 'string',
              description:
                '单文件 ESM JS 完整代码：可 import { Schema, h } from "aurabot"，必须具名导出 apply(ctx, config)（推荐同时导出 name、description、usage、config）',
            },
          },
          required: ['id', 'code'],
          execute: async ({ id, code }) => {
            if (!settings().allowUserModules)
              return { ok: false, message: '「允许写用户模块」没开（主人关的）' }
            const dir = userModulesDir()
            if (!dir) return { ok: false, message: '拿不到用户模块目录（模块系统不可用）' }
            const spendR = spend('autotelic_write_module')
            if (!spendR.ok) return spendR
            const r = writeUserModule({ dir, id, code })
            note({
              kind: 'autotelic/module',
              tool: 'write_module',
              args: { id },
              outcome: r.ok ? 'ok' : r.why,
            })
            return { ok: r.ok, message: r.ok ? `写好了 ${r.file}。${r.note}` : r.why }
          },
        }),
        ctx.defineTool({
          name: 'autotelic_propose_say',
          description:
            '你想对主人说一句话。不直接发：交给出站治理统筹排程；安静时段只记录想提这件事的缘由，留给以后的规划参考。说不说、怎么说由治理和你判断，但「想过要说」会留痕。',
          properties: {
            text: { type: 'string', description: '想说的话' },
            reason: { type: 'string', description: '为什么现在想说' },
          },
          required: ['text'],
          execute: async ({ text, reason }) => {
            const body = clip(text, 2000)
            if (quietNow()) {
              const added = observe.append({
                source: 'note',
                tag: '牵挂',
                text: '曾考虑联系主人：' + clip(reason || body, 200),
              })
              if (!added.ok) return { ok: false, message: '未记录这条观察' }
              mkdirSync(own(), { recursive: true })
              observe.flush()
              return {
                ok: true,
                message: '已记为观察。安静结束后会结合新近聊天重新判断是否值得联系。',
              }
            }
            const r = await ctx.proactive.submit({
              text: body,
              itemId: `say-${Date.now()}`,
              cause: { kind: 'background' },
            })
            note({
              kind: 'autotelic/say',
              tool: 'propose_say',
              args: { reason: clip(reason, 120) },
              outcome: r?.state || 'unknown',
            })
            if (!r || r.state === 'unsupported')
              return {
                ok: false,
                message:
                  '出站治理没开成 broker 档，这句话送不出去（要主人把 outboundPolicy.tier 设为 broker）',
              }
            if (r.state === 'dropped')
              return {
                ok: false,
                message: `治理没放行：${r.reason || 'denied'}（可以攒着以后再说）`,
              }
            return { ok: true, message: `交给出站治理了（${r.state}）` }
          },
        }),
        ctx.defineTool({
          name: 'autotelic_propose',
          description:
            '给主人写提案（proposals/）：想要新能力、想改框架、想加工具，都写在这里。你永远改不到框架代码（src/）。',
          properties: { title: { type: 'string' }, body: { type: 'string' } },
          required: ['title', 'body'],
          execute: async ({ title, body }) => {
            const safe =
              String(title || '无题')
                .replace(/[\\/:*?"<>|\s]+/g, '-')
                .slice(0, 40) || '无题'
            try {
              mkdirSync(own('proposals'), { recursive: true })
              const file = own('proposals', `${Date.now()}-${safe}.md`)
              const { writeFileSync } = await import('node:fs')
              writeFileSync(file, `# 提案：${title}\n\n${body}\n`, 'utf8')
              note({ kind: 'autotelic/proposal', args: { title: clip(title, 60) }, outcome: 'ok' })
              return { ok: true, message: `提案写好了：${file}` }
            } catch (error) {
              return { ok: false, message: `写不了：${error.message}` }
            }
          },
        }),
        ctx.defineTool({
          name: 'autotelic_modules',
          description:
            '看看现在有哪些模块装着、开着。你只能看到清单——每个模块的具体能力要等主人逐个接给你。',
          properties: {},
          execute: async () => {
            const list = (ctx.services.get('modules') as { list(): any[] } | null)?.list() ?? []
            const rows = list
              .filter((m) => m.kind !== 'adapter' && m.id !== 'autotelic')
              .map(
                (m) =>
                  `${m.running ? '✓' : '✗'} ${m.id}${m.name && m.name !== m.id ? `「${m.name}」` : ''}${m.running ? '（开着，能力待接入）' : '（没开）'}`,
              )
            return { ok: true, message: rows.join('\n') || '一个模块都没装' }
          },
        }),
      ].filter(tool => stripAuraToolPrefix(tool.name) === 'autotelic_run_python' ? canExecute() : autonomous)
    },
    [
      'autotelic_note',
      'autotelic_run_python',
      'autotelic_write_module',
      'autotelic_propose_say',
      'autotelic_propose',
      'autotelic_modules',
    ],
  )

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

function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}
function writeJsonSafe(file, value) {
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify(value), 'utf8')
  } catch {}
}
