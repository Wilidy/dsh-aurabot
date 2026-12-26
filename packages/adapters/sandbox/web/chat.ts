import { exclusivePlayback, showOriginal } from './preview.ts'
import { feedRow } from './feed-row.ts'
import { microphoneButton } from './microphone.ts'
import type { SandboxMessage, SandboxSnapshot } from '../protocol.ts'
import type { Element as MessageElement } from '../../../../src/types/core/element.ts'

declare const markdownit: (options: { html: boolean }) => { render(source: string): string }
const markdown = markdownit({ html: false })

function markdownSource(node: MessageElement): string {
  if (node.type === 'text') return String(node.attrs.content ?? '')
  if (node.type === 'br') return '\n'
  return (node.children ?? []).map(markdownSource).join('')
}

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

const log = document.querySelector<HTMLElement>('#log')!
const form = document.querySelector<HTMLFormElement>('#send')!
const input = form.querySelector<HTMLInputElement>('#text')!
const conversations = document.querySelector<HTMLElement>('#conversations')!
const layout = document.querySelector<HTMLElement>('.friend-view')!
const accordion = document.querySelector<HTMLButtonElement>('.robot-accordion-header')!
const latest = document.querySelector<HTMLButtonElement>('#latest')!
const summaries = new Map<string, { text: string; time: string }>()
exclusivePlayback(log)
let followLatest = true
let scrollFrame = 0
function revealLatest() {
  if (!followLatest || !latest.hidden || scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    if (followLatest && latest.hidden) log.scrollTop = log.scrollHeight
  })
}
log.addEventListener('scroll', () => {
  if (scrollFrame) return
  followLatest = log.scrollHeight - log.scrollTop - log.clientHeight < 36
}, { passive: true })
log.addEventListener('wheel', (event) => {
  if (event.deltaY < 0 && log.scrollTop > 0) followLatest = false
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
const filter = document.querySelector<HTMLInputElement>('#filter')!
const filterSummary = document.querySelector<HTMLElement>('#filter-summary')!
const groupSpeakers = document.querySelector<HTMLElement>('#group-speakers')!
const addUser = document.querySelector<HTMLButtonElement>('#add-user')!
const suggestions = document.querySelector<HTMLElement>('#suggestions')!
const reply = document.querySelector<HTMLElement>('#reply')!

type RoomKind = 'group' | 'private'
type SandboxUser = { id: string; name: string }
let usersList: SandboxUser[] = [{ id: 'admin', name: 'Admin' }]
let activeKind: RoomKind = 'group'
let activeUserId = 'admin'
let groupSpeakerId = 'admin'

let menuTrigger: HTMLButtonElement | undefined
let placeMenu: (() => void) | undefined
function closeMenu(restoreFocus = false) {
  if (!menuTrigger) return
  document.querySelector('.message-menu')?.remove()
  menuTrigger.setAttribute('aria-expanded', 'false')
  if (restoreFocus) menuTrigger.focus({ preventScroll: true })
  menuTrigger = undefined
  placeMenu = undefined
}
document.addEventListener('pointerdown', (e) => {
  if (!(e.target as Element).closest('.message-menu')) closeMenu()
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenu(true)
})
window.addEventListener('resize', () => placeMenu?.())
let quoteId = ''
function setQuote(id = '', summary = '') {
  quoteId = id
  reply.hidden = !id
  reply.querySelector('span')!.textContent = summary
}
reply.querySelector('button')!.onclick = () => setQuote()
function currentActorId() {
  return activeKind === 'group' ? groupSpeakerId : activeUserId
}
function query() {
  return new URLSearchParams({ kind: activeKind, userId: currentActorId() }).toString()
}

const button = form.querySelector<HTMLButtonElement>('button[type=submit]')!
const status = document.querySelector<HTMLElement>('#status')!

const rows = new Map<string, HTMLElement>()

const picker = document.querySelector<HTMLInputElement>('#files')!
const tray = document.querySelector<HTMLElement>('#attachments')!
const mention = document.querySelector<HTMLButtonElement>('#mention')!
let self = { id: '', name: '' }
let files: File[] = []
let previews: string[] = []
let cursor = -1,
  draft = ''
const historyKey = () => 'aurabot.sandbox.history.' + query()
function history(): string[] {
  try {
    const items = JSON.parse(localStorage.getItem(historyKey()) || '[]')
    return Array.isArray(items) ? items : []
  } catch {
    return []
  }
}
function showFiles() {
  previews.forEach((url) => URL.revokeObjectURL(url))
  previews = []
  tray.replaceChildren()
  files.forEach((file, i) => {
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.textContent = file.name + ' ×'
    remove.title = '移除 ' + file.name
    if (/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      const img = document.createElement('img')
      img.alt = ''
      img.src = URL.createObjectURL(file)
      previews.push(img.src)
      remove.prepend(img)
    }
    remove.onclick = () => {
      files.splice(i, 1)
      showFiles()
    }
    tray.append(remove)
  })
}
function addFiles(list: FileList | File[] | null) {
  const next = files.concat(Array.from(list || []))
  if (next.length > 5 || next.reduce((n, f) => n + f.size, 0) > 5 * 1024 * 1024) {
    status.textContent = '一次最多发送 5 个附件，共 5 MB'
    return
  }
  files = next
  showFiles()
}
const cancelRecording = microphoneButton(
  document.querySelector<HTMLButtonElement>('#record')!,
  document.querySelector<HTMLElement>('#record-status')!,
  (file) => addFiles([file]),
)
picker.onchange = () => {
  addFiles(picker.files)
  picker.value = ''
}
function clipboardFiles(data: DataTransfer | null): File[] {
  if (!data) return []
  const found: File[] = []
  for (const item of Array.from(data.items || [])) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file) found.push(file)
  }
  if (!found.length && data.files?.length) found.push(...Array.from(data.files))
  const extMap: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
  }
  const stamp = Date.now()
  return found.map((file, idx) => {
    if (file.name && file.name.trim()) return file
    const ext = extMap[file.type] || ''
    const label = file.type.startsWith('image/') ? 'pasted-image' : 'pasted-file'
    return new File([file], `${label}-${stamp}-${idx + 1}${ext}`, {
      type: file.type,
      lastModified: file.lastModified || stamp,
    })
  })
}
form.addEventListener('paste', (e) => {
  const pasted = clipboardFiles(e.clipboardData)
  if (!pasted.length) return
  addFiles(pasted)
  if (!e.clipboardData?.getData('text/plain')) e.preventDefault()
})
document.addEventListener('dragover', (e) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
})
document.addEventListener('drop', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files)
})
const suggest = () => {
  mention.hidden =
    activeKind !== 'group' ||
    !self.id ||
    !/@[^\s@]*$/.test(input.value.slice(0, input.selectionStart ?? 0))
  mention.textContent = '@' + self.name
}
mention.onclick = () => {
  const at = input.selectionStart ?? input.value.length
  input.setRangeText('@' + self.name + ' ', input.value.lastIndexOf('@', at - 1), at, 'end')
  mention.hidden = true
  input.focus()
}
let commandRequest = 0
let catalog: { name: string; description?: string }[] = []
async function showCommands() {
  const version = ++commandRequest
  const match = /^\/([^\s]*)$/.exec(input.value)
  const load = suggestions.hidden
  suggestions.hidden = !match
  suggestions.replaceChildren()
  if (!match) return
  try {
    if (load || !catalog.length) {
      const res = await fetch('/_sandbox/commands?' + query())
      if (!res.ok) throw Error()
      const data = await res.json()
      if (version !== commandRequest) return
      catalog = data
    }
    const items = catalog.filter((c) => c.name.toLowerCase().includes(match[1].toLowerCase()))
    for (const c of items) {
      const option = document.createElement('button')
      option.type = 'button'
      option.textContent = '/' + c.name + (c.description ? ' · ' + c.description : '')
      option.onclick = () => {
        input.value = '/' + c.name + ' '
        suggestions.hidden = true
        input.focus()
      }
      suggestions.append(option)
    }
    if (!items.length) suggestions.textContent = '当前没有匹配的指令'
  } catch {
    if (version === commandRequest) suggestions.textContent = '指令加载失败，请重新输入 /'
  }
}
input.oninput = () => {
  cursor = -1
  suggest()
  void showCommands()
}
try {
  if (sessionStorage.getItem('aurabot.sandbox.room') === 'private') activeKind = 'private'
} catch {}

function roomKey() {
  return activeKind === 'group' ? '' : activeUserId
}

function renderConversationList() {
  const contacts = [{ id: '', name: '沙盒群聊' }, ...usersList]
  conversations.replaceChildren()
  for (const { id, name } of contacts) {
    const selected = roomKey() === id
    const item = document.createElement('button')
    item.value = id
    item.className = 'friend-body' + (selected ? ' active' : '')
    item.setAttribute('aria-current', String(selected))
    const avatar = document.createElement('span')
    avatar.className = 'feed-avatar'
    avatar.textContent = id ? Array.from(name)[0] : '群'
    const title = document.createElement('span')
    title.className = 'feed-title'
    const label = document.createElement('strong')
    label.textContent = name
    const preview = document.createElement('small')
    const summary = summaries.get(id)
    preview.textContent = (id ? '私聊' : '群聊') + ' · ' + (summary?.text || id || usersList.length + ' 位模拟用户')
    const time = document.createElement('time')
    time.textContent = summary?.time || ''
    title.append(label, preview)
    item.append(avatar, title, time)
    item.onclick = () => {
      const found = selected && filter.value && layout.parentElement!.dataset.compact === 'true'
        ? Array.from(rows.values()).reverse().find(row => !row.hidden) : undefined
      layout.dataset.chat = 'true'
      if (!selected || layout.parentElement!.dataset.compact === 'true') clearSearch()
      selectConversation(id ? 'private' : 'group', id)
      followLatest = !found
      if (found) found.scrollIntoView({ block: 'center' })
      else revealLatest()
    }
    conversations.append(item)
    if (selected) {
      document.querySelector('#room-avatar')!.textContent = avatar.textContent
      document.querySelector('#room-name')!.textContent = name
      document.querySelector('#room-info')!.textContent = id ? '私聊 · ' + id : '群聊 · sandbox-1'
    }
  }
  updateMatches()
}

function previewLast() {
  const last = log.lastElementChild
  const key = roomKey()
  const item = conversations.querySelector('.active')
  if (!item) return
  if (!last) {
    summaries.delete(key)
    return renderConversationList()
  }
  const bubble = last.querySelector('.bubble')!
  const body = bubble.querySelector('img') ? '[图片]' : bubble.querySelector('audio') ? '[语音]' :
    bubble.querySelector('video') ? '[视频]' : (bubble.textContent || '').slice(0, 60)
  const text = last.querySelector('.feed-sender span')!.textContent + '：' + body
  const time = last.querySelector('time')!.textContent!.slice(0, 5)
  summaries.set(key, { text, time })
  item.querySelector('small')!.textContent = (key ? '私聊' : '群聊') + ' · ' + text
  item.querySelector('time')!.textContent = time
  if (filter.value) updateMatches()
}

function match(row: HTMLElement) {
  row.hidden = !(row.textContent || '').toLowerCase().includes(filter.value.trim().toLowerCase())
}
function updateMatches() {
  const term = filter.value.trim().toLowerCase()
  filterSummary.hidden = !term
  if (term) rows.forEach(match)
  log.dataset.filtered = String(!!term)
  const hits = term ? [...rows.values()].filter(row => !row.hidden) : []
  let count = 0
  for (const item of conversations.querySelectorAll<HTMLButtonElement>('.friend-body')) {
    const active = roomKey() === item.value
    const contact = (item.value + ' ' + item.querySelector('strong')?.textContent).toLowerCase()
    const preview = (summaries.get(item.value)?.text || '').toLowerCase()
    item.hidden = !!term && !contact.includes(term) && !preview.includes(term) && !(active && hits.length)
    if (!item.hidden) count++
    if (active && term && !hits.length && contact.includes(term)) rows.forEach(row => row.hidden = false)
  }
  filterSummary.querySelector('span')!.textContent = count
    ? count + ' 个会话' + (hits.length ? ' · 当前 ' + hits.length + ' 条' : '')
    : '没有匹配的会话或消息'
}
function clearSearch() {
  if (!filter.value) return
  filter.value = ''
  rows.forEach(match)
  updateMatches()
  revealLatest()
}
filterSummary.querySelector('button')!.onclick = () => {
  clearSearch()
  filter.focus()
}
filter.oninput = () => {
  if (filter.value && conversations.hidden) accordion.click()
  if (!filter.value.trim()) rows.forEach(match)
  updateMatches()
  revealLatest()
}

function renderGroupSpeakers() {
  const isGroup = activeKind === 'group'
  groupSpeakers.hidden = !isGroup
  groupSpeakers.replaceChildren()
  if (!isGroup) return
  const label = document.createElement('span')
  label.className = 'im-speakers-label'
  label.textContent = `群成员（${usersList.length}）· 当前发言：`
  groupSpeakers.append(label)
  for (const user of usersList) {
    const chip = document.createElement('button')
    chip.type = 'button'
    const active = user.id === groupSpeakerId
    chip.className = 'im-speaker-chip' + (active ? ' is-active' : '')
    chip.setAttribute('aria-pressed', String(active))
    chip.textContent = user.name
    chip.title = `在群聊中以 ${user.name}（${user.id}）身份发言`
    chip.onclick = () => {
      if (groupSpeakerId === user.id) return
      groupSpeakerId = user.id
      try {
        sessionStorage.setItem('aurabot.sandbox.groupSpeaker', groupSpeakerId)
      } catch {}
      renderGroupSpeakers()
      refreshHeader()
    }
    groupSpeakers.append(chip)
  }
}

function refreshHeader() {
  if (activeKind === 'group') {
    const speaker = usersList.find((u) => u.id === groupSpeakerId) || usersList[0]
    input.placeholder = `以 ${speaker?.name || 'Admin'} 身份在群聊中发言…`
  } else {
    const target = usersList.find((u) => u.id === activeUserId) || usersList[0]
    input.placeholder = `以 ${target?.name || 'Admin'} 身份发送私聊消息…`
  }
}

function selectConversation(nextKind: RoomKind, nextUserId: string, forceReconnect = false) {
  const changed = nextKind !== activeKind || (nextKind === 'private' && nextUserId !== activeUserId)
  if (!changed && !forceReconnect) return
  cancelRecording()
  activeKind = nextKind
  if (nextKind === 'private') activeUserId = nextUserId
  try {
    sessionStorage.setItem('aurabot.sandbox.room', activeKind)
    sessionStorage.setItem('aurabot.sandbox.actor', activeUserId)
  } catch {}
  input.value = ''
  files = []
  showFiles()
  cursor = -1
  setQuote()
  suggestions.hidden = true
  commandRequest++
  catalog = []
  suggest()
  renderConversationList()
  renderGroupSpeakers()
  refreshHeader()
  connect()
}
input.onkeydown = (e) => {
  if (e.isComposing) return
  if (!mention.hidden && ['Tab', 'Enter'].includes(e.key)) {
    e.preventDefault()
    mention.click()
    return
  }
  if (
    ['Tab', 'ArrowDown'].includes(e.key) &&
    !suggestions.hidden &&
    suggestions.firstElementChild
  ) {
    e.preventDefault()
    ;(suggestions.firstElementChild as HTMLElement).focus()
    return
  }
  if (e.key === 'Escape') {
    mention.hidden = true
    suggestions.hidden = true
    commandRequest++
    return
  }
  if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
  const items = history()
  if (!items.length || (cursor < 0 && e.key === 'ArrowDown')) return
  e.preventDefault()
  if (cursor < 0) {
    draft = input.value
    cursor = items.length
  }
  cursor = Math.max(0, Math.min(items.length, cursor + (e.key === 'ArrowUp' ? -1 : 1)))
  input.value = cursor === items.length ? draft : items[cursor]
  suggest()
  void showCommands()
}
suggestions.onkeydown = (event) => {
  const options = Array.from(suggestions.querySelectorAll('button'))
  const index = options.indexOf(document.activeElement as HTMLButtonElement)
  if (event.key === 'Escape') {
    suggestions.hidden = true
    input.focus()
    return
  }
  if (!options.length || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
  event.preventDefault()
  if (event.key === 'ArrowUp' && index <= 0) input.focus()
  else options[Math.min(options.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1))].focus()
}

function voicePlayer(audio: HTMLAudioElement, fallback: HTMLAnchorElement) {
  const player = document.createElement('div')
  player.className = 'voice-player'
  const play = document.createElement('button')
  play.type = 'button'
  play.textContent = '▶'
  play.setAttribute('aria-label', '播放语音')
  const seek = document.createElement('input')
  seek.type = 'range'
  seek.min = '0'
  seek.max = '0'
  seek.step = '0.1'
  seek.value = '0'
  seek.setAttribute('aria-label', '语音播放进度')
  seek.disabled = true
  const elapsed = document.createElement('time')
  const clock = (s: number) =>
    Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0')
  const refresh = () => {
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0
    elapsed.textContent = clock(audio.currentTime) + ' / ' + clock(duration)
    seek.disabled = !duration
    seek.max = String(duration)
    seek.value = String(audio.currentTime)
    play.dataset.playing = String(!audio.paused)
    play.textContent = ''
    play.setAttribute('aria-label', audio.paused ? '播放语音' : '暂停语音')
  }
  audio.controls = false
  audio.hidden = true
  for (const ev of ['loadedmetadata', 'durationchange', 'timeupdate', 'play', 'pause', 'ended'])
    audio.addEventListener(ev, refresh)
  play.onclick = () => {
    if (audio.paused)
      audio.play().catch(() => {
        status.textContent = '语音播放失败，请重试'
      })
    else audio.pause()
  }
  seek.oninput = () => {
    audio.currentTime = Number(seek.value)
  }
  audio.onerror = () => {
    fallback.textContent = '语音无法预览 · 打开附件'
    player.replaceWith(fallback)
  }
  player.append(play, seek, elapsed, audio)
  refresh()
  return player
}

function bindImagePreview(image: HTMLImageElement) {
  image.loading = 'lazy'
  image.decoding = 'async'
  image.referrerPolicy = 'no-referrer'
  if (image.closest('a')) return
  image.tabIndex = 0
  image.setAttribute('role', 'button')
  image.title = '查看原图'
  image.onclick = () => { showOriginal(image.src) }
  image.onkeydown = e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      image.click()
    }
  }
}

function renderMessage(bubble: HTMLElement, message: SandboxMessage) {
  if (message.direction === 'in' && !message.rich) {
    bubble.textContent = message.content
    return
  }
  function render(node: NonNullable<SandboxMessage['elements']>[number]) {
    const tag = node.type,
      attrs = node.attrs
    if (['image', 'voice', 'video', 'file'].includes(tag)) {
      const src = String(attrs.url || '')
      const label = String(
        attrs.name ||
          attrs.title ||
          { image: '图片', voice: '语音', video: '视频', file: '附件' }[tag],
      )
      let url: URL
      try {
        url = new URL(src, location.href)
      } catch {
        bubble.append('[' + label + '不可用]')
        return
      }
      if (!src || !['http:', 'https:'].includes(url.protocol)) {
        bubble.append('[' + label + '不可用]')
        return
      }
      const link = document.createElement('a')
      link.href = url.href
      link.textContent = label
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      if (url.origin === location.origin) link.download = label
      let preview = tag
      if (tag === 'file') {
        const mime = String(attrs.mime || attrs['mime-type'] || '')
          .toLowerCase()
          .split(';')[0]
          .trim()
        const videoName = /\.(?:mp4|m4v|webm|ogv|mov)$/i
        const untyped = !mime || mime === 'application/octet-stream'
        if (
          mime.startsWith('video/') ||
          (untyped && (videoName.test(label) || videoName.test(url.pathname)))
        )
          preview = 'video'
        else if (mime.startsWith('image/') || (untyped && /\.(?:png|jpe?g|webp|gif|avif)$/i.test(label))) preview = 'image'
        else if (mime.startsWith('audio/') || (untyped && /\.(?:mp3|wav|m4a|ogg|flac|aac)$/i.test(label))) preview = 'voice'
        else {
          bubble.append(link)
          return
        }
      }
      const media =
        preview === 'image'
          ? document.createElement('img')
          : document.createElement(preview === 'video' ? 'video' : 'audio')
      if (media instanceof HTMLImageElement) {
        media.alt = label
        bindImagePreview(media)
      } else {
        media.controls = true
        media.preload = 'none'
        media.setAttribute('aria-label', label)
      }
      if (media instanceof HTMLVideoElement) media.playsInline = true
      media.onerror = () => {
        link.textContent = label + '无法预览 · 打开附件'
        media.replaceWith(link)
      }
      media.src = url.href
      bubble.append(media instanceof HTMLAudioElement ? voicePlayer(media, link) : media)
    } else if (tag === 'sandbox:markdown' && message.direction === 'out') {
      const block = document.createElement('div')
      block.className = 'sandbox-markdown'
      block.innerHTML = markdown.render(markdownSource(node))
      for (const link of block.querySelectorAll('a')) {
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
      }
      for (const img of block.querySelectorAll('img')) bindImagePreview(img)
      bubble.append(block)
    } else if (tag === 'at') {
      const at = document.createElement('span')
      at.className = 'at'
      at.textContent =
        '@' + (attrs.id === self.id ? self.name : String(attrs.name || attrs.id || ''))
      bubble.append(at)
    } else if (tag === 'br') bubble.append('\n')
    else if (tag === 'text') bubble.append(String(attrs.content || ''))
    else if (tag === 'quote') {
      const ref = document.createElement('blockquote')
      const author = document.createElement('strong')
      author.textContent = String(attrs.name || '引用消息')
      ref.append(author, String(attrs.preview || '原消息不可用'))
      bubble.append(ref)
    } else node.children?.forEach(render)
  }
  message.elements?.forEach(render)
  if (!bubble.hasChildNodes()) bubble.textContent = '此消息暂不支持预览'
}

function append(
  message: SandboxMessage,
  prepend = false,
  target: HTMLElement | DocumentFragment = log,
) {
  const actions = document.createElement('button')
  actions.type = 'button'
  actions.className = 'quote-action'
  actions.textContent = '⋯'
  actions.setAttribute('aria-label', '消息操作')
  actions.setAttribute('aria-haspopup', 'menu')
  actions.setAttribute('aria-expanded', 'false')
  const row = feedRow<HTMLElement>((tag, attrs, ...children) => {
    const element = Object.assign(document.createElement(tag), attrs)
    element.append(...children)
    return element
  }, { time: message.at, sender: message.userName, userId: message.userId,
    outgoing: message.direction === 'in' }, '', actions)
  row.dataset.id = message.id
  const bubble = row.querySelector<HTMLElement>('.bubble')!
  bubble.replaceChildren()
  renderMessage(bubble, message)
  match(row)
  const open = (x: number, y: number) => {
    closeMenu()
    menuTrigger = actions
    actions.setAttribute('aria-expanded', 'true')
    const menu = document.createElement('div')
    menu.className = 'message-menu'
    menu.setAttribute('role', 'menu')
    const copy = (value: string) => navigator.clipboard.writeText(value)
    const channelQuery = query()
    const items: Array<[string, () => unknown]> = [
      [
        '引用',
        () => {
          setQuote(
            message.id,
            message.userName + ' · ' + (bubble.textContent || '附件').slice(0, 100),
          )
          input.focus()
        },
      ],
      ['复制', () => copy((bubble.innerText || message.content).trim())],
      [
        '复制元素消息',
        () =>
          copy(
            JSON.stringify(
              message.elements?.length
                ? message.elements
                : [{ type: 'text', attrs: { content: message.content } }],
              null,
              2,
            ),
          ),
      ],
      [
        '删除',
        async () => {
          const response = await fetch('/_sandbox/delete?' + channelQuery, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: message.id }),
          })
          if (!response.ok) throw Error('删除失败')
        },
      ],
    ]
    for (const [label, action] of items) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      button.setAttribute('role', 'menuitem')
      button.onclick = async () => {
        if (label === '删除' && !button.dataset.confirm) {
          button.dataset.confirm = 'true'
          button.textContent = '确认删除'
          button.focus()
          return
        }
        closeMenu(true)
        try {
          await action()
        } catch {
          status.textContent = label + '失败，请重试'
        }
      }
      menu.append(button)
    }
    document.body.append(menu)
    placeMenu = () => {
      menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4)) + 'px'
      menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4)) + 'px'
    }
    placeMenu()
    menu.onkeydown = e => {
      if (e.key === 'Tab') return closeMenu(true)
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      const buttons = Array.from(menu.querySelectorAll('button'))
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
      buttons[(index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus()
    }
    menu.querySelector('button')?.focus({ preventScroll: true })
  }
  let hold: ReturnType<typeof setTimeout> | undefined
  let startX = 0,
    startY = 0
  const cancelHold = () => {
    clearTimeout(hold)
    hold = undefined
  }
  bubble.onpointerdown = (e) => {
    if (e.pointerType !== 'touch' || (e.target as HTMLElement).closest('button,input,a,video'))
      return
    cancelHold()
    startX = e.clientX
    startY = e.clientY
    hold = setTimeout(() => {
      if (row.isConnected) open(startX, startY)
    }, 550)
  }
  bubble.onpointermove = (e) => {
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 8) cancelHold()
  }
  bubble.onpointerup = bubble.onpointercancel = cancelHold
  row.oncontextmenu = (e) => {
    e.preventDefault()
    cancelHold()
    open(e.clientX, e.clientY)
  }
  actions.onclick = () => {
    const rect = actions.getBoundingClientRect()
    open(rect.left, rect.bottom)
  }
  const previous = rows.get(message.id)
  if (menuTrigger && previous?.contains(menuTrigger)) closeMenu()
  if (previous) previous.replaceWith(row)
  else if (prepend) target.prepend(row)
  else target.append(row)
  rows.set(message.id, row)
}

const earlier = document.querySelector<HTMLButtonElement>('#earlier')!
function trim(row: Element) {
  if (menuTrigger && row.contains(menuTrigger)) closeMenu()
  rows.delete(row.getAttribute('data-id')!)
  row.remove()
}
latest.onclick = connect
let snapshotVersion = 0
earlier.onclick = async () => {
  const before = log.firstElementChild?.getAttribute('data-id')
  if (!before) return
  const version = snapshotVersion
  earlier.disabled = true
  try {
    const res = await fetch(
      '/_sandbox/history?before=' + encodeURIComponent(before) + '&' + query(),
    )
    if (!res.ok) throw Error()
    const page: Pick<SandboxSnapshot, 'messages' | 'hasEarlier'> = await res.json()
    if (version !== snapshotVersion) return
    const height = log.scrollHeight
    for (const message of page.messages.reverse()) if (!rows.has(message.id)) append(message, true)
    log.scrollTop += log.scrollHeight - height
    while (rows.size > 200) {
      trim(log.lastElementChild!)
      latest.hidden = false
    }
    earlier.hidden = !page.hasEarlier
  } catch {
    status.textContent = '历史消息加载失败，可重新加载'
  } finally {
    earlier.disabled = false
  }
}

let stream: EventSource
function connect() {
  closeMenu()
  log.querySelectorAll<HTMLMediaElement>('video,audio').forEach(node => node.pause())
  latest.hidden = true
  stream?.close()
  snapshotVersion++
  earlier.hidden = true
  log.replaceChildren()
  rows.clear()
  status.textContent = '正在连接'
  delete status.dataset.connected
  stream = new EventSource('/_sandbox/stream?' + query())
  stream.addEventListener('snapshot', (event) => {
    const state: SandboxSnapshot = JSON.parse(event.data)
    closeMenu()
    snapshotVersion++
    earlier.hidden = !state.hasEarlier
    log.replaceChildren()
    rows.clear()
    self = state.self
    document.querySelector('#bot-name')!.textContent = self.name
    document.querySelector('#bot-id')!.textContent = 'Sandbox · ' + self.id

    const batch = document.createDocumentFragment()
    for (const message of state.messages) append(message, false, batch)
    log.append(batch)
    previewLast()
    followLatest = true
    revealLatest()
  })
  stream.onopen = () => {
    status.dataset.connected = 'true'
    status.textContent = '已连接'
  }
  stream.onerror = () => {
    delete status.dataset.connected
    status.textContent = '连接中断，正在重连'
  }
  stream.onmessage = (event) => {
    if (!latest.hidden) return
    const message: SandboxMessage = JSON.parse(event.data)
    if (message.direction === 'in' && message.userId === currentActorId()) followLatest = true
    append(message)
    previewLast()
    if (rows.size > 200) {
      trim(log.firstElementChild!)
      earlier.hidden = false
    }
    revealLatest()
  }
  stream.addEventListener('change', (event) => {
    const change: { message: SandboxMessage; deleted: boolean } = JSON.parse(event.data)
    const existing = rows.get(change.message.id)
    if (!existing) return
    if (change.deleted) trim(existing)
    else append(change.message)
    if (latest.hidden) previewLast()
    revealLatest()
  })
}
async function loadUsers(selected: string | null, openNewPrivate = false) {
  const res = await fetch('/_sandbox/users')
  if (!res.ok) throw Error()
  const users: SandboxUser[] = await res.json()
  usersList = users.length ? users : [{ id: 'admin', name: 'Admin' }]
  if (selected && usersList.some((u) => u.id === selected)) {
    if (openNewPrivate) {
      activeKind = 'private'
      activeUserId = selected
    } else if (activeKind === 'private') {
      activeUserId = selected
    }
  }
  if (!usersList.some((u) => u.id === activeUserId)) activeUserId = usersList[0].id
  if (!usersList.some((u) => u.id === groupSpeakerId)) groupSpeakerId = usersList[0].id
  addUser.disabled = usersList.length >= 11
  selectConversation(activeKind, activeUserId, true)
}
addUser.onclick = async () => {
  addUser.disabled = true
  try {
    const res = await fetch('/_sandbox/users', { method: 'POST' })
    if (!res.ok && res.status !== 409) throw Error()
    const created = res.ok ? await res.json() : null
    clearSearch()
    layout.dataset.chat = 'true'
    await loadUsers(created ? created.id : activeUserId, Boolean(created))
    if (created) status.textContent = `已添加成员 ${created.name}（已加入群聊并创建私聊）`
  } catch {
    status.textContent = '添加失败，请重试'
    addUser.disabled = false
  }
}
let savedActor: string | null = null
try {
  savedActor = sessionStorage.getItem('aurabot.sandbox.actor')
  const savedSpeaker = sessionStorage.getItem('aurabot.sandbox.groupSpeaker')
  if (savedSpeaker) groupSpeakerId = savedSpeaker
} catch {}
loadUsers(savedActor).catch(() => {
  status.textContent = '用户列表加载失败'
  connect()
})

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const text = input.value.trim()
  if ((!text && !files.length) || button.disabled) return
  clearSearch()
  const sending = [...files]
  const room = activeKind,
    userId = currentActorId(),
    quoted = quoteId,
    key = historyKey()
  button.disabled = true
  try {
    const uploads = await Promise.all(
      sending.map(
        (file) =>
          new Promise<{ name: string; data: string }>((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve({ name: file.name, data: String(reader.result) })
            reader.onerror = reject
            reader.readAsDataURL(file)
          }),
      ),
    )
    const response = await fetch('/_sandbox/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        files: uploads,
        kind: room,
        userId,
        quoteId: quoted || undefined,
      }),
    })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    if (historyKey() !== key) return
    if (quoteId === quoted) setQuote()
    suggestions.hidden = true
    commandRequest++
    if (text) {
      try {
        const items = history()
        if (items.at(-1) !== text)
          localStorage.setItem(historyKey(), JSON.stringify([...items, text].slice(-80)))
      } catch {}
    }
    files = files.filter((f) => !sending.includes(f))
    showFiles()
    cursor = -1
    mention.hidden = true
    if (input.value.trim() === text) input.value = ''
    if (!latest.hidden) connect()
    followLatest = true
    revealLatest()
    status.textContent = '已发送'
  } catch {
    status.textContent = '发送失败，请重试'
  } finally {
    button.disabled = false
    input.focus()
  }
})
