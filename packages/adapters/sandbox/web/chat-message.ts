import { showOriginal } from './preview.ts'
import { feedRow } from './feed-row.ts'
import type { SandboxMessage } from '../protocol.ts'
import type { Element as MessageElement } from '../../../../src/types/core/element.ts'
import { log, input, view, closeMenu, setQuote, query, status, rows, match } from './chat-view.ts'

declare const markdownit: (options: { html: boolean }) => { render(source: string): string }
const markdown = markdownit({ html: false })

function markdownSource(node: MessageElement): string {
  if (node.type === 'text') return String(node.attrs.content ?? '')
  if (node.type === 'br') return '\n'
  return (node.children ?? []).map(markdownSource).join('')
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
  image.dataset.hint = '查看原图'
  image.ariaDescription = '查看原图'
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
        '@' + (attrs.id === view.self.id ? view.self.name : String(attrs.name || attrs.id || ''))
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

export function append(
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
    view.menuTrigger = actions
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
    view.placeMenu = () => {
      menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4)) + 'px'
      menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4)) + 'px'
    }
    view.placeMenu()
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
  if (view.menuTrigger && previous?.contains(view.menuTrigger)) closeMenu()
  if (previous) previous.replaceWith(row)
  else if (prepend) target.prepend(row)
  else target.append(row)
  rows.set(message.id, row)
}
