import { AsyncLocalStorage } from 'node:async_hooks'
import type { Target } from '../../../types/core/target.ts'
import type { ModuleRecord } from '../loader.ts'

const execution = new AsyncLocalStorage<{ owner: ModuleRecord; caller?: ModuleRecord } | undefined>()
const rendering = new AsyncLocalStorage<boolean>()
const target = new AsyncLocalStorage<Record<string, unknown>>()

export function withRenderTarget<T>(session: any, fn: () => T): T {
  if (!session?.target || !session.bot) return fn()
  const { platform, botId, type, id } = session.target
  if (platform !== session.bot.platform || botId !== session.bot.id) return fn()
  return target.run({
    target: { platform, botId, type, id }, platform, botId, type,
    channelId: session.channelId, guildId: session.guildId, isPrivate: type === 'private',
    selfId: session.bot.selfId, userId: session.userId, authority: session.authority,
  }, fn)
}

export const renderTarget = () => target.getStore()

const replies = new AsyncLocalStorage<{
  target: Target
  guildId?: string
  users: string[]
  rank: (user: string) => number | undefined
}>()
export function withReplyActors<T>(target: Target, users: string[],
  rank: (user: string) => number | undefined, fn: () => T, guildId?: string): T {
  return replies.run({ target, guildId, users: [...users], rank }, fn)
}
export function replyActors(target?: Target) {
  const reply = replies.getStore()
  const room = reply?.target
  if (room && target && room.platform === target.platform && room.botId === target.botId &&
      room.type === target.type && room.id === target.id) return reply
}

export const pluginExecution = () => execution.getStore()?.owner

export function executingPlugin() {
  const record = execution.getStore()?.owner
  if (record?.stopped) throw Error('插件已停止：' + record.key)
  return record
}

export function runPlugin<T>(record: ModuleRecord | undefined, fn: () => T): T {
  if (record?.stopped) throw Error('插件已停止：' + record.key)
  return execution.run(record ? { owner: record } : undefined, fn)
}

export function runService<T>(owner: ModuleRecord, fn: () => T): T {
  const caller = renderingCaller()
  return execution.run({ owner, caller }, fn)
}

export function renderingCaller() {
  const owner = executingPlugin()
  const caller = execution.getStore()?.caller
  if (caller?.stopped) throw Error('插件已停止：' + caller.key)
  return caller ?? owner
}

export function renderContent<T>(fn: () => T) {
  if (rendering.getStore()) throw Error('渲染器不能递归发起渲染')
  return rendering.run(true, fn)
}

export function assertSendable() {
  if (rendering.getStore()) throw Error('渲染器只能返回消息内容，不能发送消息')
  executingPlugin()
}
