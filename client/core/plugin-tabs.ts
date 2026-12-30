import type { GroupCatalog } from './canvas.ts'
import { isPersonaShelf, marketSection } from './console-view.ts'
import { pluginTab } from './nav-tabs.ts'

const pairs = [
  {
    title: '语音与识别',
    modules: [['voice', '语音合成'], ['asr', '语音识别']],
  },
  {
    title: '图片与视频处理',
    modules: [['gif-to-grid', '图片预处理'], ['image-recovery', '图片上下文恢复']],
  },
]

interface PluginEntry {
  id: string
  baseDisabled?: boolean
  configured?: boolean
}

interface PluginTabs {
  title: string
  primary: string
  options: { value: string; label: string }[]
}

export function pluginTabs(mods: PluginEntry[], tree?: GroupCatalog) {
  const groups = new Map<string, PluginTabs>()
  const placements = new Map(tree?.instances.filter(row => !row.instance)
    .map(row => [row.moduleId, row.groupId] as const))
  const group = (id: string) => placements.get(id) ?? tree?.rootId
  const available = (id: string) => mods.some(m => m.id === id && !m.baseDisabled &&
    (m.configured !== false || id === 'image-recovery'))
  for (const { title, modules } of pairs) {
    const [[first], [second]] = modules
    if (!available(first) || !available(second) || group(first) !== group(second)) continue
    const options = modules.map(([id, label]) => ({ value: pluginTab(id), label }))
    const pair = { title, primary: options[0].value, options }
    for (const option of options) groups.set(option.value, pair)
  }
  return groups
}

// These routes have their own history entries, but share one mounted page and tab strip.
export function isPanelTabChange(from: string, to: string, mods: PluginEntry[], tree?: GroupCatalog) {
  if (from === to) return false
  if (isPersonaShelf(from)) return isPersonaShelf(to)
  if (marketSection(from)) return !!marketSection(to)
  const pair = pluginTabs(mods, tree).get(from)
  return !!pair?.options.some(option => option.value === to)
}

export function sidebarTarget<T extends { id: string; pluginTabs?: PluginTabs }>(entry: T, current: T) {
  if (!entry?.pluginTabs) return entry
  if (entry.pluginTabs.primary !== entry.id) return null
  return current.pluginTabs?.primary === entry.id ? current : entry
}
