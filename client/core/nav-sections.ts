export const navSections = [
  {
    id: 'nav:system', label: '系统管理',
    icon: 'M4 7h16M4 17h16M9 4v6m6 4v6',
    tabs: ['manage', 'connect', 'security', 'database', 'backup'],
  },
  {
    id: 'nav:extensions', label: '绘画与人格',
    icon: 'M4 17 17 4l3 3L7 20H4zM14 7l3 3',
    tabs: ['character', 'access', 'memory', 'mood', 'stickers', 'speakup'],
  },
  {
    id: 'canvas-root', label: '插件配置',
    icon: 'M4 4h16v16H4zM4 10h16M10 10v10',
    tabs: [],
  },
]

export const sectionForTab = (tab: string) => navSections.find(section => section.tabs.includes(tab))

const foldedKey = 'aurabot.nav-folded-v2'

export function readFolded(): string[] {
  const defaults = navSections.map(section => section.id)
  try {
    const saved = JSON.parse(localStorage.getItem(foldedKey) || 'null')
    if (Array.isArray(saved)) return saved
    const legacy = JSON.parse(localStorage.getItem('aurabot.nav-folded') || 'null')
    if (Array.isArray(legacy)) return [...defaults.filter(id => id !== 'canvas-root'), ...legacy]
  } catch {}
  return defaults
}

export function saveFolded(next: string[]) {
  try {
    localStorage.setItem(foldedKey, JSON.stringify(next))
  } catch {}
  return next
}
