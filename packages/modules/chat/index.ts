import { registerTyping } from './media/typing.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'

export { Config } from './config.ts'
export { withChatSettings } from './context/settings.ts'
export { createHub } from './hub.ts'

export const reusable = true
export const scoped = true
export const name = '对话引擎'
export const usage = '控制上下文、多轮回复、工具调用和群聊接话。关闭全部聊天配置后，仅在私聊或群内直接提及时进行单次问答。'
export const version = '2.0.0'
export const description = '每份聊天配置独立处理通过所在分组过滤器的消息'

export type { RoomTimeline } from '../../../src/types/plugin/services.ts'

export function apply(ctx: PluginContext) {
  const typing = registerTyping(ctx, ctx.instanceId === 'chat')
  ctx.tool?.((where: any) => where.chatUtilities || [], ['task_collaborate', 'task_inquire', 'media'])
  ctx.prompt.section('reply',
    '聊天中可能收到补充、纠正和撤回。按最新意思一起回答，未发送的旧草稿不算已回复。撤回的原文和图片仅供理解上下文，默认不提及撤回或原内容，不引用原消息、不继续执行原请求。已有更正就回应新内容，没有新内容可以沉默。已完成的操作不要重复。主动插话若已过时就保持沉默。'
  )
  return { typing }
}
