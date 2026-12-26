import { stripAuraToolPrefix } from '../../../src/tools/index.ts'
import { createPythonRuntime } from '../../../src/core/runtime/python/index.ts'
import { fullHost } from '../../../src/core/config/permissions.ts'
import { mkdirSync } from 'node:fs'
import { scheduleConfig, quietOf } from './impl/plan/schedule.ts'
import { createSkills, writeUserModule } from './impl/feedback/skills.ts'
import { runPython } from './impl/exec/python.ts'
import { probeTakeovers, repressTakeover } from './impl/exec/takeover.ts'
import { inQuietHours } from '../../../src/core/support/time/clock.ts'

export function registerPlanningTools({
  ctx, getBook, settings, note, log, hasBackgroundBot, own, observe,
}) {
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

  return { oldSkills, quietNow, liveModuleIds, takeoverProbe, takeoverBackup, repressIfNeeded }
}
