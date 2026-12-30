import { isValidPersonaId } from '../../src/persona/frontmatter.ts'
import { sandboxAdapterId } from '../../src/core/bot/sandbox.ts'
import type { GroupCatalog } from './canvas.ts'

export const isHomeAccount = (row: any) =>
  row?.platform === 'sandbox' || row?.instanceId === sandboxAdapterId || row?.instance === sandboxAdapterId

export function homeConversation(state: any) {
  const mod = state?.modules?.find(row => row.id === sandboxAdapterId)
  return {
    running: !!mod?.running && state?.config?.ext?.[sandboxAdapterId]?.autoConnect !== false,
    failed: !!mod?.startupFailed,
  }
}

export function consoleState(snapshot: any) {
  if (!snapshot) return snapshot
  return {
    ...snapshot,
    homeChat: homeConversation(snapshot),
    modules: snapshot.modules?.filter(row => row.id !== sandboxAdapterId),
    connections: snapshot.connections?.filter(row => !isHomeAccount(row)),
    moodBots: snapshot.moodBots?.filter(row => !isHomeAccount(row)),
  }
}

export function visibleTree<T extends GroupCatalog>(tree: T): T {
  if (!tree?.instances?.some(row => row.moduleId === sandboxAdapterId)) return tree
  return { ...tree, instances: tree.instances.filter(row => row.moduleId !== sandboxAdapterId) }
}

export function conversationPatch() {
  return {
    modules: { [sandboxAdapterId]: { enabled: true, baseDisabled: false, baseEnabled: true, configured: true } },
    ext: { [sandboxAdapterId]: { autoConnect: true } },
  }
}

export const personaMarketRoute = 'market:personas'
export const personaBindingRoute = 'character:bindings'
export const isPersonaShelf = (route: string) => route === 'character' || route === personaBindingRoute
export const marketRoutes = {
  modules: 'market',
  scripts: 'market:scripts',
  personas: personaMarketRoute,
  dependencies: 'modules', // Preserve links from older panels and the search palette.
}
export const marketSection = (route: string) =>
  Object.keys(marketRoutes).find(key => marketRoutes[key] === route)
const editorPrefix = 'character:edit:'
export const personaEditorRoute = (id: string) => editorPrefix + id

export function personaEditorId(route: string) {
  const id = route.startsWith(editorPrefix) ? route.slice(editorPrefix.length) : ''
  return isValidPersonaId(id) ? id : ''
}

export function visibleRoute(id: string) {
  if (id.startsWith(editorPrefix) && !personaEditorId(id)) return 'character'
  return id === 'page:/sandbox' || id === 'ext:' + sandboxAdapterId ? 'overview' : id
}
