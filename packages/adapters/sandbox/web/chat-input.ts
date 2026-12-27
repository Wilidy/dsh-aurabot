import { microphoneButton } from './microphone.ts'
import { form, input, view, suggestions, query, status } from './chat-view.ts'

const picker = document.querySelector<HTMLInputElement>('#files')!
const tray = document.querySelector<HTMLElement>('#attachments')!
export const mention = document.querySelector<HTMLButtonElement>('#mention')!
export const editor = {
  files: [] as File[],
  cursor: -1,
  draft: '',
  commandRequest: 0,
  catalog: [] as { name: string; description?: string }[],
}
let previews: string[] = []
export const historyKey = () => 'aurabot.sandbox.history.' + query()
export function history(): string[] {
  try {
    const items = JSON.parse(localStorage.getItem(historyKey()) || '[]')
    return Array.isArray(items) ? items : []
  } catch {
    return []
  }
}
export function showFiles() {
  previews.forEach((url) => URL.revokeObjectURL(url))
  previews = []
  tray.replaceChildren()
  editor.files.forEach((file, i) => {
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.textContent = file.name + ' ×'
    remove.ariaLabel = '移除附件 ' + file.name
    remove.dataset.hint = '移除附件'
    if (/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      const img = document.createElement('img')
      img.alt = ''
      img.src = URL.createObjectURL(file)
      previews.push(img.src)
      remove.prepend(img)
    }
    remove.onclick = () => {
      editor.files.splice(i, 1)
      showFiles()
    }
    tray.append(remove)
  })
}
function addFiles(list: FileList | File[] | null) {
  const next = editor.files.concat(Array.from(list || []))
  if (next.length > 5 || next.reduce((n, f) => n + f.size, 0) > 5 * 1024 * 1024) {
    status.textContent = '一次最多发送 5 个附件，共 5 MB'
    return
  }
  editor.files = next
  showFiles()
}
export const cancelRecording = microphoneButton(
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
export const suggest = () => {
  mention.hidden =
    view.activeKind !== 'group' ||
    !view.self.id ||
    !/@[^\s@]*$/.test(input.value.slice(0, input.selectionStart ?? 0))
  mention.textContent = '@' + view.self.name
}
mention.onclick = () => {
  const at = input.selectionStart ?? input.value.length
  input.setRangeText('@' + view.self.name + ' ', input.value.lastIndexOf('@', at - 1), at, 'end')
  mention.hidden = true
  input.focus()
}
export async function showCommands() {
  const version = ++editor.commandRequest
  const match = /^\/([^\s]*)$/.exec(input.value)
  const load = suggestions.hidden
  suggestions.hidden = !match
  suggestions.replaceChildren()
  if (!match) return
  try {
    if (load || !editor.catalog.length) {
      const res = await fetch('/_sandbox/commands?' + query())
      if (!res.ok) throw Error()
      const data = await res.json()
      if (version !== editor.commandRequest) return
      editor.catalog = data
    }
    const items = editor.catalog.filter((c) => c.name.toLowerCase().includes(match[1].toLowerCase()))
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
    if (version === editor.commandRequest) suggestions.textContent = '指令加载失败，请重新输入 /'
  }
}
input.oninput = () => {
  editor.cursor = -1
  suggest()
  void showCommands()
}
try {
  if (sessionStorage.getItem('aurabot.sandbox.room') === 'private') view.activeKind = 'private'
} catch {}
