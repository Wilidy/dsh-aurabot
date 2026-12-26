import type { ElementSource } from '../../../types/core/element.ts'
import { acknowledged } from '../../bot/send-events.ts'
import type { BotsAccessor } from '../../../types/adapter/bot.ts'
import type { BroadcastResult, PluginContext, ModuleSendOptions } from '../../../types/plugin/ctx.ts'
import type { Target } from '../../../types/core/target.ts'

export const FILTERED_SESSION_EVENTS = new Set(['message', 'message-created', 'adapter/message'])

export function nativeEvent(event: string) {
  return (
    event === 'ready' ||
    event === 'fork' ||
    event.startsWith('internal/') ||
    event.startsWith('command/') ||
    event.startsWith('http/') ||
    ['command-added', 'command-updated', 'command-removed', 'command-error'].includes(event)
  )
}

export function filterSession(session: any) {
  if (!session || typeof session !== 'object') return session
  if (
    session.platform !== undefined &&
    session.selfId !== undefined &&
    session.isDirect !== undefined
  )
    return session
  return new Proxy(session, {
    get(target, key, receiver) {
      if (key === 'platform') return target.platform ?? target.bot?.platform
      if (key === 'selfId') return target.selfId ?? target.bot?.selfId
      if (key === 'isDirect') return target.isDirect ?? target.type === 'private'
      if (key === 'guildId')
        return target.guildId ?? (target.type === 'group' ? target.channelId : undefined)
      return Reflect.get(target, key, receiver)
    },
  })
}

export function sessionOfEvent(value: any) {
  if (!value || typeof value !== 'object') return null
  const session = value.session ?? value
  return typeof session.type === 'string' || session.bot || session.platform
    ? filterSession(session)
    : null
}

export async function broadcast(
  send: (target: Target, content: ElementSource, options?: ModuleSendOptions) => Promise<unknown>,
  targets: Target[],
  content: ElementSource,
  options: { timeoutMs?: number } = {},
  assertActive?: () => void,
): Promise<BroadcastResult[]> {
  const results: BroadcastResult[] = []
  for (const target of Array.isArray(targets) ? targets : []) {
    assertActive?.()
    try {
      const receipt = await send(target, content, options)
      if (!acknowledged(receipt)) throw Error('消息未投递')
      results.push({ target, ok: true })
    } catch (error) {
      results.push({ target, ok: false, error: messageOf(error) })
    }
  }
  return results
}

export async function assignedBroadcast(
  bots: BotsAccessor,
  database: PluginContext['database'],
  wanted: Set<string> | undefined,
  content: ElementSource,
  forced = false,
) {
  const rows: {
    id: string
    platform: string
    kind: string
    botId: string
    assignee: string
    flag: number
  }[] = await database.get('channel', {})
  return (
    await Promise.all(
      bots.map((bot) => {
        const channels = rows.filter(
          (row) =>
            row.kind !== 'private' &&
            row.platform === bot.platform &&
            row.botId === bot.id &&
            row.assignee === bot.selfId &&
            (forced || !(row.flag & 4)) &&
            (!wanted || wanted.has(row.platform + ':' + row.id)),
        )
        return bot.broadcast([...new Set(channels.map((row) => row.id))], content)
      }),
    )
  ).flat()
}

function messageOf(error: unknown): string {
  return String((error as { message?: string })?.message ?? error).slice(0, 300)
}
