import { captureTarget } from '../../../src/core/bot/target-scope.ts'
import { isSandboxBot } from '../../../src/core/config/owners.ts'
import { registerRecords, type Report } from './records.ts'
import { createHash, randomInt } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import type { Target } from '../../../src/types/core/target.ts'
import type { IdentityDirectory } from '../../../src/core/store/identity.ts'
import { listMembership } from '../../../src/chat/inbound/filter/global-access.ts'
import type {
  SubscriptionSource,
  SubscriptionFeature,
  SubscriptionSubject,
  SubscriptionNotice,
  SubscriptionDelivery,
  SubscriptionDispatcher,
} from '../../sdk/types/context.js'

export const toolGroups = {
  subscriptions: {
    summary: '查订阅和播报、去重、退订',
    actions: {
      records: 'subscription_records',
      deduplicate: 'subscription_deduplicate',
      cancel: 'subscription_cancel',
    },
  },
}
export const toolSummary =
  '汇总本会话所有订阅、查重和去重，查最近播报，按引用或编号取消单个来源。限本群群主或权限 4 及以上。'
export const name = '订阅推送中心'
export const description = '在聊天中管理订阅，在这里查看各来源实际推送到的白名单会话。'
export const kind = 'service'
export const inject = ['database', 'identity-directory']
type Address = Target & { selfId: string }
type Route = { mode: 'all' | 'one'; targets: string[]; chance: number }
type Plan = {
  routes: Route[]
  retired?: Record<string, string>
  custom: boolean
  bindings?: Record<string, string>
}
type Entry = {
  chosen?: string
  expires: number
  done: string[]
  attempts: number
  retryAt: number
}
const key = (t: Address) => JSON.stringify([t.platform, t.botId, t.selfId, t.type, t.id])
const scope = (plugin: string, feature: string) => JSON.stringify([plugin, feature])
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
function storage<T>(file: string) {
  const data: Record<string, T> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  return {
    data,
    save() {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file + '.tmp', JSON.stringify(data))
      renameSync(file + '.tmp', file)
    },
  }
}
function listed(ctx: PluginContext, t: Address) {
  if (isSandboxBot(t)) return false
  const bot = ctx.bots.get(t.botId, t.platform)
  const gate = ctx.root.config.inboundAccess
  if (
    !bot ||
    !gate ||
    !t.selfId ||
    bot.selfId !== t.selfId ||
    bot.platform !== t.platform ||
    bot.id !== t.botId
  )
    return false
  const whole = gate.allBots?.some((b) => b.platform === t.platform && b.botId === t.botId)
  return (
    listMembership(
      gate,
      bot,
      { type: t.type, channelId: t.id, userId: t.type === 'private' ? t.id : '' },
      !!whole,
    ) === 'whitelisted'
  )
}
export function destinations(ctx: PluginContext) {
  const directory = ctx.require<IdentityDirectory>('identity-directory')
  const result = new Map<
    string,
    Address & { key: string; name: string; online: boolean; seenIn: string[] }
  >()
  const gate = ctx.root.config.inboundAccess
  if (!gate) return result
  for (const bot of ctx.bots.list()) {
    if (!bot.selfId || isSandboxBot(bot)) continue
    const add = (id: string, type: Target['type'], name = '', seenIn: string[] = []) => {
      const t = { platform: bot.platform, botId: bot.id, selfId: bot.selfId, type, id }
      if (!id || id.endsWith('*') || !listed(ctx, t)) return
      const k = key(t)
      if (!result.has(k) || name)
        result.set(k, { ...t, key: k, name: name || id, seenIn, online: bot.status === 'online' })
    }
    const channels = new Map<string, string>()
    for (const table of ['channels', 'users'] as const) {
      const { rows } = directory.list(table, bot.platform, bot.id, '', Number.MAX_SAFE_INTEGER, 0)
      for (const row of rows) {
        const type = row.kind === 'user' ? 'private' : row.kind
        if (row.kind === 'private') continue
        const name = row.name?.trim()
        const label =
          type !== 'private' && name && name !== row.id
            ? name
            : row.alias || name || row.nickname || row.id
        const seenIn =
          type === 'private'
            ? row.channelId.filter((id) => channels.has(id)).map((id) => channels.get(id)!)
            : []
        add(row.id, type, label, seenIn)
        if (
          type !== 'private' &&
          result.has(
            key({ platform: bot.platform, botId: bot.id, selfId: bot.selfId, type, id: row.id }),
          )
        )
          channels.set(row.id, label)
      }
    }
    for (const rule of gate.groups) if (!channels.has(rule.id)) add(rule.id, 'group')
    for (const rule of gate.privateUsers) add(rule.id, 'private')
  }
  return result
}
function createTargetReader(ctx: PluginContext) {
  let refresh: Promise<void> | undefined
  async function fillNames(missing: Address[]) {
    const directory = ctx.require<IdentityDirectory>('identity-directory')
    const queue = missing.values()
    async function worker() {
      for (const t of queue) {
        if (ctx.signal.aborted || !ctx.root.config.enabled) return
        if (t.type === 'private' || !listed(ctx, t)) continue
        const bot = ctx.bots.get(t.botId, t.platform)
        if (bot) await directory.resolveChannelName?.(bot, t.type, t.id)
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, missing.length) }, worker))
  }
  return async function readTargets(backfill = false, bound: Address[] = []) {
    function collect() {
      const directory = destinations(ctx)
      for (const { platform, botId, selfId, type, id } of bound) {
        const t = { platform, botId, selfId, type, id }
        const k = key(t)
        if (!directory.has(k) && listed(ctx, t))
          directory.set(k, {
            ...t,
            key: k,
            name: id,
            online: ctx.bots.get(botId, platform)?.status === 'online',
            seenIn: [],
          })
      }
      return [...directory.values()]
    }
    const targets = collect()
    if (!backfill) return { targets, namesPending: !!refresh }
    if (!refresh) {
      const missing = targets.filter((t) => t.online && t.type !== 'private' && t.name === t.id)
      if (!missing.length) return { targets, namesPending: false }
      refresh = fillNames(missing).finally(() => {
        refresh = undefined
      })
    }
    let timer: ReturnType<typeof setTimeout>
    await Promise.race([
      refresh,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 700)
      }),
    ]).finally(() => clearTimeout(timer))
    return { targets: collect(), namesPending: !!refresh }
  }
}

const ids = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.flatMap(ids)
  if (typeof v === 'string' || typeof v === 'number') return [String(v)]
  const r = v as { id?: string; message_id?: string }
  return r?.id || r?.message_id ? [String(r.id ?? r.message_id)] : []
}
function validate(features: SubscriptionFeature[]) {
  if (
    !Array.isArray(features) ||
    features.some(
      (f) =>
        !f ||
        typeof f.name !== 'string' ||
        !f.name.trim() ||
        typeof f.id !== 'string' ||
        !f.id.trim(),
    ) ||
    new Set(features.map((f) => f.id)).size !== features.length
  )
    throw Error('订阅来源 ID 或名称无效，或 ID 重复')
}

async function readFeatures(source: SubscriptionSource, id?: string) {
  if (typeof source.features !== 'function') return source.features
  const entries = await source.features(id)
  validate(entries)
  if (entries.some((entry) => !Array.isArray(entry.origins))) throw Error('缺少来源的订阅会话')
  return entries
}

const dynamic = (entry: SubscriptionFeature): entry is SubscriptionSubject => 'origins' in entry
type Receiver = SubscriptionSubject['origins'][number]

async function receivers(
  source: SubscriptionSource,
  entry: SubscriptionFeature,
): Promise<Receiver[]> {
  return dynamic(entry) ? entry.origins : ((await source.origins?.()) ?? [])
}

export function apply(ctx: PluginContext & {
  subscriptionAccess: (plugin: string, input: unknown) => boolean
}) {
  const sources = new Map<string, SubscriptionSource>()
  const plans = storage<Plan>(ctx.dataDir('routes.json'))
  const ledger = storage<Entry>(ctx.dataDir('dispatch.json'))
  const record = registerRecords(
    ctx,
    sources,
    ctx.subscriptionAccess,
    storage<Report[]>(ctx.dataDir('reports.json')),
    key,
    listed,
    readFeatures,
    async (plugin, source, entry) => (await subscriptions(plugin, source, entry)).records,
  )
  const panel = { access: 'panel' as const }
  const readTargets = createTargetReader(ctx)
  async function subscriptions(
    plugin: string,
    source: SubscriptionSource,
    entry: SubscriptionFeature,
  ) {
    const rows = await receivers(source, entry)
    const plan = plans.data[scope(plugin, entry.id)]
    if (plan?.custom && !plan.retired) {
      const direct = new Set(
        plan.routes.filter((r) => r.mode === 'all' && r.chance === 100).flatMap((r) => r.targets),
      )
      plan.retired = Object.fromEntries(
        rows
          .filter(
            (r) =>
              !direct.has(key(r)) &&
              (!plan.bindings || plan.bindings[key(r)] === (r.binding || key(r))),
          )
          .map((r) => [key(r), r.binding || key(r)]),
      )
      try {
        plans.save()
      } catch (error) {
        delete plan.retired
        throw error
      }
    }
    const paused = (t: Receiver) => plan?.retired?.[key(t)] === (t.binding || key(t))
    const records = rows.filter((t) => listed(ctx, t)).map((t) => ({ ...t, paused: paused(t) }))
    const destinations = new Map<string, Receiver>()
    for (const row of records) {
      if (!row.paused && !destinations.has(key(row))) destinations.set(key(row), row)
    }
    return {
      records,
      targets: [...destinations.values()],
      paused: rows.filter(paused).length,
      legacy: !!plan?.custom,
    }
  }
  ctx.server.get(
    '/subscriptions/targets',
    async () => ({ ok: true, ...(await readTargets()) }),
    panel,
  )
  ctx.server.get(
    '/subscriptions/board',
    async () => {
      const bound = new Map<string, Address>()
      const entries = await Promise.all(
        [...sources].map(async ([plugin, source]) => ({
          plugin,
          name: source.name,
          emptyHint: source.emptyHint,
          features: await Promise.all(
            (await readFeatures(source)).map(async (entry) => {
              const { targets, paused, legacy } = await subscriptions(plugin, source, entry)
              for (const t of targets) bound.set(key(t), t)
              return {
                id: entry.id,
                name: entry.name,
                identity: entry.identity,
                description: entry.description,
                targets: targets.map(key),
                randomTargets: targets.filter((row) => row.mode === 'one').map(key),
                paused,
                legacy,
              }
            }),
          ),
        })),
      )
      const board = await readTargets(true, [...bound.values()])
      return { ok: true, sources: entries, ...board }
    },
    panel,
  )
  const fail = (): SubscriptionDelivery => ({ ok: false, receipts: [] })
  async function deliver(
    plugin: string,
    n: SubscriptionNotice,
    signal?: AbortSignal,
  ): Promise<SubscriptionDelivery> {
    const source = sources.get(plugin)
    if (
      !source ||
      typeof n.feature !== 'string' ||
      !n.feature ||
      signal?.aborted ||
      ctx.signal.aborted ||
      !ctx.root.config.enabled
    )
      return fail()
    const origin = n.source
    if (!origin || !['channel', 'group', 'private'].includes(origin.type)) return fail()
    const allowed = (target: Address) => ctx.subscriptionAccess(plugin, { target, selfId: target.selfId })
    if (!allowed(origin)) return fail()
    const entry = (await readFeatures(source, n.feature)).find((f) => f.id === n.feature)
    if (!entry || sources.get(plugin) !== source) return fail()
    const { targets } = await subscriptions(plugin, source, entry)
    const destination = key(origin)
    const t = targets.find((row) => key(row) === destination)
    const active = () =>
      !ctx.signal.aborted &&
      !signal?.aborted &&
      ctx.root.config.enabled &&
      sources.get(plugin) === source &&
      (n.expiresAt ?? Infinity) > Date.now()
    if (!t || !active() || !allowed(t) || typeof n.key !== 'string' || !n.key) return fail()
    const now = Date.now()
    const id = digest([plugin, n.feature, destination, n.key])
    for (const k in ledger.data) if (ledger.data[k].expires <= now) delete ledger.data[k]
    const batch = n.distribution
    if (
      batch &&
      (!Array.isArray(batch.candidates) || !t.binding || !batch.candidates.includes(t.binding))
    )
      return fail()
    if (t.mode === 'one') {
      if (!batch?.event) return fail()
      const selection = digest([
        'one',
        plugin,
        n.feature,
        t.platform,
        t.botId,
        t.selfId,
        batch.event,
      ])
      let draw = ledger.data[selection]
      if (!draw) {
        const eligible = targets.filter(
          (row) =>
            row.mode === 'one' &&
            row.platform === t.platform &&
            row.botId === t.botId &&
            row.selfId === t.selfId &&
            row.binding &&
            batch.candidates.includes(row.binding) && allowed(row),
        )
        if (!eligible.length) return fail()
        const chosen = eligible[randomInt(eligible.length)]
        draw = ledger.data[selection] = {
          chosen: digest([key(chosen), chosen.binding]),
          done: [],
          attempts: 0,
          retryAt: 0,
          expires: Math.min(n.expiresAt ?? Infinity, now + 86400000),
        }
        ledger.save()
      }
      if (draw.chosen !== digest([destination, t.binding])) return { ok: true, receipts: [] }
    }
    let row = ledger.data[id]
    if (!row) {
      row = ledger.data[id] = {
        done: [],
        attempts: 0,
        retryAt: 0,
        expires: Math.min(n.expiresAt ?? Infinity, now + 86400000),
      }
    }
    if (row.done.includes(destination)) return { ok: true, receipts: [] }
    if (row.retryAt > now || row.attempts >= 6) return fail()
    const bot = ctx.bots.get(t.botId, t.platform)
    if (!bot || bot.status !== 'online' || !listed(ctx, t)) return fail()
    row.retryAt = now + Math.min(120000, 5000 * 2 ** row.attempts++)
    ledger.save()
    try {
      const result = await captureTarget(t).run(() =>
        t.type === 'private'
          ? bot.sendPrivateMessage(t.id, n.content)
          : bot.sendMessage(t.id, n.content))
      if (!ctx.text.sent(result)) throw Error('未确认')
      row.done.push(destination)
      ledger.save()
      const messageIds = ids(result)
      try {
        record(plugin, entry, t, messageIds)
      } catch {
        ctx.logger.warn('播报已发出，来源记录无法保存到磁盘。')
      }
      return { ok: true, receipts: [{ target: t, ids: messageIds }] }
    } catch {
      ctx.logger.warn(plugin + ' 订阅投递未确认，等待来源重试')
      return fail()
    }
  }
  let queue = Promise.resolve()
  const service: SubscriptionDispatcher = {
    register(plugin, s) {
      if (
        sources.has(plugin) ||
        !s.name ||
        (typeof s.features !== 'function' && !s.features?.length)
      )
        throw Error('订阅来源或功能重复、无效')
      if (typeof s.features !== 'function') validate(s.features)
      sources.set(plugin, s)
      if (
        Object.entries(plans.data).some(
          ([id, plan]) =>
            plan.custom && !plan.retired && id.startsWith('[' + JSON.stringify(plugin) + ','),
        )
      ) {
        void readFeatures(s)
          .then(async (entries) => {
            for (const entry of entries) {
              if (sources.get(plugin) !== s) return
              await subscriptions(plugin, s, entry)
            }
          })
          .catch(() => ctx.logger.warn(plugin + ' 旧订阅规则检查失败，读取时将重试'))
      }
      return () => {
        if (sources.get(plugin) === s) sources.delete(plugin)
      }
    },
    configured: () => undefined,
    publish(plugin, n, signal) {
      const job = queue.then(() => deliver(plugin, n, signal))
      queue = job.then(
        () => {},
        () => {},
      )
      return job
    },
  }
  ctx.provide('subscriptions', service)
  ctx.on('dispose', () => queue)
}
