import { exclusivePlayback } from '../../../../client/core/ui/media-playback.ts'

function applyAppearance(values: URLSearchParams) {
  const scheme = values.get('scheme') || 'default'
  const mode = values.get('mode') === 'dark' ? 'dark' : 'light'
  const root = document.documentElement
  const adaptive = (root.dataset.adaptiveSchemes || '').split(' ').includes(scheme)
  root.dataset.scheme = adaptive ? scheme + '-' + mode : scheme
  document.documentElement.dataset.accent = values.get('accent') || 'ink'
}
const applyHash = () => applyAppearance(new URLSearchParams(location.hash.slice(1)))
applyHash()
window.addEventListener('hashchange', applyHash)
window.addEventListener('message', (e) => {
  if (window.parent !== window && e.source === parent && e.data?.type === 'aurabot:theme')
    applyAppearance(
      new URLSearchParams({ scheme: e.data.scheme, mode: e.data.mode, accent: e.data.accent }),
    )
})

export const log = document.querySelector<HTMLElement>('#log')!
export const form = document.querySelector<HTMLFormElement>('#send')!
export const input = form.querySelector<HTMLInputElement>('#text')!
export const conversations = document.querySelector<HTMLElement>('#conversations')!
export const layout = document.querySelector<HTMLElement>('.friend-view')!
export const accordion = document.querySelector<HTMLButtonElement>('.robot-accordion-header')!
export const latest = document.querySelector<HTMLButtonElement>('#latest')!
export const summaries = new Map<string, { text: string; time: string }>()
exclusivePlayback(log)
export const view = {
  followLatest: true,
  usersList: [{ id: 'admin', name: 'Admin' }] as SandboxUser[],
  activeKind: 'group' as RoomKind,
  activeUserId: 'admin',
  groupSpeakerId: 'admin',
  self: { id: '', name: '' },
  menuTrigger: undefined as HTMLButtonElement | undefined,
  placeMenu: undefined as (() => void) | undefined,
}
let scrollFrame = 0
export function revealLatest() {
  if (!view.followLatest || !latest.hidden || scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    if (view.followLatest && latest.hidden) log.scrollTop = log.scrollHeight
  })
}
log.addEventListener('scroll', () => {
  if (scrollFrame) return
  view.followLatest = log.scrollHeight - log.scrollTop - log.clientHeight < 36
}, { passive: true })
log.addEventListener('wheel', (event) => {
  if (event.deltaY < 0 && log.scrollTop > 0) view.followLatest = false
}, { passive: true })
log.addEventListener('load', revealLatest, true)
log.addEventListener('loadedmetadata', revealLatest, true)
new ResizeObserver(revealLatest).observe(log)
document.fonts?.addEventListener('loadingdone', revealLatest)
const syncWidth = () => {
  layout.parentElement!.dataset.compact = String(innerWidth <= 650)
}
syncWidth()
window.addEventListener('resize', syncWidth)
document.querySelector<HTMLButtonElement>('.feed-back')!.onclick = () => {
  layout.dataset.chat = 'false'
  log.querySelectorAll<HTMLMediaElement>('video,audio').forEach(node => node.pause())
}
accordion.onclick = () => {
  conversations.hidden = !conversations.hidden
  accordion.setAttribute('aria-expanded', String(!conversations.hidden))
  accordion.parentElement!.classList.toggle('expanded', !conversations.hidden)
}
export const filter = document.querySelector<HTMLInputElement>('#filter')!
export const filterSummary = document.querySelector<HTMLElement>('#filter-summary')!
export const groupSpeakers = document.querySelector<HTMLElement>('#group-speakers')!
export const addUser = document.querySelector<HTMLButtonElement>('#add-user')!
export const suggestions = document.querySelector<HTMLElement>('#suggestions')!
const reply = document.querySelector<HTMLElement>('#reply')!

export type RoomKind = 'group' | 'private'
export type SandboxUser = { id: string; name: string }
export function closeMenu(restoreFocus = false) {
  if (!view.menuTrigger) return
  document.querySelector('.message-menu')?.remove()
  view.menuTrigger.setAttribute('aria-expanded', 'false')
  if (restoreFocus) view.menuTrigger.focus({ preventScroll: true })
  view.menuTrigger = undefined
  view.placeMenu = undefined
}
document.addEventListener('pointerdown', (e) => {
  if (!(e.target as Element).closest('.message-menu')) closeMenu()
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenu(true)
})
window.addEventListener('resize', () => view.placeMenu?.())
export let quoteId = ''
export function setQuote(id = '', summary = '') {
  quoteId = id
  reply.hidden = !id
  reply.querySelector('span')!.textContent = summary
}
reply.querySelector('button')!.onclick = () => setQuote()
export function currentActorId() {
  return view.activeKind === 'group' ? view.groupSpeakerId : view.activeUserId
}
export function query() {
  return new URLSearchParams({ kind: view.activeKind, userId: currentActorId() }).toString()
}

export const button = form.querySelector<HTMLButtonElement>('button[type=submit]')!
export const status = document.querySelector<HTMLElement>('#status')!

export const rows = new Map<string, HTMLElement>()

export function match(row: HTMLElement) {
  row.hidden = !(row.textContent || '').toLowerCase().includes(filter.value.trim().toLowerCase())
}
