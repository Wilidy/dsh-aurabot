import { sandboxAdapterId } from '../../../src/core/bot/sandbox.ts'

interface Account { id: string; platform: string; selfId?: string; nickname?: string; instanceId?: string }

export function resetTargets(rows: Account[]) {
  const accounts = new Map<string, Account>()
  for (const row of rows) {
    if (!row.id || !row.platform || row.platform === 'sandbox' || row.instanceId === sandboxAdapterId) continue
    accounts.set(JSON.stringify([row.platform, row.id]), row)
  }
  return [...accounts.values()]
}

export function resetAccount({ id, platform, selfId }: Account, post) {
  return post('/sessions/reset', { platform, botId: id, selfId: selfId || '', resetUsage: true })
}

export async function resetAccounts(rows: Account[], post) {
  const failed: string[] = []
  let done = 0
  for (const row of resetTargets(rows)) {
    try {
      const result = await resetAccount(row, post)
      if (!result.ok) throw Error(result.message || '归档失败')
      done++
    } catch (error) {
      failed.push(`${row.nickname || row.id}（${row.platform}）${error.message}`)
    }
  }
  return { done, failed }
}
