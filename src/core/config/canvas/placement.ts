const rootOnly = new Set([
  'hook', 'adapter-sandbox', 'database-sqlite', 'database', 'browser', 'ffmpeg',
  'asr', 'subscriptions', 'mood', 'memory', 'stickers', 'owner-commands', 'purpose', 'meme-wiki',
  'autotelic', 'gif-to-grid',
])

export function rootSingleton(id: string | undefined) {
  if (typeof id !== 'string' || !id) return false
  const key = id.toLowerCase()
  return key === '@local/subscriptions' || rootOnly.has(key.replace(/^@aurabot-plugin\//, ''))
}

// Infrastructure and policy changes need their own explicit action. Only ordinary
// plugins can be collected from several groups or moved via chat.
export const isGroupPlugin = (id: string) => !rootSingleton(id) &&
  !['chat', 'chat-tools', 'image-recovery', 'llm', 'persona', 'filter', 'gallery',
    'aurabot-default-persona', 'aurabot-default-llm'].includes(id)

type Ordered = { id: string; order: number }

export const siblingOrder = (a: Ordered, b: Ordered) =>
  a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function appendOrder(siblings: readonly Ordered[]) {
  let max = -1
  for (const row of siblings) max = Math.max(max, row.order)
  return max + 1
}
