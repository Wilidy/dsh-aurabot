export const navSections = [
  {
    id: 'nav:system', label: '系统管理',
    icon: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
    tabs: ['manage', 'connect', 'security', 'database', 'backup'],
  },
  {
    id: 'nav:extensions', label: '会话与扩展',
    icon: 'M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9l-6 4V5a1 1 0 0 1 1-1zM9 10.5h6M12 7.5v6',
    tabs: ['character', 'access', 'market', 'modules'],
  },
  {
    id: 'canvas-root', label: '插件配置',
    icon: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M3 9h18 M8 9v11',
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
