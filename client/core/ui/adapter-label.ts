const searchAliases: Record<string, string> = {
  'adapter-onebot': 'OneBot v11',
  'adapter-onebot-notrainmeow': 'OneBot v11 · NotRainMeow',
  'adapter-qq-official': 'QQ 官方开放平台',
  'adapter-yunhu': '云湖',
  'adapter-iirose': '蔷薇花园',
  'adapter-bilibili': '哔哩哔哩',
  'adapter-satori': 'Satori 协议',
  'adapter-telegram': 'Telegram Bot API',
}

function adapterSlug(id: string) {
  return id.split('/').pop()!.split('@')[0]
}

export function adapterSearchAlias(id: string) {
  return searchAliases[adapterSlug(id)] || ''
}

export function adapterLabel(adapter: { id: string; name?: string }) {
  const slug = adapterSlug(adapter.id)
  if (slug === 'adapter-sandbox') return '聊天沙盒'
  return slug.startsWith('adapter-') ? slug : adapter.name || adapter.id
}
