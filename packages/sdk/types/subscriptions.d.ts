import type { Target, ElementSource } from './platform.js'
import type { Session } from './session.js'
import type { ToolContext } from './commands.js'
import type { Ctx } from './context.js'

export interface SubscriptionSelection {
  ok: true
  target: Target
  selfId: string
  request: import('./commands.js').ToolSourceMessage
  valid(): boolean
  label: string
}
export declare const subscriptionTargetFields: Record<
  'messageId' | 'destination' | 'groupId',
  Record<string, unknown>
>
export declare function resolveSubscriptionTarget(
  ctx: Ctx,
  turn: ToolContext,
  args: Record<string, unknown>,
): Promise<SubscriptionSelection | { ok: false; message: string }>

export type SubscriptionDecision = (
  label: string,
  snapshot: string,
  multiple: boolean,
) => 'one' | 'all' | 'replace' | undefined
export declare function subscriptionReply(ctx: Ctx, session: Session): boolean
export declare function subscriptionStrategyFields(
  ctx: Ctx,
  turn: ToolContext,
): Record<'strategy' | 'confirmation', Record<string, unknown>>
export declare function subscriptionChange<T>(
  ctx: Ctx,
  turn: ToolContext,
  args: Record<string, unknown>,
  apply: (
    turn: ToolContext,
    args: Record<string, unknown>,
    decide: SubscriptionDecision,
  ) => Promise<T>,
): Promise<T | { ok: false; message: string; needsStrategy?: boolean; confirmation?: string }>
export interface SubscriptionFeature {
  id: string
  identity?: string
  name: string
  description?: string
}
export interface SubscriptionSubject extends SubscriptionFeature {
  origins: Array<
    Target & { selfId: string; binding?: string; mode?: 'one' | 'all'; memberId?: string }
  >
}
export interface SubscriptionCancellation {
  feature: string
  target: Target & { selfId: string }
  binding: string
  valid(): boolean
}
export interface SubscriptionDeduplication extends Omit<SubscriptionCancellation, 'binding'> {
  bindings: string[]
}
export interface SubscriptionSource {
  deduplicate?(request: SubscriptionDeduplication): Promise<{ ok: boolean; removed: number }>
  cancel?(request: SubscriptionCancellation): Promise<{ ok: boolean; message: string }>
  name: string
  emptyHint?: string
  features:
    | SubscriptionFeature[]
    | ((id?: string) => SubscriptionSubject[] | Promise<SubscriptionSubject[]>)
  origins?(): Promise<SubscriptionSubject['origins']> | SubscriptionSubject['origins']
}
export interface SubscriptionNotice {
  distribution?: { event: string; candidates: string[] }
  key: string
  feature: string
  source: Target & { selfId: string }
  content: ElementSource
  expiresAt?: number
}
export interface SubscriptionDelivery {
  ok: boolean
  receipts: { target: Target & { selfId: string }; ids: string[] }[]
}
export interface SubscriptionDispatcher {
  register(plugin: string, source: SubscriptionSource): () => void
  configured(plugin: string, feature: string): boolean | undefined
  publish(
    plugin: string,
    notice: SubscriptionNotice,
    signal?: AbortSignal,
  ): Promise<SubscriptionDelivery>
}
