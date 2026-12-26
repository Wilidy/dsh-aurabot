import { randomUUID } from 'node:crypto'
import type {
  Ctx,
  ToolContext,
  Target,
  SubscriptionSelection,
  SubscriptionDecision,
  ToolSourceMessage,
  Session,
} from '../../../packages/sdk/aurabot.js'

export const subscriptionTargetFields = {
  messageId: { type: 'string', description: '本轮明确提出要求的原消息 ID' },
  destination: {
    type: 'string',
    enum: ['current', 'group', 'private'],
    description:
      '默认 current 本会话。用户指明群号用 group，要求发给自己私聊用 private。禁止跨平台、跨机器人或指定他人私聊。',
  },
  groupId: {
    type: 'string',
    description: '仅 group 时填原消息中的目标群号，不得用订阅来源 ID 代替。',
  },
}

export function subscriptionAudit(text: string) {
  return /去重|查重|重复(?:的)?(?:订阅|推送|播报)|(?:订阅|推送|播报).*重复/.test(
    text.replace(/\s+/g, ''),
  )
}

export async function resolveSubscriptionTarget(
  ctx: Ctx,
  turn: ToolContext,
  args: Record<string, unknown>,
): Promise<SubscriptionSelection | { ok: false; message: string }> {
  const fail = (message: string) => ({ ok: false as const, message })
  const source = turn.target
  const selfId = turn.selfId
  const messageId = String(args.messageId ?? '')
  const read = () => turn.sourceMessage?.(messageId)
  const request = read()
  if (!source || !selfId || !turn.session?.platformTurn || !messageId || !request?.userId)
    return fail('请使用本轮真实用户消息 ID。')
  if (
    ['platform', 'bot', 'botId', 'selfId', 'userId', 'target', 'channelId', 'privateId'].some(
      (key) => args[key] != null,
    )
  )
    return fail('只能使用当前机器人，私聊只能发给请求者本人。')
  const bot = ctx.bots.get(source.botId, source.platform)
  if (!bot) return fail('当前机器人已离线。')
  const matches = (account: { id: string; platform: string; selfId: string }) =>
    account?.id === source.botId &&
    account.platform === source.platform &&
    account.selfId === selfId
  const authorized = () => {
    const msg = read()
    const session = turn.session
    return !!(
      ctx.root.config.enabled &&
      !ctx.root.config.debug &&
      session?.platformTurn &&
      session.bot &&
      matches(session.bot) &&
      matches(bot) &&
      bot.status === 'online' &&
      ctx.bots.get(source.botId, source.platform) === bot &&
      msg &&
      msg.userId === request.userId &&
      msg.text === request.text &&
      Math.min(session.authority, msg.authority) >= 4
    )
  }
  if (!authorized()) return fail('权限等级不够或会话已变更，管理订阅需要权限 4 或以上。')
  if (subscriptionAudit(request.text))
    return fail(
      '请用 subscriptions(actions=records) 查询重复项，明确要求移除重复时用 subscriptions(actions=deduplicate)，不能逐项退订。',
    )
  const groupId = String(args.groupId ?? '').trim()
  const mode = args.destination ?? (groupId ? 'group' : 'current')
  if (
    typeof mode !== 'string' ||
    !['group', 'current', 'private'].includes(mode) ||
    (mode === 'group') !== !!groupId
  )
    return fail('请明确选择本会话、指定群号或本人的私聊。')
  const personal = mode === 'private' || (mode === 'current' && source.type === 'private')
  if (
    personal &&
    source.type !== 'private' &&
    !/私聊|私信|私发|单独发|发我个人|直聊|\bdm\b/i.test(request.text)
  )
    return fail('请明确要求推送到自己的私聊。')
  const target: Target = {
    platform: bot.platform,
    botId: bot.id,
    type: personal ? 'private' : groupId ? 'group' : source.type,
    id: personal ? request.userId : groupId || source.id,
  }
  const other = target.type === 'group' && (source.type !== 'group' || target.id !== source.id)
  if (other) {
    const text = request.text.replace(
      /(?:https?:\/\/|(?:www\.)?steamcommunity\.com\/|space\.bilibili\.com\/)[^\s，。！？；、]+/gi,
      ' ',
    )
    if (!/^[-\w]{1,128}$/.test(groupId) || !text.split(/[^\w-]+/).includes(groupId))
      return fail('请在本轮请求中明确写出目标群 ID。')
  }
  const valid = () =>
    authorized() &&
    ctx.accessOf({
      bot,
      type: target.type,
      channelId: target.id,
      userId: personal ? request.userId : '',
      authority: 1,
    }) === 'whitelisted'
  if (!valid()) return fail('目标不在当前机器人的白名单内或已被禁用。')
  if (other) {
    if (!bot.getChannel || bot.supportsApi?.('getChannel') === false)
      return fail('当前机器人无法核对其他群，请在目标群里直接操作。')
    try {
      const channel = await bot.getChannel(groupId, 'group')
      if (!channel || channel.type === 'direct' || String(channel.id) !== groupId)
        return fail('当前机器人找不到这个群。')
    } catch {
      return fail('当前机器人无法确认目标群，请核对群号和加群状态。')
    }
  }
  if (!valid()) return fail('权限、白名单或机器人已变更。')
  const label = personal ? '你的私聊' : (target.type === 'channel' ? '频道 ' : '群 ') + target.id
  return { ok: true as const, target, selfId, request, valid, label }
}

function scopeOf(room: Target, selfId: string, userId: string) {
  return JSON.stringify([room.platform, room.botId, selfId, room.type, room.id, userId])
}

export function subscriptionReply(ctx: Ctx, session: Session) {
  if (!session.target || !session.userId || !(session.authority >= 4)) return false
  const pending = questions
    .get(ctx)
    ?.get(scopeOf(session.target, session.bot.selfId, session.userId))
  if (!pending || pending.promptUntil <= Date.now() || session.messageId === pending.args.messageId)
    return false
  pending.promptUntil = 0
  return true
}

export function subscriptionStrategyFields(ctx: Ctx, turn: ToolContext) {
  const user = turn.session?.userId
  const pending =
    user && turn.target && turn.selfId
      ? questions.get(ctx)?.get(scopeOf(turn.target, turn.selfId, user))
      : undefined
  const hint =
    pending && pending.expires > Date.now()
      ? ' 当前用户有待确认的订阅，仅当新消息明确回答刚才的策略问题时，传确认码 ' +
        pending.token +
        '。'
      : ''
  return {
    strategy: {
      type: 'string',
      enum: ['all', 'one', 'replace'],
      description:
        '同一来源多个目标时必须由用户明确选择。all 全部推送，one 每次随机一处，replace 移除该来源原有目标、仅保留本次指定范围。仅在用户明确指定时填写。未明确时省略，按返回的问题询问，不可自行选择或同轮重试。',
    },
    confirmation: {
      type: 'string',
      description:
        '用户回答上次策略问题时填此前返回的确认码，并传新回答的 messageId 和 strategy，无需重填原订阅参数。不要向用户展示确认码。' +
        hint,
    },
  }
}

type Pending = {
  promptUntil: number
  token: string
  expires: number
  args: Record<string, unknown>
  request: ToolSourceMessage
  snapshot: string
}
const questions = new WeakMap<Ctx, Map<string, Pending>>()
class Question extends Error {
  readonly snapshot: string
  constructor(snapshot: string, label: string) {
    super(
      label +
        '涉及多个推送目标。尚未修改。请先询问用户：要全部推送、每次随机选一个，还是只改到本次指定的目标？等用户回答后再调用本工具。',
    )
    this.snapshot = snapshot
  }
}
export async function subscriptionChange<T>(
  ctx: Ctx,
  turn: ToolContext,
  args: Record<string, unknown>,
  apply: (
    turn: ToolContext,
    args: Record<string, unknown>,
    decide: SubscriptionDecision,
  ) => Promise<T>,
) {
  const msgId = String(args.messageId ?? '')
  const msg = turn.sourceMessage?.(msgId)
  const room = turn.target
  const fail = (message: string) => ({ ok: false as const, message })
  if (
    !room ||
    !msg?.userId ||
    !turn.session?.platformTurn ||
    !turn.selfId ||
    !(Math.min(turn.session.authority, msg.authority) >= 4)
  )
    return fail('权限等级不够或请求失效，请使用本轮权限 4 或以上用户的真实消息。')
  const scope = scopeOf(room, turn.selfId, msg.userId)
  const pending = questions.get(ctx) ?? new Map<string, Pending>()
  questions.set(ctx, pending)
  for (const [k, q] of pending) if (q.expires <= Date.now()) pending.delete(k)
  const prior = pending.get(scope)
  const strategy = args.strategy
  if (strategy !== undefined && strategy !== 'all' && strategy !== 'one' && strategy !== 'replace')
    return fail('推送策略无效，未修改。')
  let current = turn
  let input = args
  const confirming = args.confirmation !== undefined
  if (confirming) {
    if (!prior || !strategy || prior.token !== args.confirmation || msgId === prior.args.messageId)
      return fail('确认已失效或不属于本次请求，请重新提出订阅。')
    pending.delete(scope)
    input = { ...prior.args, strategy, messageId: msgId }
    current = {
      ...turn,
      get session() {
        return turn.session
      },
      selfId: turn.selfId,
      target: room,
      sourceMessage(id) {
        const live = turn.sourceMessage?.(id)
        if (id !== msgId || !live || live.text !== msg.text || live.userId !== msg.userId) return
        return { ...prior.request, authority: Math.min(prior.request.authority, live.authority) }
      },
    }
  } else if (prior?.args.messageId === msgId && strategy) {
    return fail('请等待用户回答上一条策略问题，不得替用户决定。')
  }
  const decide: SubscriptionDecision = (label, snapshot, multiple) => {
    if ((confirming && prior?.snapshot !== snapshot) || (multiple && !strategy))
      throw new Question(snapshot, label)
    return strategy === 'one' || strategy === 'all' || strategy === 'replace' ? strategy : undefined
  }
  try {
    const result = await apply(current, input, decide)
    if (!confirming && pending.get(scope) === prior) pending.delete(scope)
    return result
  } catch (e) {
    if (!(e instanceof Question)) throw e
    const token = randomUUID().slice(0, 12)
    if (pending.size >= 256) pending.delete(pending.keys().next().value!)
    pending.set(scope, {
      token,
      promptUntil: Date.now() + 120000,
      expires: Date.now() + 600000,
      snapshot: e.snapshot,
      args: { ...input, strategy: undefined },
      request: confirming ? prior!.request : { ...msg },
    })
    return { ...fail(e.message), needsStrategy: true, confirmation: token }
  }
}
