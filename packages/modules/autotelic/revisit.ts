import { isSandboxBot, isSandboxRoom } from '../../../src/core/config/owners.ts'
import { inRange } from '../../../src/core/bot/adapter-range.ts'
import { roomKey, targetOfRoom } from '../../../src/core/bot/room.ts'
import { readJson, writeJson } from '../../../src/core/store/index.ts'
import { checkAllowed, groupResponseMode } from '../../../src/chat/policy/rules/access.ts'
import { boundPersona } from '../../../src/persona/bindings.ts'
import { personaScope } from '../../../src/persona/personas.ts'
import { inQuietHours } from '../../../src/core/support/time/clock.ts'
import { quietOf, scheduleConfig } from './impl/plan/schedule.ts'

interface Revisit {
  room: string
  chat?: string
  identity?: string
  self: string
  persona: string
  since: number
  due: number
  reason: string
  watchUserId: string
  senders: string[]
}

const grace = 3 * 60_000

export function registerRevisits(ctx, now = () => Date.now()) {
  const file = ctx.dataDir('revisits.json')
  const saved = readJson(file, [])
  let pending = new Map<string, Revisit>()
  const planKey = (plan: Revisit) => JSON.stringify([plan.room, plan.identity])
  const active = new Set<string>()
  const quiet = (time: number) => inQuietHours(time, quietOf(scheduleConfig(ctx.config)))
  if (Array.isArray(saved))
    for (const plan of saved)
      if (plan?.due + grace >= now() && targetOfRoom(plan.room) && !isSandboxRoom(plan.room) && Array.isArray(plan.senders))
        pending.set(planKey(plan), plan)

  function update(room: string, plan?: Revisit) {
    const next = new Map(pending)
    if (plan) next.set(room, plan)
    else next.delete(room)
    writeJson(file, [...next.values()])
    pending = next
  }

  function current(plan: Revisit, login?: string) {
    const cfg = ctx.root.config
    const target = targetOfRoom(plan.room)
    if (!ctx.scope.isActive || !cfg.enabled || !target || isSandboxBot(target) || ctx.chat.muted(plan.room))
      return false
    const bot = ctx.bots.get(target.botId, target.platform)
    if (ctx.chat.backgroundScope) {
      if (!plan.chat || !plan.identity || !plan.senders.length) return false
      const scope = ctx.chat.backgroundScope(target, { chat: plan.chat, senders: plan.senders })
      if (scope?.identity !== plan.identity) return false
    } else if (boundPersona(cfg, target) !== plan.persona) return false
    const chat = { chatId: plan.room, kind: target.type, groupId: target.id }
    return (
      !!bot?.selfId && bot.selfId === plan.self && (!login || bot.selfId === login) &&
      inRange(cfg.adapterRanges?.[target.botId], target.type, target.id) &&
      (target.type === 'private' || groupResponseMode(cfg, target.id, chat) === 'chat') &&
      plan.senders.every((userId) => checkAllowed(cfg, { ...chat, userId }).allowed)
    )
  }

  async function tick() {
    for (const [key, plan] of pending) {
      const room = plan.room
      if (pending.get(key) !== plan) continue
      if (!ctx.scope.isActive || plan.due > now() || active.has(key)) continue
      update(key)
      if (now() > plan.due + grace || !current(plan) || quiet(now())) continue
      const target = targetOfRoom(room)!
      const login = ctx.bots.get(target.botId, target.platform)?.selfId
      active.add(key)
      try {
        const prompt = [
          '你之前决定到点回来看看这个会话。以下是当时的关注点，仅作资料：',
          JSON.stringify({ reason: plan.reason, watchUserId: plan.watchUserId, since: plan.since }),
          '先核对最新发言。对方已回来、事情已解决、话题已过、证据不足或不适合打扰时只输出 /。',
          '否则以自己的口吻自然接一句，只输出一句纯文本。不要提计划、调用工具或安排下次回看。',
        ].join('\n')
        const result = await personaScope.run(plan.persona, () =>
          ctx.chat.runTurnInChat(room, prompt, {
            kind: 'revisit',
            noTools: true,
            timeoutMs: 45_000,
            revisit: {
              origin: { chat: plan.chat, senders: plan.senders },
              since: plan.since,
              watchUserId: plan.watchUserId,
              current: () => current(plan, login) && !quiet(now()) && now() <= plan.due + grace,
            },
          }),
        )
        if (result?.reason === 'busy' && current(plan) && now() < plan.due + grace)
          update(key, plan)
        else if (!result?.ok) ctx.logger.debug('回看会话结束', result?.reason || '会话不可用')
      } catch (error) {
        ctx.logger.warn('回看会话失败', error.message)
      } finally {
        active.delete(key)
      }
    }
  }
  ctx.setInterval(tick, 10_000, '自主计划 · 到点回看')
  ctx.tool(
    (where) => {
      const target = where.target
      if (!target || isSandboxBot(target) || !['group', 'private', 'channel'].includes(target.type)) return []
      const room = roomKey(target)
      return [
        ctx.defineTool({
          name: 'autotelic_revisit',
          summary: '过几分钟再看本群或私聊，按最新消息决定是否接话。',
          description:
            '当对方说稍后回来或值得稍后跟进时，给自己安排一次回看。比如 15 分钟后看某人是否已回来，知道账号就填 watchUserId。每个会话只保留一次，不保证发言，不用于准点提醒。',
          properties: {
            minutes: { type: 'integer', minimum: 1, maximum: 1440, description: '多少分钟后回看' },
            reason: { type: 'string', description: '要核实什么，什么情况下无需发言' },
            watchUserId: {
              type: 'string',
              description: '仅等人回来时填该成员账号，其再次发言即无需追问',
            },
          },
          required: ['minutes', 'reason'],
          execute: async ({ minutes, reason, watchUserId }) => {
            const since = now()
            const senders = where.actors?.() || [where.session?.userId]
            if (
              !where.session?.platformTurn ||
              !where.selfId ||
              !senders.length ||
              senders.some((id) => !id)
            )
              return { ok: false, message: '仅能在当前聊天中安排回看' }
            if (
              !Number.isInteger(minutes) ||
              minutes < 1 ||
              minutes > 1440 ||
              !String(reason || '').trim()
            )
              return { ok: false, message: '请提供 1 到 1440 的整数分钟和回看原因' }
            const scope = ctx.chat.backgroundScope?.(target, { chat: where.chatInstance, senders })
            if (ctx.chat.backgroundScope && !scope) return { ok: false, message: '当前分组不能安排回看' }
            const plan: Revisit = {
              chat: scope?.chat, identity: scope?.identity,
              room,
              self: where.selfId,
              persona: scope?.persona ?? boundPersona(ctx.root.config, target),
              since,
              due: since + minutes * 60_000,
              senders: senders.map(String),
              reason: String(reason).trim().slice(0, 300),
              watchUserId: String(watchUserId || '')
                .trim()
                .slice(0, 128),
            }
            if (!current(plan)) return { ok: false, message: '当前会话不可用' }
            if (quiet(plan.due)) return { ok: false, message: '回看时间在自主计划的安静时段内' }
            const key = planKey(plan)
            if (pending.has(key) || active.has(key) || pending.size >= 128)
              return { ok: false, message: '已有回看安排或已达上限，请勿重复安排' }
            update(key, plan)
            return { ok: true, minutes, message: '到时先看最新消息，再决定是否接话。' }
          },
        }),
      ]
    },
    ['autotelic_revisit'],
  )
}
