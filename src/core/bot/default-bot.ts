// 没指定机器人时用哪一个：在线的真实账号优先，其次是任意真实账号，再退到主人绑定的账号。
// 同一档里先按主人绑定的顺序，再按平台和实例名排序，不随连接先后变化。
export function stableDefaultBot(
  bots: Array<Record<string, any>> = [],
  owners: Array<Record<string, any>> = [],
): { platform: string; botId: string } | undefined {
  const list = bots.filter((b) => b?.platform && b?.id)
  const bound = owners.filter((o) => o?.platform && o?.botId)
  const ownerRank = (b) => {
    const index = bound.findIndex((o) => o.platform === b.platform && o.botId === b.id)
    return index < 0 ? bound.length : index
  }
  const pick = (rows) =>
    [...rows].sort(
      (a, b) =>
        ownerRank(a) - ownerRank(b) ||
        String(a.platform).localeCompare(String(b.platform)) ||
        String(a.id).localeCompare(String(b.id)),
    )[0]
  const real = list.filter((b) => b.platform !== 'sandbox')
  const primary =
    pick(real.filter((b) => b.status === undefined || b.status === 'online')) || pick(real)
  if (primary) return { platform: primary.platform, botId: primary.id }
  if (bound[0]) return { platform: bound[0].platform, botId: bound[0].botId }
  const fallback = pick(list)
  return fallback ? { platform: fallback.platform, botId: fallback.id } : undefined
}
