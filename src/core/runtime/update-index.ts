const pages = 'https://aureth-labs.github.io/dsh-aurabot/v2/'
export const developmentManifest = pages + 'development.json'
export const releaseManifest = pages + 'releases.json'
export const legacyManifest = 'https://github.com/aureth-labs/dsh-aurabot/releases/download/v2-development/latest.json'

export const isUpdatePage = (url: string) => url === developmentManifest || url === releaseManifest

export function releaseRows(value: unknown) {
  const data = value as { name?: string; releases?: any[] }
  if (data?.name !== 'dsh-aurabot-qq' || !Array.isArray(data.releases) || !data.releases.length ||
    !data.releases.every((row) => typeof row?.tag_name === 'string' && row.tag_name.startsWith('v2.') &&
      typeof row.prerelease === 'boolean' && Array.isArray(row.assets)))
    throw Error('V2 发行清单格式错误')
  return data.releases
}

export async function withFallback<T>(
  signal: AbortSignal | undefined,
  primary: () => Promise<T>,
  fallback: () => Promise<T>,
) {
  signal?.throwIfAborted()
  try {
    return await primary()
  } catch {
    signal?.throwIfAborted()
    return fallback()
  }
}
