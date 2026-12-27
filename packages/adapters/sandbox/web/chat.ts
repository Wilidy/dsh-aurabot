import { disposeMediaPlayers } from '../../../../client/core/ui/media-playback.ts'
import type { SandboxMessage, SandboxSnapshot } from '../protocol.ts'
import {
  log,
  form,
  input,
  conversations,
  layout,
  accordion,
  latest,
  summaries,
  view,
  revealLatest,
  filter,
  filterSummary,
  groupSpeakers,
  addUser,
  suggestions,
  type RoomKind,
  type SandboxUser,
  closeMenu,
  quoteId,
  setQuote,
  currentActorId,
  query,
  button,
  status,
  rows,
  match,
} from './chat-view.ts'
import {
  mention,
  editor,
  historyKey,
  history,
  showFiles,
  cancelRecording,
  suggest,
  showCommands,
} from './chat-input.ts'
import { append } from './chat-message.ts'
import { listenForButtonHints } from '../../../../client/core/ui/button-hints.ts'

listenForButtonHints(document.body)

function roomKey() {
  return view.activeKind === 'group' ? '' : view.activeUserId
}

function renderConversationList() {
  const contacts = [{ id: '', name: '沙盒群聊' }, ...view.usersList]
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
    preview.textContent = (id ? '私聊' : '群聊') + ' · ' + (summary?.text || id || view.usersList.length + ' 位模拟用户')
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
      view.followLatest = !found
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
  const isGroup = view.activeKind === 'group'
  groupSpeakers.hidden = !isGroup
  groupSpeakers.replaceChildren()
  if (!isGroup) return
  const label = document.createElement('span')
  label.className = 'im-speakers-label'
  label.textContent = `群成员（${view.usersList.length}）· 当前发言：`
  groupSpeakers.append(label)
  for (const user of view.usersList) {
    const chip = document.createElement('button')
    chip.type = 'button'
    const active = user.id === view.groupSpeakerId
    chip.className = 'im-speaker-chip' + (active ? ' is-active' : '')
    chip.setAttribute('aria-pressed', String(active))
    chip.textContent = user.name
    chip.dataset.hint = '切换群聊发言身份'
    chip.ariaDescription = `在群聊中以 ${user.name}（${user.id}）身份发言`
    chip.onclick = () => {
      if (view.groupSpeakerId === user.id) return
      view.groupSpeakerId = user.id
      try {
        sessionStorage.setItem('aurabot.sandbox.groupSpeaker', view.groupSpeakerId)
      } catch {}
      renderGroupSpeakers()
      refreshHeader()
    }
    groupSpeakers.append(chip)
  }
}

function refreshHeader() {
  if (view.activeKind === 'group') {
    const speaker = view.usersList.find((u) => u.id === view.groupSpeakerId) || view.usersList[0]
    input.placeholder = `以 ${speaker?.name || 'Admin'} 身份在群聊中发言…`
  } else {
    const target = view.usersList.find((u) => u.id === view.activeUserId) || view.usersList[0]
    input.placeholder = `以 ${target?.name || 'Admin'} 身份发送私聊消息…`
  }
}

function selectConversation(nextKind: RoomKind, nextUserId: string, forceReconnect = false) {
  const changed = nextKind !== view.activeKind || (nextKind === 'private' && nextUserId !== view.activeUserId)
  if (!changed && !forceReconnect) return
  cancelRecording()
  view.activeKind = nextKind
  if (nextKind === 'private') view.activeUserId = nextUserId
  try {
    sessionStorage.setItem('aurabot.sandbox.room', view.activeKind)
    sessionStorage.setItem('aurabot.sandbox.actor', view.activeUserId)
  } catch {}
  input.value = ''
  editor.files = []
  showFiles()
  editor.cursor = -1
  setQuote()
  suggestions.hidden = true
  editor.commandRequest++
  editor.catalog = []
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
    editor.commandRequest++
    return
  }
  if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
  const items = history()
  if (!items.length || (editor.cursor < 0 && e.key === 'ArrowDown')) return
  e.preventDefault()
  if (editor.cursor < 0) {
    editor.draft = input.value
    editor.cursor = items.length
  }
  editor.cursor = Math.max(0, Math.min(items.length, editor.cursor + (e.key === 'ArrowUp' ? -1 : 1)))
  input.value = editor.cursor === items.length ? editor.draft : items[editor.cursor]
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

const earlier = document.querySelector<HTMLButtonElement>('#earlier')!
function trim(row: Element) {
  if (view.menuTrigger && row.contains(view.menuTrigger)) closeMenu()
  rows.delete(row.getAttribute('data-id')!)
  disposeMediaPlayers(row)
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
  disposeMediaPlayers(log)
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
    disposeMediaPlayers(log)
    log.replaceChildren()
    rows.clear()
    view.self = state.self
    document.querySelector('#bot-name')!.textContent = view.self.name
    document.querySelector('#bot-id')!.textContent = 'Sandbox · ' + view.self.id

    const batch = document.createDocumentFragment()
    for (const message of state.messages) append(message, false, batch)
    log.append(batch)
    previewLast()
    view.followLatest = true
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
    if (message.direction === 'in' && message.userId === currentActorId()) view.followLatest = true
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
  view.usersList = users.length ? users : [{ id: 'admin', name: 'Admin' }]
  if (selected && view.usersList.some((u) => u.id === selected)) {
    if (openNewPrivate) {
      view.activeKind = 'private'
      view.activeUserId = selected
    } else if (view.activeKind === 'private') {
      view.activeUserId = selected
    }
  }
  if (!view.usersList.some((u) => u.id === view.activeUserId)) view.activeUserId = view.usersList[0].id
  if (!view.usersList.some((u) => u.id === view.groupSpeakerId)) view.groupSpeakerId = view.usersList[0].id
  addUser.disabled = view.usersList.length >= 11
  selectConversation(view.activeKind, view.activeUserId, true)
}
addUser.onclick = async () => {
  addUser.disabled = true
  try {
    const res = await fetch('/_sandbox/users', { method: 'POST' })
    if (!res.ok && res.status !== 409) throw Error()
    const created = res.ok ? await res.json() : null
    clearSearch()
    layout.dataset.chat = 'true'
    await loadUsers(created ? created.id : view.activeUserId, Boolean(created))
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
  if (savedSpeaker) view.groupSpeakerId = savedSpeaker
} catch {}
loadUsers(savedActor).catch(() => {
  status.textContent = '用户列表加载失败'
  connect()
})

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const text = input.value.trim()
  if ((!text && !editor.files.length) || button.disabled) return
  clearSearch()
  const sending = [...editor.files]
  const room = view.activeKind,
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
    editor.commandRequest++
    if (text) {
      try {
        const items = history()
        if (items.at(-1) !== text)
          localStorage.setItem(historyKey(), JSON.stringify([...items, text].slice(-80)))
      } catch {}
    }
    editor.files = editor.files.filter((f) => !sending.includes(f))
    showFiles()
    editor.cursor = -1
    mention.hidden = true
    if (input.value.trim() === text) input.value = ''
    if (!latest.hidden) connect()
    view.followLatest = true
    revealLatest()
    status.textContent = '已发送'
  } catch {
    status.textContent = '发送失败，请重试'
  } finally {
    button.disabled = false
    input.focus()
  }
})
