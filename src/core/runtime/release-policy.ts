export function betaParts(tag: string) {
  const match = /^v2\.(0|[1-9]\d*)\.(0|[1-9]\d*)-beta\.(0|[1-9]\d*)$/i.exec(tag)
  return match ? match.slice(1).map(BigInt) : null
}

export function v2ReleaseKind(tag: string) {
  if (/^v2\.\d+\.\d+$/.test(tag)) return 'stable'
  if (/^v2\.\d+\.\d+-candy(?:\.\d+)?$/i.test(tag)) return 'candy'
  if (/^v2\.(0|[1-9]\d*)\.(0|[1-9]\d*)-canvas\.(0|[1-9]\d*)$/.test(tag)) return 'canvas'
  if (/^v2\.(0|[1-9]\d*)\.(0|[1-9]\d*)-dive\.(0|[1-9]\d*)$/.test(tag)) return 'dive'
  const next = /^v2\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-(e[a-z]{0,30})\.(?:0|[1-9]\d*)$/.exec(tag)
  if (next) return next[1]
  return betaParts(tag) ? 'beta' : 'preview'
}

export function isStableV2Tag(tag: string) {
  const kind = v2ReleaseKind(tag)
  return kind === 'stable' || kind === 'candy'
}

export function usesCanvasLayout(version: string) {
  const kind = v2ReleaseKind('v' + version)
  return kind === 'canvas' || kind === 'dive' || kind.startsWith('e')
}

export function sameFrameworkChannel(current: string, target: string) {
  const source = v2ReleaseKind('v' + current)
  const destination = v2ReleaseKind('v' + target)
  if (usesCanvasLayout(current) || source === 'beta') return destination !== 'preview'
  return !usesCanvasLayout(target) && !/-(?:canvas|dive|e[a-z]*)(?:\.|$)/i.test(target)
}

export function compareVersions(a: string, b: string) {
  const parts = (v: string) =>
    String(v ?? '')
      .split('+', 1)[0]
      .match(/^(\d+)\.(\d+)\.(\d+)(?:-(.*))?$/)
  const left = parts(a),
    right = parts(b)
  if (!left || !right) return 0
  for (let i = 1; i <= 3; i++) {
    const diff = Number(left[i]) - Number(right[i])
    if (diff) return diff
  }
  if (!left[4] || !right[4]) return Number(!left[4]) - Number(!right[4])
  const x = left[4].split('.'),
    y = right[4].split('.')
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue
    const xn = /^\d+$/.test(x[i]),
      yn = /^\d+$/.test(y[i])
    if (xn && yn) return Number(x[i]) - Number(y[i])
    if (xn !== yn) return xn ? -1 : 1
    return x[i] < y[i] ? -1 : 1
  }
  return x.length - y.length
}
