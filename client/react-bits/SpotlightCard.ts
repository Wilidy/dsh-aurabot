function falloff(softness: number) {
  const soft = Math.max(0, Math.min(softness, 1))
  const core = (1 - soft) ** 1.5 * .85
  const stop = (alpha: number, at: number) =>
    `color-mix(in srgb, var(--ab-light-color) ${(alpha * 100).toFixed(2)}%, transparent) ${(at * 100).toFixed(2)}%`
  const stops = [stop(1, 0)]
  for (let i = 0; i <= 14; i++) {
    const t = core + (1 - core) * i / 14
    const g = (t - core) / (1 - core)
    const smooth = 1 - g * g * (3 - 2 * g)
    const glow = Math.exp(-4.6 * g * g) * (1 - g ** 6)
    stops.push(stop(smooth + (glow - smooth) * soft, t))
  }
  return stops.join(', ')
}

export const spotlight = `radial-gradient(closest-side, ${falloff(.72)})`
