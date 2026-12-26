export class ServiceError extends Error {
  constructor(name: string, readyWhenPresent: boolean, message: string) {
    super(message)
    this.service = name
    this.readyWhenPresent = readyWhenPresent
  }
  readonly service: string
  readonly readyWhenPresent: boolean
}

export class ServiceRegistry {
  private readonly view: (name: string, provider: string | undefined, impl: object) => object
  private readonly parent?: ServiceRegistry
  private readonly unlink?: () => void
  constructor(
    view = (_name: string, _provider: string | undefined, impl: object) => impl,
    parent?: ServiceRegistry,
  ) {
    this.view = view
    this.parent = parent
    this.unlink = parent?.onChange((name, present) => {
      if (this.table.has(name) || this.overrides.has(name)) return
      for (const fn of this.listeners) fn(name, present)
    })
  }

  child() {
    return new ServiceRegistry(this.view, this)
  }

  detach() {
    this.unlink?.()
    this.listeners.clear()
  }

  private readonly table = new Map<string, { impl: object; provider: string }>()
  private readonly overrides = new Map<string, { impl: object; view: object }>()

  setOverride(name: string, service: object | null) {
    const before = this.has(name)
    if (service && this.overrides.get(name)?.impl === service) return
    if (service) {
      const view = new Proxy(service, {
        get: (target, prop, receiver) => {
          if (Reflect.has(target, prop)) return Reflect.get(target, prop, receiver)
          const base = this.table.get(name)?.impl
          const value = base && Reflect.get(base, prop)
          return typeof value === 'function' ? value.bind(base) : value
        },
      })
      this.overrides.set(name, { impl: service, view })
    } else this.overrides.delete(name)
    const present = this.has(name)
    if (before !== present) for (const listener of this.listeners) listener(name, present)
  }

  private readonly listeners = new Set<(name: string, present: boolean) => void>()

  onChange(listener: (name: string, present: boolean) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  provide(name: string, impl: unknown, provider = ''): () => void {
    const key = String(name || '').trim()
    if (!key || !impl || (typeof impl !== 'object' && typeof impl !== 'function'))
      throw new TypeError('服务需要名称以及对象或函数实现')
    const current = this.table.get(key)
    if (current)
      throw new ServiceError(
        key,
        false,
        `服务「${key}」已由「${current.provider}」提供，「${provider}」无法重复注册。要切换服务，请先停用原提供者。`,
      )
    const item = { impl, provider }
    const inherited = !this.overrides.has(key) && this.parent?.has(key)
    this.table.set(key, item)
    if (inherited) for (const fn of this.listeners) fn(key, false)
    if (!this.overrides.has(key)) for (const fn of this.listeners) fn(key, true)
    return () => {
      if (this.table.get(key) !== item) return
      this.table.delete(key)
      if (!this.overrides.has(key)) {
        for (const fn of this.listeners) fn(key, false)
        if (this.parent?.has(key)) for (const fn of this.listeners) fn(key, true)
      }
    }
  }

  inherited<T = any>(name: string): T | null {
    return this.parent?.get<T>(name) ?? null
  }

  get<T = any>(name: string): T | null {
    const base = this.table.get(name)
    if (!base && !this.overrides.has(name) && this.parent) return this.parent.get<T>(name)
    const impl = this.overrides.get(name)?.view ?? base?.impl
    return (impl ? this.view(name, base?.provider, impl) : null) as T | null
  }

  provider(name: string): string | undefined {
    return this.table.get(name)?.provider ?? this.parent?.provider(name)
  }

  has(name: string): boolean {
    return this.overrides.has(name) || this.table.has(name) || Boolean(this.parent?.has(name))
  }

  require<T = any>(name: string): T {
    const value = this.get<T>(name)
    if (!value) throw new ServiceError(name, true, `缺少服务「${name}」，请启用对应的提供插件`)
    return value
  }

  names(): string[] {
    return [...new Set([...this.table.keys(), ...this.overrides.keys(), ...(this.parent?.names() ?? [])])].sort()
  }
}
