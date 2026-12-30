// Older running hosts already expose /memories but know nothing about the sheet's
// account token or optimistic revisions. Never emulate its writes using old routes.
export const memoryUpgradeHint = '记忆服务还未加载表格接口。请更新 AuraBot 并完整重启 DSH，然后重试。'
export async function readLongTerm(get, filter, size: number, active = () => true) {
  const page = { offset: String(filter.offset), limit: String(size) }
  const result = await get('/memory/long-term?' + new URLSearchParams({ ...filter, ...page }))
  if (result?.moduleOff !== true || !active()) return result
  if (filter.persona || filter.kind !== 'all' || filter.similar === '1')
    return { ok: false, message: memoryUpgradeHint }
  const old = await get('/memories?' + new URLSearchParams({ q: filter.q || '', ...page }))
  if (!old?.ok || !Array.isArray(old.items)) return old?.moduleOff
    ? { ok: false, message: '记忆服务未运行，请检查记忆插件是否已启用，或完整重启 DSH 后重试。' }
    : { ok: false, message: old?.message || '没有读到记忆' }
  return { ok: true, readOnly: true, items: old.items, total: old.total ?? old.items.length }
}
