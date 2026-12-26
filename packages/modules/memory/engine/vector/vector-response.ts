export const validVector = (v, dims) =>
  Array.isArray(v) &&
  v.length > 0 &&
  (!dims || v.length === dims) &&
  v.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
  v.some((n) => n !== 0)

export function parseHeaders(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ...raw }
  const out: Record<string, any> = {}
  for (const line of String(raw || '').split(/\r?\n/)) {
    const s = line.trim()
    if (!s || s.startsWith('#')) continue
    const i = s.indexOf(':')
    if (i <= 0) continue
    const k = s.slice(0, i).trim()
    const v = s.slice(i + 1).trim()
    if (k && v) out[k] = v
  }
  return out
}

export function toVector(v) {
  if (Array.isArray(v)) return v
  if (typeof v !== 'string' || !v) return v
  try {
    const bytes = Uint8Array.from(Buffer.from(v, 'base64'))
    return Array.from(new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 4)))
  } catch (error) {
    return v
  }
}

export function failureMessage(error, c, texts) {
  if (Number.isInteger(error?.httpStatus)) return error.message
  let message = String(error?.message || error || '请求失败')
  const code = error?.cause?.code || error?.code
  if (typeof code === 'string' && !message.includes(code)) message += ` (${code})`
  const headerValues = Object.values(c.headers).map(String)
  const credentials = headerValues.flatMap((value) => [
    value,
    value.replace(/^(?:Bearer|Basic)\s+/i, ''),
  ])
  const privateValues = [
    c.apiKey,
    ...credentials,
    ...texts.map((text) => String(text || '')),
  ].filter(Boolean)
  for (const value of privateValues.sort((a, b) => b.length - a.length)) {
    for (const variant of new Set([
      value,
      JSON.stringify(value).slice(1, -1),
      encodeURIComponent(value.toWellFormed()),
    ])) {
      message = message.replaceAll(variant, '[已隐藏]')
    }
  }

  message = message.replace(/https?:\/\/[^\s<>"']+/gi, '[地址已隐藏]')
  return message.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 500)
}
