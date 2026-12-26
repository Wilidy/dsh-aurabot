export const CATEGORY_LABEL = { tool: '工具', social: '互动服务', prompt: '提示词' } as const

type Item = { category?: string, kind?: string }

export function marketCategory(item: Item): keyof typeof CATEGORY_LABEL {
  const category = item.category || item.kind
  if (category === 'prompt' || category === 'creative') return 'prompt'
  if (category !== 'tool' && (item.kind === 'adapter' || item.kind === 'service')) return 'social'
  if (['adapter', 'platform', 'social', 'service'].includes(category || '')) return 'social'
  return 'tool'
}

export const marketCategories = (item: Item) => [marketCategory(item)]
