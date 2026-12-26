import { replyActors } from '../module/context/execution.ts'
import type { Target } from '../../types/core/target.ts'

export const reviewCategories = {
  path: '本地文件路径',
  network: '内网地址',
  credential: '凭据信息',
  keyword: '敏感内容',
  invalid: '审查规则异常',
} as const

export type ReviewCategory = keyof typeof reviewCategories

export function trustedPrivateReply(event: { target: Target; userId?: string; authority?: number }) {
  const target = event.target
  if (target?.type !== 'private') return false
  const actors = replyActors(target)
  if (actors) return actors.users.length > 0 && actors.users.every(id =>
    id === target.id && (actors.rank(id) ?? 0) >= 4)
  return event.userId === target.id && (event.authority ?? 0) >= 4
}
