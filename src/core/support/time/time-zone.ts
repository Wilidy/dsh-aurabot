export function timeZoneId(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\-/]{0,99}$/.test(value)) return ''
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone
  } catch {
    return ''
  }
}

export function processClock() {
  let previous: string | undefined
  let active = ''
  return (zone: string) => {
    const next = timeZoneId(zone)
    if (active === next) return
    if (next) {
      if (!active || process.env.TZ !== active) previous = process.env.TZ
      process.env.TZ = next
    } else if (process.env.TZ === active) {
      if (previous === undefined) delete process.env.TZ
      else process.env.TZ = previous
    }
    active = next
  }
}
