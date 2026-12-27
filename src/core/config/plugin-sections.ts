export const frameworkDefaults: ReadonlySet<string> = new Set([
  'llm', 'persona', 'chat', 'chat-tools', 'image-recovery', 'gallery',
])

export const visiblePluginDefaults = ['mood', 'memory', 'stickers', 'purpose', 'owner-commands'] as const

export const sectionsByPlugin: Record<string, string[]> = {
  browser: ['browser'],
  voice: ['voice'],
  imagegen: ['imageGen'],
  video: ['video'],
  stickers: ['stickers'],
  song: ['song'],
  mood: ['mood'],
  memory: ['memory'],
  purpose: ['speakUp'],
  llm: ['chatModels', 'chatEfforts'],
  persona: ['personaLook'],
  chat: ['group', 'chat', 'chatRooms', 'files', 'media'],
}

export function instanceSections(id: string, canvas: boolean) {
  const sections = sectionsByPlugin[id] ?? []
  if (!canvas) return sections
  if (id === 'llm' || id === 'persona') return []
  if (id === 'chat') return sections.filter(key => key !== 'files' && key !== 'media')
  return sections
}
