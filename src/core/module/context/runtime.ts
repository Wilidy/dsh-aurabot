import timers from 'node:timers'
import { DynamicSchemas } from './dynamic-schema.ts'
import * as Cordis from 'cordis'
import { RuntimeCommand } from './runtime-command.ts'
import { Schema } from '../../config/shape/schema.ts'
export { Argv } from './runtime-command.ts'

const CordisContext = (Cordis as any).Context

export class Context extends CordisContext {
  static expose = Symbol.for('aurabot.expose')
  baseDir = process.cwd()
  options = {}
  filter = (_session: any) => true
  dynamicSchemas = new DynamicSchemas()
  schema: typeof Schema = Schema
  permissions = {
    test: async (names: string[], session: any) =>
      names.every((name) => {
        const level = /^authority:(\d+)$/.exec(name)
        return level
          ? session.authority >= Number(level[1])
          : session.user?.permissions?.includes(name) === true
      }),
  }
  satori = {}
  $processor = { _matchers: new Set<any>() }
  $commander = {
    _commandList: new Set<RuntimeCommand>(),
    get: (name: string) =>
      [...this.$commander._commandList].find(
        (c) => c.name === name || Object.hasOwn(c._aliases, name),
      ),
  }
  model = {
    tables: {},
    extend(name: string, fields: object, config?: object) {
      const old = this.tables[name] ?? {}
      this.tables[name] = {
        ...old,
        ...config,
        fields: { ...old.fields, ...fields },
      }
    },
  }
  private started = false
  lifecycle = {
    flush: async () => {
      for (;;) {
        const work = [...this.registry.values()].flatMap((r) =>
          [...r.fibers].map((f) => f.inertia).filter(Boolean),
        )
        if (!work.length) break
        await Promise.all(work)
      }
    },
  }
  constructor() {
    super()
    for (const name of ['schema', 'permissions', 'model', 'satori', 'timer']) {
      this.reflect.provide(name, this[name])
    }
  }
  get reflect() {
    return this[Context.services]
  }
  get registry() {
    return this[Context.components]
  }
  get scope() {
    return this.fiber
  }
  before(name: string, callback: Function) {
    return this.on('before-' + name, callback, { prepend: true })
  }
  chain(name: string, value: unknown, ...rest: unknown[]) {
    for (const hook of this[Context.events]._hooks[name]?.slice() ?? []) {
      if (!hook.removed) value = hook.callback.call(null, value, ...rest)
    }
    return value
  }
  get app() {
    return this[Context.root]
  }
  async start() {
    if (!this.app.started) {
      this.app.started = true
      this.emit('ready')
    }
    await this.lifecycle.flush()
  }
  async stop() {
    await this.app.fiber.dispose()
  }
  collect(label: string, cleanup: Function) {
    return this.fiber.effect(() => cleanup, label)
  }
  on(name: string, callback: Function, options?: any) {
    if (name === 'dispose') return this.collect(name, callback)
    if (name === 'ready' && this.app.started) {
      let live = true
      queueMicrotask(() => {
        if (live) callback()
      })
      return this.collect(name, () => {
        live = false
      })
    }
    return this[Context.events].on(name, callback, typeof options === 'boolean' ? { prepend: options } : options)
  }
  get(name: string) {
    return this.reflect.get(name) ?? null
  }
  set(name: string, value: any) {
    return this.fiber.effect(() => {
      const dispose = this.reflect.provide(name, value)
      this.emit('internal/service', name)
      return () => {
        const result = dispose()
        this.emit('internal/service', name)
        return result
      }
    }, 'provide ' + name)
  }
  component(name: string, render: Function) {
    return this.set('component:' + name, render)
  }
  logger(_name: string) {
    return console
  }
  get timer() {
    return {
      setTimeout: (fn: () => void, ms: number) => {
        const handle = timers.setTimeout(() => {
          cancel()
          fn()
        }, ms)
        const cancel = this.collect('timeout', () => timers.clearTimeout(handle))
        return cancel
      },
      setInterval: (fn: () => void, ms: number) => {
        const handle = timers.setInterval(fn, ms)
        return this.collect('interval', () => timers.clearInterval(handle))
      },
    }
  }
  sleep(ms: number) {
    return new Promise<void>((resolve, reject) => {
      let done = false
      const task = timers.setTimeout(() => {
        done = true
        cancel()
        resolve()
      }, ms)
      const cancel = this.collect('sleep', () => {
        timers.clearTimeout(task)
        if (!done) reject(new Error('插件已停止'))
      })
    })
  }
  throttle(fn: Function, ms: number) {
    let last = -Infinity
    return (...args: any[]) => {
      if (Date.now() - last >= ms) {
        last = Date.now()
        return fn(...args)
      }
    }
  }
  any() {
    return this.extend({ filter: () => true })
  }
  never() {
    return this.extend({ filter: () => false })
  }
  intersect(arg) {
    return this.extend({
      filter: (s) => this.filter(s) && (arg.filter || arg)(s),
    })
  }
  exclude(arg) {
    return this.extend({
      filter: (s) => this.filter(s) && !(arg.filter || arg)(s),
    })
  }
  union(arg) {
    return this.extend({
      filter: (s) => this.filter(s) || (arg.filter || arg)(s),
    })
  }
  private by(key: string, ids: string[]) {
    return this.intersect((s) => (ids.length ? ids.includes(s[key]) : !!s[key]))
  }
  platform(...ids: string[]) {
    return this.by('platform', ids)
  }
  self(...ids: string[]) {
    return this.by('selfId', ids)
  }
  user(...ids: string[]) {
    return this.by('userId', ids)
  }
  guild(...ids: string[]) {
    return this.by('guildId', ids)
  }
  channel(...ids: string[]) {
    return this.by('channelId', ids)
  }
  private(...ids: string[]) {
    return this.intersect((s) => s.isDirect && (!ids.length || ids.includes(s.userId)))
  }
  command(def: string, _description = '', config = {}) {
    const rawHead = def.trim().split(/\s+/)[0]
    const name = rawHead.startsWith('/') ? rawHead : rawHead.replace(/\//g, '.')
    const existing = this.$commander.get(name)
    if (existing) return existing
    const cmd = new RuntimeCommand(name, def, config, this)
    cmd.parent = this.$commander.get(name.slice(0, name.lastIndexOf('.')))
    this.$commander._commandList.add(cmd)
    this.collect('command', () => cmd.dispose())
    this.emit('command-added', cmd)
    return cmd
  }
}
