export type PlayerProps = {
  src: string
  video?: boolean
  label?: string
  compact?: boolean
  autoPlay?: boolean
  preload?: 'metadata' | 'none'
  onReady?: () => void
  onError?: () => void
  onPlaying?: (active: boolean) => void
}

const rates = [1, 1.25, 1.5, 2, 0.75]
const clock = (s: number) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0')
const finite = (seconds: number) => Number.isFinite(seconds) ? Math.max(0, seconds) : 0
const bars = [5, 10, 6, 12, 18, 9, 16, 22, 12, 7, 10, 6, 13, 18, 10, 14, 8, 5, 10, 17, 23, 14, 19, 11, 6, 9, 13, 7, 5, 8, 4]
const wave = bars.map((h, i) => 'M' + (2 + i * 4) + ' ' + (14 - h / 2) + 'v' + h).join('')
const paths = {
  play: 'M6 4l13 8-13 8z',
  pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
  retry: 'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
  sound: 'M3 9h4l5-4v14l-5-4H3z M16 9a5 5 0 0 1 0 6 M19 6a9 9 0 0 1 0 12',
  mute: 'M3 9h4l5-4v14l-5-4H3z M16 10l5 5m0-5-5 5',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  expand: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  shrink: 'M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5',
}

export function exclusivePlayback(root: HTMLElement) {
  let active: HTMLMediaElement | null = null
  function play(e: Event) {
    if (!(e.target instanceof HTMLMediaElement)) return
    if (active !== e.target) active?.pause()
    active = e.target
  }
  function release(e: Event) {
    if (active === e.target) active = null
  }
  root.addEventListener('play', play, true)
  root.addEventListener('pause', release, true)
  return () => {
    active?.pause()
    active = null
    root.removeEventListener('play', play, true)
    root.removeEventListener('pause', release, true)
  }
}

function node<K extends keyof HTMLElementTagNameMap>(name: K, cls: string) {
  const el = document.createElement(name)
  el.className = cls
  return el
}

function label(el: HTMLElement, value: string) {
  el.setAttribute('aria-label', value)
  el.dataset.hint = value
}

function button(cls: string) {
  const el = node('button', cls)
  el.type = 'button'
  return el
}

function icon(el: HTMLElement, name: keyof typeof paths) {
  const solid = name === 'play' || name === 'pause'
  el.innerHTML = `<svg width="17" height="17" viewBox="0 0 24 24" fill="${solid ? 'currentColor' : 'none'}"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="${paths[name]}"/></svg>`
}

function range(name: string, step: string) {
  const el = node('input', '')
  el.type = 'range'
  el.min = '0'
  el.max = '1'
  el.step = step
  el.setAttribute('aria-label', name)
  return el
}

function addVolume(controls: HTMLElement, media: HTMLMediaElement) {
  const mute = button('ui-icb')
  const volume = range('音量', '0.01')
  volume.className = 'ab-player-volume'
  const refresh = () => {
    const value = media.muted ? 0 : media.volume
    label(mute, value ? '静音' : '取消静音')
    icon(mute, value ? 'sound' : 'mute')
    volume.valueAsNumber = value
    const percent = Math.round(value * 100) + '%'
    volume.style.setProperty('--level', percent)
    volume.setAttribute('aria-valuetext', percent)
  }
  media.addEventListener('volumechange', refresh)
  mute.onclick = () => {
    const audible = !media.muted && media.volume > 0
    if (!media.volume) media.volume = 1
    media.muted = audible
  }
  volume.oninput = () => {
    media.muted = false
    media.volume = volume.valueAsNumber
  }
  refresh()
  controls.append(mute, volume)
}

function addSpeed(controls: HTMLElement, media: HTMLMediaElement) {
  const speed = button('ab-player-rate')
  speed.dataset.hint = '切换播放速度'
  const refresh = () => {
    speed.textContent = media.playbackRate + '×'
    speed.setAttribute('aria-label', '播放速度 ' + media.playbackRate + ' 倍')
  }
  media.addEventListener('ratechange', refresh)
  speed.onclick = () => { media.playbackRate = rates[(rates.indexOf(media.playbackRate) + 1) % rates.length] }
  refresh()
  controls.append(speed)
}

function addFullscreen(controls: HTMLElement, root: HTMLElement, notice: HTMLElement) {
  const full = button('ui-icb')
  const refresh = () => {
    const active = document.fullscreenElement === root
    label(full, active ? '退出全屏' : '全屏播放')
    icon(full, active ? 'shrink' : 'expand')
  }
  root.onfullscreenchange = refresh
  full.onclick = async () => {
    try {
      if (document.fullscreenElement === root) await document.exitFullscreen()
      else await root.requestFullscreen()
    } catch {
      notice.textContent = '当前窗口不支持全屏'
    }
  }
  refresh()
  controls.append(full)
}

function timeline(controls: HTMLElement, media: HTMLMediaElement, compact: boolean, video: boolean) {
  const waveform = node('span', 'ab-player-wave')
  waveform.setAttribute('aria-hidden', 'true')
  waveform.innerHTML = video ? '<span></span>' :
    `<svg viewBox="0 0 124 28" preserveAspectRatio="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
      <path d="${wave}" opacity=".28"/><path d="${wave}"/></svg>`
  const fill = waveform.querySelector<SVGPathElement | HTMLSpanElement>('path:last-child, span')!
  const elapsed = node('span', 'ab-player-time')
  const total = node('span', 'ab-player-total')
  const seek = range('播放进度', 'any')
  if (compact) controls.append(waveform, elapsed)
  else {
    const track = node('span', 'ab-player-track')
    const timer = node('span', 'ab-player-clock')
    track.append(waveform, seek)
    timer.append(elapsed, total)
    controls.append(track, timer)
    seek.oninput = () => {
      media.currentTime = seek.valueAsNumber
      refresh()
    }
  }
  function refresh() {
    const duration = finite(media.duration)
    const time = media.ended ? 0 : finite(media.currentTime)
    const progress = duration ? Math.min(time / duration, 1) : 0
    if (video) fill.style.transform = 'scaleX(' + progress + ')'
    else fill.style.clipPath = 'inset(0 ' + (100 - progress * 100) + '% 0 0)'
    const value = compact ? (duration ? Math.ceil(Math.max(0, duration - time)) + '″' : '语音') : clock(time)
    if (elapsed.textContent !== value) elapsed.textContent = value
    if (compact) return
    const suffix = ' / ' + (duration ? clock(duration) : '–:––')
    if (total.textContent !== suffix) total.textContent = suffix
    seek.disabled = !duration
    seek.max = String(duration || 1)
    seek.valueAsNumber = Math.min(time, duration)
    seek.setAttribute('aria-valuetext', value + suffix)
  }
  for (const event of ['durationchange', 'timeupdate', 'ended', 'emptied']) media.addEventListener(event, refresh)
  refresh()
}

const disposers = new WeakMap<Element, () => void>()

export function disposeMediaPlayers(container: Element) {
  container.querySelectorAll('.ab-player').forEach(root => disposers.get(root)?.())
}

export function createMediaPlayer(options: PlayerProps) {
  const { src, video = false, compact = false } = options
  const kind = video ? '视频' : '语音'
  const root = node('span', 'ab-player')
  root.setAttribute('role', 'group')
  root.setAttribute('aria-label', kind + '播放器')
  const media = document.createElement(video ? 'video' : 'audio')
  media.preload = options.preload ?? 'none'
  media.autoplay = !!options.autoPlay
  media.hidden = !video
  media.setAttribute('aria-label', options.label || kind)
  const notice = node('span', 'ab-player-error')
  notice.setAttribute('role', 'status')
  const controls = compact ? button('ab-player-compact') : node('span', 'ab-player-controls')
  const glyph = compact ? node('span', 'ab-player-toggle') : button('ui-icb ab-player-toggle')
  const toggle = compact ? controls : glyph
  controls.append(glyph)
  root.append(media, controls, notice)
  if (compact) root.dataset.compact = 'true'
  if (media instanceof HTMLVideoElement) {
    root.dataset.video = 'true'
    media.playsInline = true
    media.onclick = () => toggle.click()
  }
  timeline(controls, media, compact, video)
  if (!compact) {
    addVolume(controls, media)
    addSpeed(controls, media)
    const download = node('a', 'ab-player-save')
    download.href = src
    download.download = options.label || ''
    download.target = '_blank'
    download.rel = 'noopener noreferrer'
    label(download, '下载' + kind)
    icon(download, 'download')
    controls.append(download)
    if (video) addFullscreen(controls, root, notice)
  }
  const lifetime = new AbortController()
  const signal = lifetime.signal
  let failed = false
  function refresh() {
    const playing = !failed && !media.paused && !media.ended
    if (playing) root.dataset.playing = 'true'
    else delete root.dataset.playing
    delete root.dataset.loading
    label(toggle, (failed ? '重新加载' : playing ? '暂停' : '播放') + kind)
    icon(glyph, failed ? 'retry' : playing ? 'pause' : 'play')
  }
  toggle.onclick = async () => {
    notice.textContent = ''
    if (!failed && !media.paused) return media.pause()
    if (failed) {
      failed = false
      media.load()
      refresh()
    }
    try {
      await media.play()
    } catch (error) {
      if (signal.aborted || error.name === 'AbortError' || media.error) return
      notice.textContent = '播放未开始，请重试'
      refresh()
    }
  }
  media.addEventListener('canplay', () => {
    delete root.dataset.loading
    options.onReady?.()
  }, { signal, once: true })
  media.addEventListener('waiting', () => { root.dataset.loading = 'true' }, { signal })
  media.addEventListener('playing', () => { delete root.dataset.loading }, { signal })
  for (const event of ['play', 'pause', 'ended', 'error']) {
    media.addEventListener(event, () => {
      if (event === 'error') {
        failed = true
        notice.textContent = kind + '加载失败，请重试'
      }
      refresh()
      options.onPlaying?.(!!root.dataset.playing)
      if (event === 'error') options.onError?.()
    }, { signal })
  }
  refresh()
  media.src = src
  function dispose() {
    disposers.delete(root)
    lifetime.abort()
    media.pause()
    media.removeAttribute('src')
    media.load()
    root.remove()
  }
  disposers.set(root, dispose)
  return { root, media, dispose }
}
