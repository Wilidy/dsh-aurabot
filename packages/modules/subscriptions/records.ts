import { subscriptionAudit } from '../../../src/core/module/subscription-target.ts'
import { createHash } from 'node:crypto'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import type { Target } from '../../../src/types/core/target.ts'
import type { ToolContext, ToolSpec } from '../../sdk/types/commands.js'
import type { SubscriptionFeature, SubscriptionSource } from '../../sdk/types/context.js'

type Address = Target & { selfId: string }
type Receiver = Address & {
  binding?: string
  memberId?: string
  mode?: 'one' | 'all'
  paused: boolean
}
type Action = 'records' | 'cancel' | 'deduplicate'
function cleanupRequest(text: string) {
  const request = text
    .trim()
    .replace(/^<at\b[^>]*\/>|^@[^，,\s]+\s+/, '')
    .replace(/[\s，,。！!、]/g, '')
  if (!/订阅|推送|播报/.test(request) || !subscriptionAudit(request)) return false
  const command = request
    .replace(/本群|这个群|当前会话|当前群|本会话|群里|所有|全部/g, '')
    .replace(/麻烦|请|帮我|帮忙|给我|一下|把|将|的|里|中|都|并且|并|然后|顺便/g, '')
    .replace(/梳理|整理|检查|订阅|推送|播报|记录|信息|列表|来源|部分|多余/g, '')
  const action = command.replace(/移除|删除|清理|合并|去掉|删掉|清除|清掉/g, '删')
  return /^(?:去重|删重复项?|重复项?删)$/.test(action)
}
export type Report = {
  at: number
  ids: string[]
  room: string
  plugin: string
  feature: string
  name: string
  ref?: string
}
const lifetime = 30 * 86400000
const maxReports = 5000
const fail = (message: string) => ({ ok: false, message })
const clean = (s: string) => s.replace(/[\r\n\t]/g, ' ').slice(0, 120)
const reference = (room: string, plugin: string, feature: string, binding?: string) =>
  binding
    ? createHash('sha256')
        .update(JSON.stringify([room, plugin, feature, binding]))
        .digest('hex')
        .slice(0, 24)
    : undefined

export function registerRecords(
  ctx: PluginContext,
  sources: Map<string, SubscriptionSource>,
  accepts: (plugin: string, input: unknown) => boolean,
  store: { data: Record<string, Report[]>; save(): void },
  key: (t: Address) => string,
  listed: (ctx: PluginContext, t: Address) => boolean,
  features: (source: SubscriptionSource, id?: string) => Promise<SubscriptionFeature[]>,
  receivers: (
    plugin: string,
    source: SubscriptionSource,
    entry: SubscriptionFeature,
  ) => Promise<Receiver[]>,
) {
  const reports = (store.data.reports ??= [])
  function trim(now: number) {
    let n = Math.max(0, reports.length - maxReports)
    while (n < reports.length && reports[n].at <= now - lifetime) n++
    if (n) reports.splice(0, n)
    return n
  }
  if (trim(Date.now())) store.save()
  function lookup(room: string, id: string, input: unknown) {
    const matches = reports.filter(
      (r) => r.room === room && r.at > Date.now() - lifetime && r.ids.includes(id),
    )
    return matches.length === 1 && sources.has(matches[0].plugin) && accepts(matches[0].plugin, input)
      ? matches[0] : undefined
  }
  ctx.on(
    'chat/quote-source',
    ({ target, selfId, messageId }) => {
      const r = lookup(key({ ...target, selfId }), String(messageId), { target, selfId })
      if (r)
        return {
          at: r.at,
          text:
            '订阅播报，来源 ' +
            r.plugin +
            ' / ' +
            r.feature +
            '。如明确要求停止该来源，调用 subscriptions(actions=cancel)，传本轮请求消息 ID，勿按昵称猜测。',
        }
    },
    { prepend: true },
  )
  ctx.on('message', (s) => {
    const id = s.quote?.id ?? s.elements?.find((e) => e.type === 'quote')?.attrs.id
    if (!s.target || s.userId === s.bot.selfId || !ctx.root.config.enabled || ctx.root.config.debug)
      return
    const text = s.content?.trim()
    if (!text) return
    if (
      (id && lookup(key({ ...s.target, selfId: s.bot.selfId }), String(id), s)) ||
      (/订阅|播报|推送/.test(text) && /梳理|查重|去重|重复|清单|列出|有哪些|查看本群/.test(text))
    )
      ctx.requestTurn(s)
  })
  async function run(turn: ToolContext, args: Record<string, unknown>, action: Action) {
    const cancel = action === 'cancel'
    const cleanup = action === 'deduplicate'
    const session = turn.session
    const id = String(args.messageId ?? '')
    const read = () => turn.sourceMessage?.(id)
    const msg = read()
    const t = turn.target
    if (
      !id ||
      !msg?.userId ||
      !(msg.authority >= 1) ||
      !t ||
      !session?.bot ||
      !turn.selfId ||
      !session.platformTurn
    )
      return fail('请提供本轮真实请求消息 ID。')
    if (
      Object.keys(args).some(
        (k) =>
          !(
            cancel ? ['messageId', 'ref'] : cleanup ? ['messageId'] : ['messageId', 'mode', 'page']
          ).includes(k),
      )
    )
      return fail('只能操作当前会话，引用由原消息自动识别。')
    if (cleanup && !cleanupRequest(msg.text))
      return fail(
        '请明确要求清理当前会话的重复订阅，例如「帮我梳理一下本群订阅，移除重复」。仅查看请用 subscriptions(actions=records)。',
      )
    if (cancel && subscriptionAudit(msg.text))
      return fail(
        '去重不能用退订代替。请用 subscriptions(actions=records) 查重，明确要求移除重复时用 subscriptions(actions=deduplicate)。',
      )
    const target = { ...t, selfId: turn.selfId }
    const room = key(target)
    const bot = ctx.bots.get(t.botId, t.platform)
    const current = () => {
      const live = read()
      return !!(
        live &&
        live.authority >= 1 &&
        live.userId === msg.userId &&
        live.replyId === msg.replyId &&
        live.text === msg.text &&
        session.platformTurn &&
        session.bot?.id === t.botId &&
        session.bot.platform === t.platform &&
        session.bot.selfId === target.selfId &&
        bot?.status === 'online' &&
        ctx.bots.get(t.botId, t.platform) === bot &&
        !ctx.signal.aborted &&
        ctx.root.config.enabled &&
        !ctx.root.config.debug &&
        listed(ctx, target) &&
        (t.type !== 'private' || t.id === msg.userId)
      )
    }
    if (!bot || !current()) return fail('当前会话不可用。')
    const privileged = () => Math.min(session.authority, read()?.authority ?? 0) >= 4
    let owner = false
    if (
      !privileged() &&
      t.type === 'group' &&
      bot.getGuildMember &&
      bot.supportsApi?.('getGuildMember') !== false
    ) {
      try {
        const member = await bot.getGuildMember(t.id, msg.userId)
        owner = member?.user?.id === msg.userId && member.roles?.includes('owner') === true
      } catch {}
    }
    const valid = () => current() && (owner || privileged())
    if (!valid()) return fail('仅本群群主或权限 4 及以上的用户可以管理播报。')
    const input = { target, bot, userId: msg.userId, get authority() { return read()?.authority } }
    const permitted = (plugin: string) => sources.has(plugin) && accepts(plugin, input)
    const quoted = msg.replyId ? lookup(room, msg.replyId, input) : undefined
    const ref = String(args.ref ?? '')
    if (cancel && msg.replyId && (!quoted?.ref || (ref && ref !== quoted.ref)))
      return fail('无法唯一确认引用的订阅，未退订。请查看本会话订阅后重新指定。')
    const wanted = quoted?.ref || ref
    if (cancel && !wanted)
      return fail('请引用原播报，或先通过 subscriptions(actions=records) 查询本会话的订阅编号。')
    const groups: Array<{
      plugin: string
      feature: string
      name: string
      identity?: string
      rows: Receiver[]
      source: SubscriptionSource
    }> = []
    const unavailable: string[] = []
    for (const [plugin, source] of [...sources]) {
      if ((quoted && cancel && plugin !== quoted.plugin) || !permitted(plugin)) continue
      const start = groups.length
      try {
        for (const f of await features(source, cancel ? quoted?.feature : undefined)) {
          if (!permitted(plugin) || sources.get(plugin) !== source) throw Error()
          if (cancel && quoted && f.id !== quoted.feature) continue
          const rows = (await receivers(plugin, source, f)).filter((row) => key(row) === room)
          if (rows.length)
            groups.push({
              plugin,
              source,
              feature: f.id,
              name: clean(f.name),
              identity: f.identity && clean(f.identity),
              rows,
            })
        }
        if (!permitted(plugin) || sources.get(plugin) !== source) throw Error()
      } catch {
        groups.length = start
        if (permitted(plugin)) unavailable.push(plugin)
      }
    }
    if (!valid() || groups.some(g => !permitted(g.plugin) || sources.get(g.plugin) !== g.source))
      return fail('请求或权限已变更。')
    const duplicates = groups.filter((g) => g.rows.length > 1)
    function reason(g: (typeof groups)[number]) {
      const { rows, source } = g
      if (rows.length < 2) return
      if (rows.some((r) => r.paused)) return '含已暂停记录'
      if (rows.some((r) => !r.binding) || new Set(rows.map((r) => r.binding)).size !== rows.length)
        return '无法区分绑定'
      if (new Set(rows.map((r) => r.mode ?? 'all')).size > 1) return '推送策略冲突'
      if (new Set(rows.map((r) => r.memberId).filter(Boolean)).size > 1) return '绑定群友冲突'
      if (!source.deduplicate) return '来源未提供安全合并操作'
    }
    if (cleanup) {
      let removed = 0
      const skipped: { plugin: string; feature: string; reason: string }[] = []
      for (const g of duplicates) {
        const { plugin, feature, source, rows } = g
        const stillCurrent = () => valid() && permitted(plugin) && sources.get(plugin) === source
        let why = reason(g)
        if (!why && source.deduplicate && stillCurrent()) {
          try {
            const result = await source.deduplicate({
              feature,
              target,
              bindings: rows.map((r) => r.binding!),
              valid: stillCurrent,
            })
            if (result.ok && result.removed === rows.length - 1) {
              removed += result.removed
              continue
            }
          } catch {
            why = '操作未确认，请重新查询'
          }
        }
        skipped.push({ plugin, feature, reason: why ?? '订阅或权限已变化，请重新查询' })
      }
      return {
        ok: !unavailable.length && !skipped.length,
        sources: groups.length,
        duplicateGroups: duplicates.length,
        removed,
        skippedCount: skipped.length,
        skipped: skipped.slice(0, 10),
        unavailable,
        message:
          '仅处理当前会话。每个合并成功的来源保留一条。遇到跳过项或读取失败请如实说明，用 subscriptions(actions=records) 复查，不要逐条退订。',
      }
    }
    const entries = groups.flatMap((g) =>
      g.rows.map((row) => ({
        group: g,
        binding: row.binding,
        ref: reference(room, g.plugin, g.feature, row.binding),
      })),
    )
    if (cancel) {
      const matches = entries.filter((e) => e.ref === wanted)
      const item = matches[0]?.group
      const binding = matches[0]?.binding
      if (matches.length !== 1 || !binding || !item.source.cancel)
        return fail('原订阅已取消、重新建立或无法唯一确认。未更改任何订阅。')
      const stillCurrent = () =>
        valid() && permitted(item.plugin) && sources.get(item.plugin) === item.source
      if (!stillCurrent()) return fail('插件已重载，请重试。')
      return item.source.cancel({
        feature: item.feature,
        target,
        binding,
        valid: stillCurrent,
      })
    }
    const cancellable = new Set(
      entries.filter((e) => e.group.source.cancel && e.ref).map((e) => e.ref),
    )
    const describe = (r: Pick<Report, 'plugin' | 'feature' | 'name' | 'ref'>) => ({
      plugin: r.plugin,
      feature: r.feature,
      name: r.name,
      ...(r.ref && cancellable.has(r.ref) ? { ref: r.ref } : {}),
    })
    const visible = new Map<string, boolean>()
    const history =
      args.mode === 'recent'
        ? reports
            .filter((r) => {
              if (r.room !== room || r.at <= Date.now() - lifetime) return false
              if (!visible.has(r.plugin)) visible.set(r.plugin, permitted(r.plugin))
              return visible.get(r.plugin)
            })
            .reverse()
        : []
    const record = (r: Report) => ({
      ...describe(r),
      messageIds: r.ids,
      at: new Date(r.at).toISOString(),
    })
    const page = Number(args.page ?? 1)
    if (!Number.isSafeInteger(page) || page < 1) return fail('页码从 1 开始。')
    const start = (page - 1) * 10
    const recent = args.mode === 'recent'
    function detail(g: (typeof groups)[number], r: Receiver) {
      return {
        mode: r.mode ?? 'all',
        memberId: r.memberId || undefined,
        paused: r.paused || undefined,
        ref: g.source.cancel ? reference(room, g.plugin, g.feature, r.binding) : undefined,
      }
    }
    const selection = args.mode === 'duplicates' ? duplicates : groups
    const total = recent ? history.length : selection.length
    const rows = recent
      ? history.slice(start, start + 10).map(record)
      : selection.slice(start, start + 10).map((g) => ({
          ...describe(g),
          source: clean(g.source.name),
          identity: g.identity,
          count: g.rows.length,
          blocked: reason(g),
          ...(g.rows.length === 1
            ? detail(g, g.rows[0])
            : { subscriptions: g.rows.map((r) => detail(g, r)) }),
        }))
    return {
      ok: true,
      quoted: quoted && permitted(quoted.plugin) ? record(quoted) : null,
      rows,
      page,
      total,
      hasMore: start + 10 < total,
      subscriptions: entries.length,
      duplicateGroups: duplicates.length,
      redundant: entries.length - groups.length,
      unavailable,
      message:
        '仅当前会话已注册的可见来源，unavailable 为读取失败的插件。hasMore 时继续翻页。只按来源 ID 判重，不能按昵称或播报次数推断。明确要求去重用 subscriptions(actions=deduplicate)，取消单项用 subscriptions(actions=cancel)。',
    }
  }
  ctx.tool?.(
    (turn: ToolContext): ToolSpec[] => {
      if (
        !turn.session?.platformTurn ||
        !turn.target ||
        !turn.selfId ||
        (!(turn.session.authority >= 4) && turn.target.type !== 'group')
      )
        return []
      const messageId = {
        type: 'string',
        description: '本轮用户发出请求的原消息 ID，不填被引用的播报 ID。',
      }
      const execute = (action: Action) => (args: Record<string, unknown>) =>
        run(turn, args, action).catch(() => {
          ctx.logger.warn('订阅记录操作未确认，请重新查询。')
          return fail('操作未确认，请重新查询订阅记录。')
        })
      return [
        {
          name: 'subscription_records',
          summary: '查本会话订阅、重复项或最近播报',
          description:
            '群主或权限 4 起汇总本会话所有插件的订阅、查重或查最近播报。每页 10 项。quoted 定位引用，ref 区分同名来源。',
          required: ['messageId'],
          properties: {
            messageId,
            mode: {
              type: 'string',
              enum: ['active', 'duplicates', 'recent'],
              description: '默认按来源列出当前订阅，duplicates 仅查重复订阅，recent 查最近播报。',
            },
            page: { type: 'integer', minimum: 1 },
          },
          execute: execute('records'),
        },
        {
          name: 'subscription_deduplicate',
          summary: '按明确要求清理重复订阅',
          description:
            '仅用户明确要求清理当前会话全部重复订阅时调用一次。按来源 ID 合并，保留一条，跳过冲突。只查重用 subscriptions(actions=records)。禁止用退订代替去重。',
          required: ['messageId'],
          properties: { messageId },
          execute: execute('deduplicate'),
        },
        {
          name: 'subscription_cancel',
          summary: '按引用或记录编号取消单个来源',
          description:
            '仅在用户明确要求停止播报时取消本会话的一个来源。引用播报只传 messageId。无引用先查 subscriptions(actions=records)，有歧义先询问。',
          required: ['messageId'],
          properties: {
            messageId,
            ref: { type: 'string', description: '未引用时必填，原样使用查询返回的 ref。' },
          },
          execute: execute('cancel'),
        },
      ]
    },
    ['subscription_records', 'subscription_cancel', 'subscription_deduplicate'],
  )
  return (
    plugin: string,
    entry: SubscriptionFeature,
    t: Address & { binding?: string },
    ids: string[],
  ) => {
    const room = key(t)
    const at = Date.now()
    reports.push({
      room,
      plugin,
      feature: entry.id,
      name: clean(entry.name),
      at,
      ids: [...new Set(ids.filter(Boolean))],
      ref: reference(room, plugin, entry.id, t.binding),
    })
    trim(at)
    store.save()
  }
}
