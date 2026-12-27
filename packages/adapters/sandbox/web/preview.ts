export function showOriginal(url: string, container: Element = document.body) {
  const dialog = document.createElement('dialog')
  dialog.className = 'ab-original'
  dialog.setAttribute('aria-label', '查看原图')
  const close = document.createElement('button')
  close.textContent = '×'
  close.setAttribute('aria-label', '关闭原图')
  close.onclick = () => dialog.close()
  const image = document.createElement('img')
  image.referrerPolicy = 'no-referrer'
  image.alt = '原图'
  image.decoding = 'async'
  image.onerror = () => image.replaceWith('原图加载失败，附件可能已过期')
  image.onclick = () => image.classList.toggle('actual-size')
  dialog.onclick = e => { if (e.target === dialog) dialog.close() }
  dialog.onclose = () => dialog.remove()
  dialog.append(image, close)
  container.append(dialog)
  dialog.showModal()
  image.src = url
  return () => dialog.close()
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
