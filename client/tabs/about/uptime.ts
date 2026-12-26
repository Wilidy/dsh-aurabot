export function uptimeParts(start: number, now: number) {
  if (!start || !Number.isFinite(start)) return null
  const origin = new Date(start)
  const end = new Date(Math.max(start, now))
  const monthStart = (offset: number) => {
    const cursor = new Date(start)
    cursor.setUTCMonth(origin.getUTCMonth() + offset + 1, 0)
    cursor.setUTCDate(Math.min(origin.getUTCDate(), cursor.getUTCDate()))
    return cursor.getTime()
  }
  let months = (end.getUTCFullYear() - origin.getUTCFullYear()) * 12 + end.getUTCMonth() - origin.getUTCMonth()
  if (monthStart(months) > end.getTime()) months--
  const seconds = Math.floor((end.getTime() - monthStart(months)) / 1000)
  const days = Math.floor(seconds / 86400)
  const years = Math.floor(months / 12)
  const elapsed = [years && years + ' 年', months % 12 && (months % 12) + ' 个月', days && days + ' 天'].filter(Boolean).join(' ')
  const clock = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
  return { elapsed, clock }
}
