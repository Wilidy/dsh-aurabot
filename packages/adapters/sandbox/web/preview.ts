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

export function previewKind(type: string, attrs: Record<string, unknown>, pathname: string) {
  if (type !== 'file') return type
  const mime = String(attrs.mime || attrs['mime-type'] || '').toLowerCase().split(';')[0].trim()
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('audio/')) return 'voice'
  if (mime && mime !== 'application/octet-stream') return 'file'
  for (const name of [String(attrs.name || attrs.title || ''), pathname]) {
    if (/\.(?:mp4|m4v|webm|ogv|mov)$/i.test(name)) return 'video'
    if (/\.(?:png|jpe?g|webp|gif|avif)$/i.test(name)) return 'image'
    if (/\.(?:mp3|wav|m4a|ogg|flac|aac)$/i.test(name)) return 'voice'
  }
  return 'file'
}
