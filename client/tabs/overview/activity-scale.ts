export function activityWindow<T extends { received?: number; sent?: number; dau?: number }>(hours: T[]) {
  const first = hours.findIndex(row => row.received > 0 || row.sent > 0 || row.dau > 0)
  const samples = first < 0 ? [] : hours.slice(first)
  const last = samples.length - 1
  const count = Math.min(5, samples.length)
  const labels = Array.from({ length: count }, (_, i) => Math.round(i * last / Math.max(1, count - 1)))
  const x = (index: number) => last > 0 ? index * 600 / last : 300
  return { samples, labels, x }
}

export function activityScale(samples: number[]) {
  const values = samples.filter(Number.isFinite)
  const low = values.length ? Math.min(...values) : 0
  const high = values.length ? Math.max(...values) : 0
  const range = Math.max(1, high - low)
  const unit = 10 ** Math.floor(Math.log10(range / 4))
  const step = Math.max(1, [1, 2, 2.5, 5, 10].map(n => n * unit)
    .find(n => Number.isInteger(n) && n >= range / 4) ?? 1)
  const min = Math.max(0, Math.floor(low / step) * step - (low === high ? step : 0))
  const max = Math.max(min + step, Math.ceil(high / step) * step)
  return { min, max, step, ticks: (max - min) / step }
}
