import { roomOf } from '../core/bot/room.ts'

type Interest = { priority: number; time: number }
type Observation = {
  at: number
  previous?: number
  seen?: number
  sent?: number
  since: number
  scene?: string
  noticed?: string
  focus?: Interest
  activity: number[]
  lastSession?: number
}
type Waiting = {
  chat: string
  at: number
  priority: number
  ready: (release: () => void) => void
  cancel: () => void
}
type Lane = { running: number; last: string; queue: Waiting[]; visits: number; latency: number }

function remember<T>(table: Map<string, T>, key: string, value: T, max: number) {
  table.delete(key)
  table.set(key, value)
  if (table.size > max) table.delete(table.keys().next().value!)
}

export function elapsed(time: number, now: number) {
  const sec = Math.max(0, Math.floor((now - time) / 1000))
  if (sec < 60) return sec + '秒'
  const min = Math.floor(sec / 60)
  if (min < 60) return min + '分钟'
  const hours = Math.floor(min / 60)
  if (hours < 24) return hours + '小时' + (min % 60 || '') + (min % 60 ? '分钟' : '')
  return Math.floor(hours / 24) + '天' + (hours % 24 ? (hours % 24) + '小时' : '')
}

// One instance for a running application. No polling or permanent per-channel agents.
export function createPersonaAttention(clock = Date.now) {
  let disposed = false
  const seen = new Map<string, { at: number; connection: string }>()
  const rooms = new Map<string, Observation>()
  const visitors = new Map<string, { at: number; previous?: number }>()
  const controllers = new Set<(query: any) => any[]>()
  const workPanels = new Set<() => any[]>()
  const lanes = new Map<string, Lane>()
  const speaking = new Map<string, Promise<void>>()
  const keyOf = (persona: string, chat: string, login: string) => JSON.stringify([persona, chat, login])

  function observe(persona: string, chat: string, login: string, user: string, mid: string, at = clock()) {
    const room = roomOf(chat)
    if (room && login && mid && mid !== '0') {
      const id = JSON.stringify([persona, room.platform, login, room.kind, room.id, user, mid])
      const prior = seen.get(id)
      if (prior && prior.connection !== room.botId && at - prior.at < 120_000) return false
      remember(seen, id, { at, connection: room.botId }, 8192)
    }
    const key = keyOf(persona, chat, login)
    if (user) {
      const person = JSON.stringify([key, user])
      remember(visitors, person, { at, previous: visitors.get(person)?.at }, 8192)
    }
    const state = rooms.get(key)
    const gap = !state || at - state.at > 10 * 60_000
    const activity = state?.activity.filter((t) => at - t <= 20_000).slice(-15) || []
    activity.push(at)
    remember(
      rooms,
      key,
      {
        ...state,
        at,
        previous: state?.at,
        since: gap ? at : state.since,
        scene: gap ? undefined : state.scene,
        focus: gap ? undefined : state.focus,
        lastSession: gap ? state?.at : state.lastSession,
        activity,
      },
      1024,
    )
    return true
  }

  function focus(
    persona: string,
    chat: string,
    login: string,
    scene: string,
    priority: number,
    chosen: boolean,
  ) {
    const state = rooms.get(keyOf(persona, chat, login))
    if (!state) return
    if (chosen) {
      if (scene && state.scene !== scene) state.since = state.at
      state.scene = scene
      state.focus = { priority, time: clock() }
    }
    state.noticed = scene
  }

  function timeNote(persona: string, chat: string, login: string, now = clock(), user?: string) {
    const key = keyOf(persona, chat, login)
    const r = rooms.get(key)
    if (!r) return ''
    const describe = (label, at) => (at ? label + elapsed(at, now) + '前' : '')
    const parts = [
      describe('上次关注', r.seen),
      describe('上次发言', r.sent),
      describe('上一条来信', r.previous),
      describe('本轮话题开始', r.since),
    ]
    const person = user && visitors.get(JSON.stringify([key, user]))
    if (person && person.previous && person.previous !== r.previous)
      parts.push(describe('该用户上次来信', person.previous))
    if (r.lastSession) parts.push(describe('上轮对话结束', r.lastSession))
    if (r.lastSession || (r.seen && now - r.seen > 10 * 60_000))
      parts.push('已间隔较久，以最新发言为准。只有明确续接、引用或未完成的约定才延续旧话题。')
    r.seen = now
    delete r.lastSession
    return parts.filter(Boolean).join('，')
  }

  function drain(id: string, lane: Lane) {
    // Requests waiting for tools, delivery or a new message hold no inference slot.
    const n = lane.running + lane.queue.length
    const baseline = n > 6 ? 4 : n > 3 ? 3 : n > 1 ? 2 : 1
    // Re-evaluate only when work arrives or finishes. A slow stream and a growing
    // queue can earn up to two extra slots. Idle rooms never arm a timer.
    const age = lane.queue.length ? Math.max(0, clock() - lane.queue[0].at) : 0
    const pressure = Math.max(age, (lane.latency * Math.max(0, lane.queue.length - 1)) / baseline)
    const capacity =
      n < 4 ? baseline : Math.min(n, baseline + (pressure >= 3000 ? 2 : pressure >= 1200 ? 1 : 0))
    while (!disposed && lane.queue.length && lane.running < capacity) {
      const now = clock()
      const score = (q: Waiting) => q.priority + (now - q.at) / 800 - (q.chat === lane.last ? 2 : 0)
      // Every fourth admission goes to the oldest request, including voluntary participation.
      const chosen =
        ++lane.visits % 4 === 0 ? lane.queue[0] : lane.queue.reduce((a, b) => (score(a) >= score(b) ? a : b))
      lane.queue.splice(lane.queue.indexOf(chosen), 1)
      lane.last = chosen.chat
      lane.running++
      const started = now
      let used = false
      chosen.ready(() => {
        if (used) return
        used = true
        const duration = Math.max(0, clock() - started)
        lane.latency = lane.latency ? 0.7 * lane.latency + 0.3 * duration : duration
        lane.running--
        drain(id, lane)
      })
    }
    if (!lane.running && !lane.queue.length) lanes.delete(id)
  }

  function acquire(persona: string, chat: string, login: string, signal?: AbortSignal) {
    if (disposed) return Promise.reject(Error('会话已关闭'))
    const lane = lanes.get(persona) ?? { running: 0, last: '', queue: [], visits: 0, latency: 0 }
    lanes.set(persona, lane)
    const focus = rooms.get(keyOf(persona, chat, login))?.focus
    const at = clock()
    return new Promise<() => void>((resolve, reject) => {
      const cancel = () => {
        const index = lane.queue.indexOf(item)
        if (index < 0) return
        lane.queue.splice(index, 1)
        signal?.removeEventListener('abort', cancel)
        reject(signal?.reason ?? Error('会话已取消'))
        drain(persona, lane)
      }
      const item: Waiting = {
        chat,
        at,
        priority: focus && at - focus.time < 60000 ? focus.priority : 0,
        ready(release) {
          signal?.removeEventListener('abort', cancel)
          resolve(release)
        },
        cancel,
      }
      lane.queue.push(item)
      if (signal?.aborted) return cancel()
      signal?.addEventListener('abort', cancel, { once: true })
      drain(persona, lane)
    })
  }
  async function* prepare(
    persona: string,
    chat: string,
    login: string,
    signal: AbortSignal | undefined,
    run: () => AsyncIterable<any>,
  ) {
    const release = await acquire(persona, chat, login, signal)
    try {
      if (disposed) throw Error('会话已关闭')
      signal?.throwIfAborted()
      yield* run()
    } finally {
      release()
    }
  }
  async function think<T>(
    persona: string,
    chat: string,
    login: string,
    signal: AbortSignal | undefined,
    run: () => Promise<T>,
  ) {
    const release = await acquire(persona, chat, login, signal)
    try {
      if (disposed) throw Error('会话已关闭')
      signal?.throwIfAborted()
      return await run()
    } finally {
      release()
    }
  }
  async function speak<T>(persona: string, chat: string, login: string, run: () => Promise<T>) {
    const previous = speaking.get(persona)
    let done: () => void
    const ticket = new Promise<void>((resolve) => {
      done = resolve
    })
    speaking.set(persona, ticket)
    try {
      if (previous) await previous
      if (disposed) throw Error('会话已关闭')
      const result = await run()
      const room = rooms.get(keyOf(persona, chat, login))
      if (room && (result === true || (result as any)?.sent)) room.sent = clock()
      return result
    } finally {
      if (speaking.get(persona) === ticket) speaking.delete(persona)
      done()
    }
  }
  function dispose() {
    disposed = true
    for (const lane of lanes.values()) for (const item of [...lane.queue]) item.cancel()
    lanes.clear()
    speaking.clear()
    controllers.clear()
    workPanels.clear()
    visitors.clear()
    rooms.clear()
    seen.clear()
  }
  return {
    observe,
    focus,
    timeNote,
    prepare,
    think,
    speak,
    dispose,
    controllers,
    workPanels,
    room: (persona: string, chat: string, login: string) => rooms.get(keyOf(persona, chat, login)),
    sizes: () => ({
      rooms: rooms.size,
      visitors: visitors.size,
      seen: seen.size,
      lanes: lanes.size,
      speaking: speaking.size,
    }),
    pending: () => [...lanes.values()].reduce((n, lane) => n + lane.queue.length, 0),
  }
}
