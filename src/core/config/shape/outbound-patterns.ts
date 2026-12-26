const v1CredentialPattern = String.raw`\b(?:sk-[\w-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b`

const v2CredentialPattern = String.raw`\b(?:sk-(?:apikey|[\w-]{16,})|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b`

const credentialPattern = String.raw`\b(?:(?:sk|ab|kg)(?:[-_][\w-]{4,}|(?=[a-z\d]*\d)[a-z\d]{12,})|api[ _-]?key[-_][\w-]{4,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b`

const windowsPathPattern = String.raw`\b[A-Z]:[\\/][^\s<>|]+|file:\/\/|\\\\[\w.-]+\\[^\s<>|]+`
const previousUnixPathPattern = String.raw`(?<![a-z0-9./_-])\/(?:Users|home|root|etc|var|tmp|opt|mnt|srv|private|Volumes|usr|run)\/[^\s<>]+`
const unixPathPattern =
  previousUnixPathPattern +
  String.raw`|(?<![\w./:%-])/(?!/)(?:[\p{L}\p{N}_.-]+/[\p{L}\p{N}_.-]+|[\p{L}\p{N}_-]+\.[\p{L}\p{N}_-]+|(?:home|etc|var|usr|tmp|root|Users|Volumes|mnt|opt)(?![\w.-]))`
const internalAddressPattern = String.raw`(?<![\w.-])(?:localhost|(?:[\w-]+\.)+(?:lan|local|internal)|(?:127|10)\.\d{1,3}(?:\.\d{1,3}){2}|(?:169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2}|0\.0\.0\.0)(?![\w.-])|(?<![\w:])(?:::1|(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):[\da-f:]+)(?![\w:])`
const oldKeyValuePattern = String.raw`\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|authorization)\s*["']?\s*[:=]\s*["']?(?:bearer\s+)?[\w./+=-]{8,}`
const keyValueSecretPattern = oldKeyValuePattern.replace('api[_-]?', 'api[ _-]?')
const privateKeyPattern = String.raw`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----`

const host = (pattern: string) => String.raw`(?<![\w.-])${pattern}(?![\w.-])`
const path = (pattern: string) => String.raw`(?<![\w./:%-])/${pattern}`
const localPatterns = [
  String.raw`\b[A-Z]:[\\/][^\s<>|]+`,
  String.raw`file:\/\/`,
  String.raw`\\\\[\w.-]+\\[^\s<>|]+`,
  previousUnixPathPattern,
  path(String.raw`[\p{L}\p{N}_.-]+/[\p{L}\p{N}_.-]+`),
  path(String.raw`[\p{L}\p{N}_-]+\.[\p{L}\p{N}_-]+`),
  path(String.raw`(?:home|etc|var|usr|tmp|root|Users|Volumes|mnt|opt)(?![\w.-])`),
]
const networkPatterns = [
  host('localhost'),
  host(String.raw`(?:[\w-]+\.)+(?:lan|local|internal)`),
  host(String.raw`(?:127|10)(?:\.\d{1,3}){3}`),
  host(String.raw`(?:169\.254|192\.168)(?:\.\d{1,3}){2}`),
  host(String.raw`172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}`),
  host(String.raw`0\.0\.0\.0`),
  String.raw`(?<![\w:])::1(?![\w:])`,
  String.raw`(?<![\w:])(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):[\da-f:]+(?![\w:])`,
]
const secretPatterns = [
  String.raw`\b(?:sk|ab|kg)[-_][\w-]{4,}\b`,
  String.raw`\b(?:sk|ab|kg)(?=[a-z\d]*\d)[a-z\d]{12,}\b`,
  String.raw`\bapi[ _-]?key[-_][\w-]{4,}\b`,
  String.raw`\bgh[pousr]_[A-Za-z0-9]{20,}\b`,
  String.raw`\bAKIA[A-Z0-9]{16}\b`,
  keyValueSecretPattern,
  privateKeyPattern,
]

export const defaultPatterns = [...localPatterns, ...networkPatterns, ...secretPatterns]

export function reviewCategory(source: string) {
  if (localPatterns.includes(source)) return 'path'
  if (networkPatterns.includes(source)) return 'network'
  if (secretPatterns.includes(source)) return 'credential'
  return 'keyword'
}

const previousDefaultPatternSets: string[][] = [
  [
    windowsPathPattern,
    unixPathPattern,
    internalAddressPattern,
    credentialPattern,
    keyValueSecretPattern,
    privateKeyPattern,
  ],
  [
    windowsPathPattern,
    previousUnixPathPattern,
    v1CredentialPattern,
    oldKeyValuePattern,
    privateKeyPattern,
  ],
  [
    windowsPathPattern,
    previousUnixPathPattern,
    v2CredentialPattern,
    oldKeyValuePattern,
    privateKeyPattern,
  ],
]

export function usesPreviousDefaultPatterns(patterns: unknown): boolean {
  return (
    Array.isArray(patterns) &&
    previousDefaultPatternSets.some(
      (previous) =>
        patterns.length === previous.length &&
        patterns.every((pattern, i) => pattern === previous[i]),
    )
  )
}
