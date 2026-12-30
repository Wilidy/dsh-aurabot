export type NoticeAction = { label: string; run: () => unknown }
export type Notice = { id: number; text: string; action?: NoticeAction; kind: 'ok' | 'err' | 'warn' | 'info' }

export function createFeedback() {
  let serial = 0
  let list: Notice[] = []
  const listeners = new Set<(rows: Notice[]) => void>()
  function update(rows: Notice[]) {
    list = rows
    for (const listener of listeners) listener(list)
  }
  return {
    read: () => list,
    subscribe(listener: (rows: Notice[]) => void) {
      listeners.add(listener)
      listener(list)
      return () => { listeners.delete(listener) }
    },
    dismiss(id: number) {
      if (list.some(item => item.id === id)) update(list.filter(item => item.id !== id))
    },
    toast(message: unknown, style?: string, action?: NoticeAction) {
      const text = String(message ?? '').trim()
      if (!text) return
      const kind = style === 'err' || style === 'ok' || style === 'warn' ? style
        : /失败|出错|没成功|不能|读不到|连不上/.test(text) ? 'err' : 'info'
      const other = list.filter(item => !(action && item.action) && (item.text !== text || item.kind !== kind))
      update([{ id: ++serial, text, kind, ...(action && { action }) }, ...other.slice(0, 2)])
    },
  }
}
