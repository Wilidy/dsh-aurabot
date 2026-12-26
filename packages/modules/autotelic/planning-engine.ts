import { createHash } from 'node:crypto'
import { readFile as readFileP, writeFile as writeFileP } from 'node:fs/promises'
import { join } from 'node:path'
import { createPlanner, reviewRound } from './impl/plan/index.ts'
import { createConstraintWatcher } from './impl/exec/constraint.ts'
import { createExecV5 } from './impl/exec/index.ts'
import { createFeedback } from './impl/feedback/index.ts'
import { createSkillStore } from './impl/feedback/skills.ts'
import { createBook } from './impl/plan/book.ts'
import { writeJson } from '../../../src/core/store/index.ts'
import { isOwnerRoom, ownerRoom, isSandboxRoom } from '../../../src/core/config/owners.ts'
import { personaDataDir, personaNow } from '../../../src/persona/personas.ts'

export function createPlanningEngine({
  ctx, own, settings, log, constraintFile, note, hub, queueIgnite,
}) {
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

  const isCurrent = (candidate) => candidate === engine
  return { ctxOf, getBook, exec, makeReviewer, syncConstraints, isCurrent }
}
