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
