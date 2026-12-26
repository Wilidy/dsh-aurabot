import { fencedParts, fenceRanges } from './code-fences.ts'

export function stripGlimpses(text: string) {
  return fencedParts(text).map(({ code, value }) => code ? value : value.replace(/<glimpse\b[^<>]*\/?>/gi, '')).join('')
}

export function parseGlimpse(raw: string) {
  const end = raw.lastIndexOf('</message>')
  if (end < 0 || fenceRanges(raw).some(range => range.start <= end && end < range.end)) return
  const tail = raw.slice(end + 10).replace(/(?:⟦\/REPLY⟧|<(?:mood|affinity|await-reply|end-dialogue)\b[^<>]*\/>)/gi, '').trim()
  const match = /^<glimpse\s+kind="(friend|topic)"\s+text="([^"<>\r\n]{1,80})"\s*\/>$/u.exec(tail)
  const text = match?.[2].trim()
  if (!match || !text || /密码|口令|验证码|密钥|秘钥|令牌|身份证|银行卡|手机号|https?:|token|api.?key|secret|password|bearer|cookie|sk-|[\w-]{24,}|\d{6,}/i.test(text)) return
  return { kind: match[1], text }
}
