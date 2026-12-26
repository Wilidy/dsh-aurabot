import { dismissDialog } from './panel-motion.ts'
import { isStoredSecret, readPanelSecret, type SecretField } from '../api/secret.ts'
import { settingsEqual } from './settings-equal.ts'
import { parseFieldJson } from './field-json.ts'

interface DialogOptions {
  title: string
  message: string
  accept?: string
  discard?: string
  destructive?: boolean
  check?: string
  defaultChecked?: boolean
  input?: string
  maxLength?: number
  requiredMessage?: string
}

function openPrompt(dialog: HTMLDialogElement) {
  dialog.setAttribute("data-oa-dialog", "")
  dialog.oncancel = event => {
    event.preventDefault()
    dismissDialog(dialog, () => dialog.close("cancel"))
  }
  const outside = (event: MouseEvent) => {
    if (event.target !== dialog) return false
    const box = dialog.getBoundingClientRect()
    return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom
  }
  let backdrop = false
  dialog.onpointerdown = event => { backdrop = outside(event) }
  dialog.onclick = event => {
    if (backdrop && outside(event)) dismissDialog(dialog, () => dialog.close('cancel'))
    backdrop = false
  }
  dialog.showModal()
}

export function askDialog(
  options: DialogOptions,
): Promise<{ action: string; checked: boolean; value: string }> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog')
    dialog.className = 'ab-dialog'
    dialog.setAttribute('aria-label', options.title)
    const add = (tag: string, text: string, parent: HTMLElement = dialog) => {
      const element = document.createElement(tag)
      element.textContent = text
      parent.append(element)
      return element
    }
    add('h3', options.title)
    if (options.message) add('p', options.message)
    const input = document.createElement('input')
    const finish = (action: string) => {
      if (action === 'accept' && options.requiredMessage && !input.value.trim()) {
        input.setAttribute('aria-invalid', 'true')
        input.focus()
        validation.textContent = options.requiredMessage
        return
      }
      dismissDialog(dialog, () => dialog.close(action))
    }
    const validation = document.createElement('div')
    if (options.input !== undefined) {
      input.value = options.input
      if (options.maxLength) input.maxLength = options.maxLength
      input.className = 'ab-input'
      input.setAttribute('aria-label', options.message || options.title)
      input.onkeydown = event => {
        if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
        event.preventDefault()
        finish('accept')
      }
      dialog.append(input)
      if (options.requiredMessage) {
        input.required = true
        validation.className = 'ab-dialog-validation'
        validation.setAttribute('role', 'alert')
        dialog.append(validation)
        input.oninput = () => {
          if (!input.value.trim()) return
          input.removeAttribute('aria-invalid')
          validation.textContent = ''
        }
      }
    }
    const check = document.createElement('input')
    if (options.check) {
      check.type = 'checkbox'
      check.checked = options.defaultChecked !== false
      add('label', options.check).prepend(check)
    }
    const actions = add('div', '')
    actions.className = 'ab-dialog-actions'
    if (options.discard) actions.className += ' ab-dialog-leave-actions'
    const buttons: Array<[string, string | undefined]> = options.discard
      ? [
          ['discard', options.discard],
          ['accept', options.accept || '确定'],
          ['cancel', '留在此页'],
        ]
      : [
          ['cancel', '取消'],
          ['accept', options.accept || '确定'],
        ]
    const primaryAction = options.discard || options.destructive ? 'cancel' : 'accept'
    let primaryButton: HTMLElement | null = null
    for (const [action, label] of buttons) {
      if (!label) continue
      const button = add('button', label, actions)
      button.setAttribute('type', 'button')
      button.setAttribute('data-ui', 'button')
      button.className = 'ab-btn' + (action === primaryAction ? ' primary' : '')
      if (action === 'accept' && options.destructive) button.className += ' danger'
      button.onclick = () => finish(action)
      if (action === primaryAction) primaryButton = button
    }
    dialog.onclose = () => {
      dialog.remove()
      resolve({
        action: dialog.returnValue || 'cancel',
        checked: check.checked,
        value: input.value,
      })
    }
    const root =
      document.activeElement?.closest('.ab-root') ||
      document.querySelector('.ab-root') ||
      document.body
    root.append(dialog)
    openPrompt(dialog)
    if (options.input !== undefined) {
      input.focus()
      input.select()
    } else (primaryButton || actions.querySelector('button'))?.focus()
  })
}
export async function confirmAction(message: string, options?: Pick<DialogOptions, 'title' | 'accept' | 'destructive'>) {
  return (await askDialog({ title: '确认操作', ...options, message })).action === 'accept'
}
export async function askText(message: string, input: string, requiredMessage?: string) {
  const r = await askDialog({ title: message, message: '', input, requiredMessage })
  return r.action === 'accept' ? r.value : null
}
export async function askSidebarName(input: string) {
  const result = await askDialog({
    title: '修改显示名称', message: '仅在当前浏览器中生效，插件 ID、配置和指令保持不变。留空可恢复原名。', input, maxLength: 64, accept: '保存名称',
  })
  return result.action === 'accept' ? result.value.trim() : null
}
export async function confirmRemoval(name: string, message: string) {
  const result = await askDialog({
    title: '卸载' + name,
    message,
    accept: '确认卸载',
    destructive: true,
    check: '同时清除插件数据和设置',
  })
  return result.action === 'accept' ? result.checked : null
}

export function editJsonDialog(
  title: string,
  initialValue: unknown,
  secret?: SecretField,
  type?: string,
): Promise<{ ok: true; value: unknown } | null> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog')
    dialog.className = 'ab-dialog ab-json-dialog'
    dialog.setAttribute('aria-label', title ? `编辑 JSON · ${title}` : '编辑 JSON')

    const head = document.createElement('div')
    head.className = 'ab-json-dialog-head'
    const h3 = document.createElement('h3')
    h3.textContent = '编辑 JSON'
    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'ab-json-dialog-close'
    closeBtn.setAttribute('aria-label', '关闭')
    closeBtn.textContent = '×'
    closeBtn.onclick = () => dismissDialog(dialog, () => dialog.close('cancel'))
    head.append(h3, closeBtn)
    dialog.append(head)

    const textarea = document.createElement('textarea')
    textarea.className = 'ab-textarea ab-json-editor'
    textarea.setAttribute('aria-label', title ? title + ' 的 JSON 值' : 'JSON 值')
    textarea.spellcheck = false
    textarea.rows = 6
    textarea.autocomplete = 'off'
    const controller = new AbortController()
    dialog.append(textarea)

    const err = document.createElement('p')
    err.className = 'ab-json-dialog-err'
    err.setAttribute('role', 'alert')
    dialog.append(err)

    const actions = document.createElement('div')
    actions.className = 'ab-dialog-actions'

    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.setAttribute('data-ui', 'button')
    copyBtn.className = 'ab-btn'
    copyBtn.textContent = '复制到剪贴板'
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(textarea.value)
        copyBtn.textContent = '已复制'
        setTimeout(() => {
          copyBtn.textContent = '复制到剪贴板'
        }, 1400)
      } catch {
        err.textContent = '复制失败，请手动选中复制。'
      }
    }

    let parsedResult: unknown = undefined
    let committed = false
    const saveBtn = document.createElement('button')
    saveBtn.type = 'button'
    saveBtn.setAttribute('data-ui', 'button')
    saveBtn.className = 'ab-btn primary'
    saveBtn.textContent = '保存更改'
    saveBtn.onclick = () => {
      const result = parseFieldJson(textarea.value, secret ? 'password' : type)
      if (result.error) {
        err.textContent = result.error
        textarea.setAttribute('aria-invalid', 'true')
        textarea.focus()
        return
      }
      parsedResult = result.value
      committed = !secret || !settingsEqual(parsedResult, initialValue)
      if (secret && parsedResult === '') parsedResult = null
      dismissDialog(dialog, () => dialog.close('accept'))
    }

    textarea.oninput = () => {
      textarea.removeAttribute('aria-invalid')
      err.textContent = ''
    }
    actions.append(copyBtn, saveBtn)
    dialog.append(actions)

    dialog.onclose = () => {
      controller.abort()
      textarea.value = ''
      dialog.remove()
      resolve(committed ? { ok: true, value: parsedResult } : null)
    }

    const root =
      document.activeElement?.closest('.ab-root') ||
      document.querySelector('.ab-root') ||
      document.body
    root.append(dialog)
    openPrompt(dialog)
    function display(value: unknown) {
      if (!dialog.open) return
      initialValue = value
      try {
        textarea.value = JSON.stringify(value === undefined ? null : value, null, 2)
      } catch {
        textarea.value = String(value ?? '')
      }
      textarea.placeholder = ''
      textarea.disabled = copyBtn.disabled = saveBtn.disabled = false
      textarea.focus()
      textarea.select()
    }
    if (secret && isStoredSecret(secret.saved, initialValue)) {
      textarea.disabled = copyBtn.disabled = saveBtn.disabled = true
      textarea.placeholder = '正在读取已保存的值…'
      readPanelSecret(secret.source, controller.signal)
        .then(display)
        .catch(() => {
          if (!dialog.open) return
          textarea.placeholder = ''
          err.textContent = '无法读取已保存的值，请检查访问权限后重试。'
        })
    } else display(initialValue)
  })
}
