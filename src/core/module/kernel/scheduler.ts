import timers from 'node:timers'
import type {
  Scheduler,
  ScheduledWork,
  ScheduleOptions,
} from '../../../../packages/sdk/types/context.js'

export const standaloneTimers = {
  setInterval(fn: () => unknown, ms: number, label = '定时任务') {
    return createScheduler().bind('standalone', off => off, async work => work()).every(label, ms, fn)
  },
}

const MAX_DELAY = 2147483647
export function intervalMs(input: number | string) {
  if (typeof input === 'number' && Number.isSafeInteger(input) && input > 0) return input
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(String(input))
  const value =
    match && Number(match[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }[match[2]]
  if (!value || !Number.isSafeInteger(value))
    throw Error('任务间隔必须为正毫秒数或 60s、5m、1h 等时长')
  return value
}

export function cronNext(expression: string) {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) throw Error('cron 需要分、时、日、月、星期五个字段')
  const [minutes, hours, days, months, week] = fields.map((field, i) => {
    const min = i === 2 || i === 3 ? 1 : 0
    const max = [59, 23, 31, 12, 7][i]
    const values = new Set<number>()
    for (const part of field.split(',')) {
      const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part)
      if (!m || (m[1] === '*' && m[2])) throw Error('无效 cron 字段 ' + field)
      const a = m[1] === '*' ? min : Number(m[1])
      const b = m[2] ? Number(m[2]) : m[1] === '*' || m[3] ? max : a
      const step = Number(m[3] ?? 1)
      if (a < min || b > max || a > b || !Number.isSafeInteger(step) || !step)
        throw Error('cron 范围或步长无效')
      for (let n = a; n <= b; n += step) values.add(i === 4 && n === 7 ? 0 : n)
    }
    return values
  })
  return (after: number) => {
    const d = new Date(Math.floor(after / 60000) * 60000 + 60000)
    const until = d.getFullYear() + 8
    while (d.getFullYear() <= until) {
      const dom = days.has(d.getDate()),
        dow = week.has(d.getDay())
      if (
        !months.has(d.getMonth() + 1) ||
        !(fields[2] === '*' || fields[4] === '*' ? dom && dow : dom || dow)
      ) {
        d.setHours(24, 0, 0, 0)
      } else if (!hours.has(d.getHours())) {
        d.setTime(+d + (60 - d.getMinutes()) * 60000)
      } else if (!minutes.has(d.getMinutes())) d.setTime(+d + 60000)
      else return +d
    }
    throw Error('cron 没有可执行日期')
  }
}

type Row = {
  id: number
  owner: string
  name: string
  schedule: string
  next: number
  state: string
  last: number
  result: string
  runs: number
  failures: number
}
export function createScheduler(limit = 8) {
  const rows = new Map<number, Row>()
  const calendar = new Map<number, () => void>()
  let sequence = 0,
    running = 0
  const waiting = new Set<() => void>()
  function pump() {
    while (running < limit && waiting.size) {
      const next = waiting.values().next().value!
      waiting.delete(next)
      next()
    }
  }
  function bind(
    owner: string,
    track: (off: () => void) => () => void,
    run: (fn: () => unknown, label: string) => Promise<unknown> | undefined,
    independent = false,
  ): Scheduler {
    function schedule(
      name: string,
      schedule: string,
      next: (now: number) => number,
      fn: ScheduledWork,
      options: ScheduleOptions = {},
      kind: 'interval' | 'cron' | 'once' = 'interval',
    ) {
      if (!name.trim() || typeof fn !== 'function') throw Error('请填写任务名称和回调')
      const timeout = options.timeoutMs === undefined ? 0 : intervalMs(options.timeoutMs)
      if (timeout > MAX_DELAY) throw Error('任务超时过长')
      const row: Row = {
        id: ++sequence,
        owner,
        name,
        schedule,
        next: next(Date.now()),
        state: '等待',
        last: 0,
        result: '',
        runs: 0,
        failures: 0,
      }
      let timer: ReturnType<typeof setTimeout>,
        deadline: ReturnType<typeof setTimeout>,
        controller: AbortController | undefined
      rows.set(row.id, row)
      const off = track(() => {
        rows.delete(row.id)
        calendar.delete(row.id)
        waiting.delete(start)
        timers.clearTimeout(timer)
        timers.clearTimeout(deadline)
        controller?.abort()
      })
      function arm() {
        if (!rows.has(row.id)) return
        timer = timers.setTimeout(
          () => {
            if (row.next > Date.now()) return arm()
            if (independent) return start()
            row.state = '排队'
            waiting.add(start)
            pump()
          },
          Math.min(MAX_DELAY, Math.max(0, row.next - Date.now())),
        )
        timer.unref?.()
      }
      function start() {
        if (!rows.has(row.id)) return
        if (!independent) running++
        row.state = '执行中'
        row.last = Date.now()
        row.runs++
        const current = (controller = new AbortController())
        if (timeout) {
          deadline = timers.setTimeout(() => {
            row.state = '超时，等待退出'
            current.abort(new Error('任务超时'))
          }, timeout)
          deadline.unref?.()
        }
        void Promise.resolve()
          .then(() =>
            run(() => {
              current.signal.throwIfAborted()
              return fn(current.signal)
            }, name),
          )
          .then(() => {
            current.signal.throwIfAborted()
            row.result = '成功'
          })
          .catch(() => {
            row.result = current.signal.aborted ? '已取消或超时' : '失败，详见日志'
            row.failures++
          })
          .finally(() => {
            timers.clearTimeout(deadline)
            controller = undefined
            if (!independent) running--
            if (kind === 'once') off()
            else if (rows.has(row.id)) {
              row.next = next(Date.now())
              row.state = '等待'
              arm()
            }
            pump()
          })
      }
      if (kind === 'cron') {
        calendar.set(row.id, () => {
          if (row.state !== '等待') return
          row.next = next(Date.now())
          timers.clearTimeout(timer)
          arm()
        })
      }
      arm()
      return off
    }
    return {
      every(name, interval, fn, options) {
        const ms = intervalMs(interval)
        return schedule(name, ms + 'ms', (now) => now + ms, fn, options)
      },
      cron(name, expression, fn, options) {
        return schedule(name, expression, cronNext(expression), fn, options, 'cron')
      },
      at(name, when, fn, options) {
        const at = +when
        if (!Number.isFinite(+new Date(at))) throw Error('无效的执行时间')
        return schedule(name, '单次', () => at, fn, options, 'once')
      },
    }
  }
  return {
    bind,
    rescheduleCron() {
      for (const update of calendar.values()) update()
    },
    list: () => Array.from(rows.values(), (row) => ({ ...row })).sort((a, b) => a.next - b.next),
  }
}
