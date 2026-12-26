import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { cronNext } from '../../../../src/core/module/kernel/scheduler.ts'
import { permits } from '../../../../src/core/config/permissions.ts'
import { writeJson } from '../../../../src/core/store/index.ts'
import { access } from './policy.ts'
import type { Task } from './tasks.ts'

type Plan = Pick<Task, 'id' | 'sid' | 'room' | 'login' | 'rank' | 'scope' | 'user' | 'instruction' | 'route'> & {
  next: number
  cron?: string
  zone?: string
}

export function createTaskSchedules({ file, botOf, getConfig, eligible, wake, log, running }) {
  const plans = new Map<string, Plan>()
  const pending = new Map<string, Plan>()
  const launched = new Set<string>()
  let timer: NodeJS.Timeout
  let stopped = false
  let damaged = false

  const authorized = (p: Plan) => !stopped && !damaged && eligible(p) && permits(getConfig(), p.rank, 'planning')
  const zone = () => process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone
  function save() {
    if (damaged) throw Error('定时任务记录不可用')
    try {
      writeJson(file, [...plans.values()])
    } catch (error) {
      damaged = true
      log.warn('定时任务保存失败，暂停调度', error.message)
      throw Error('定时任务记录未保存')
    }
  }

  function arm() {
    clearTimeout(timer)
    if (!plans.size || stopped || damaged) return
    const now = Date.now()
    let next = now + 60000
    for (const p of plans.values()) next = Math.min(next, p.next > now ? p.next : now + 1500)
    timer = setTimeout(tick, Math.max(1, next - now))
    timer.unref?.()
  }

  async function trigger(p: Plan) {
    if (pending.has(p.id)) return
    const now = Date.now()
    if (p.cron && p.zone !== zone()) {
      p.zone = zone()
      p.next = cronNext(p.cron)(now)
      save()
      return
    }
    if (p.next > now) return
    const advance = () => {
      if (stopped || damaged || plans.get(p.id) !== p) return
      if (p.cron) p.next = cronNext(p.cron)(Date.now())
      else plans.delete(p.id)
      save()
    }
    if (now - p.next >= 60000 || running(p.id)) return advance()
    if (botOf()?.status !== 'online') return
    if (!authorized(p)) {
      log.warn('定时任务的会话或授权已变化，跳过本次执行', p.id)
      return advance()
    }
    pending.set(p.id, p)
    try {
      const result = await wake(p.room, [
        '【定时操作到期】先核对约定。适合独立执行时调用 aura-tool-task 的 start，只传本次 id，框架会使用原始任务。若条件不足，说明原因。不要重复创建计划。',
        JSON.stringify({ id: p.id, goal: p.instruction, due: new Date(p.next).toISOString() }),
      ].join('\n'), {
        id: p.id,
        current: () => pending.get(p.id) === p && authorized(p),
        claim: () => {
          if (pending.get(p.id) !== p || !authorized(p)) throw Error('原计划已失效')
          advance()
        },
      })
      if (stopped || pending.get(p.id) !== p) return
      if (!result?.ok && result?.reason !== 'busy') {
        log.warn('定时任务未能进入主会话', p.id, result?.reason)
        if (p.next <= now) advance()
      }
    } finally {
      launched.delete(p.id)
      pending.delete(p.id)
    }
  }

  function tick() {
    if (stopped || damaged) return
    for (const p of plans.values()) {
      void trigger(p).catch(error => log.warn('定时操作触发失败', p.id, error.message))
    }
    arm()
  }

  if (existsSync(file)) {
    try {
      for (const p of JSON.parse(readFileSync(file, 'utf8'))) {
        if (!Number.isFinite(p.next) || !p.id || !p.instruction) throw Error('计划记录无效')
        if (p.cron) cronNext(p.cron)
        plans.set(p.id, p)
      }
      arm()
    } catch (error) {
      damaged = true
      log.warn('无法读取定时任务，保留原文件', error.message)
    }
  }

  return {
    get: (id: string) => pending.get(id),
    take(id: string) {
      const p = pending.get(id)
      if (!p || !authorized(p) || launched.has(id)) throw Error('计划已失效或本次已执行')
      launched.add(id)
      return p
    },
    manage({ room, user, sid, rank, route }, { action, id, goal, cron, at }) {
      const cfg = getConfig()
      const scope = access(cfg, room, user, rank)
      if (!scope || damaged || stopped || botOf()?.status !== 'online') throw Error('没有可用的定时任务权限')
      const own = [...plans.values()].filter(p => p.room === room && p.user === user && p.sid === sid && p.route === route && p.login === botOf().selfId)
      if (action === 'schedules') return { ok: true, message: own.map(p =>
        [p.id, p.cron, new Date(p.next).toISOString(), p.instruction.slice(0, 100)].filter(Boolean).join(' · ')).join('\n') || '没有定时操作' }
      if (action === 'unschedule') {
        if (!own.some(p => p.id === id)) throw Error('找不到对应计划')
        plans.delete(id)
        pending.delete(id)
        save()
        arm()
        return { ok: true, message: '已取消后续计划，运行中的任务可用 cancel 停止' }
      }
      if (typeof goal !== 'string' || !goal.trim() || goal.length > 6000 || !!at === !!cron)
        throw Error('请提供任务、验收标准和一种执行时间')
      const now = Date.now()
      if (cron && (typeof cron !== 'string' || cron.length > 120)) throw Error('无效 cron')
      const next = cron ? cronNext(cron)(now) : Date.parse(at)
      if (!Number.isFinite(next) || next <= now || (!cron && !/(?:Z|[+-]\d\d:\d\d)$/i.test(at)))
        throw Error('请提供含时区的未来时间')
      const p: Plan = { room, user, sid, rank, route, scope, id: 'plan-' + randomUUID().slice(0, 12),
        login: botOf().selfId, instruction: goal, next, cron, zone: zone() }
      if (!authorized(p)) throw Error('当前没有定时操作权限')
      if (own.some(row => row.instruction === goal && (cron ? row.cron === cron : row.next === next)))
        throw Error('已有相同计划，请用 schedules 查询')
      plans.set(p.id, p)
      save()
      arm()
      return { ok: true, id: p.id, message: p.id + ' 下次执行 ' + new Date(next).toISOString() }
    },
    forget(sid: string) {
      for (const p of pending.values()) if (p.sid === sid) pending.delete(p.id)
      let changed = false
      for (const p of plans.values()) if (p.sid === sid) {
        plans.delete(p.id)
        changed = true
      }
      if (changed && !damaged) save()
      arm()
    },
    dispose() {
      stopped = true
      clearTimeout(timer)
      pending.clear()
      launched.clear()
    },
  }
}
