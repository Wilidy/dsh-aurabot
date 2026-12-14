import type { Element } from '../../types/core/element.ts'

export function toolSourceFields(elements: readonly Element[], selfId?: string) {
  const mentions = new Set<string>()
  let text = ''
  for (const { type, attrs } of elements) {
    if (type === 'text') text += String(attrs?.content ?? '')
    if (type !== 'at' || attrs?.type === 'all') continue
    const id = String(attrs?.id ?? '')
    if (id && id !== 'all' && id !== selfId) mentions.add(id)
  }
  return { text, ...(mentions.size && { mentionIds: [...mentions] }) }
}
