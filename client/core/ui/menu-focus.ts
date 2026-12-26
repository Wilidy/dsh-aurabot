export function moveMenuFocus(
  event: Pick<KeyboardEvent, 'key' | 'preventDefault' | 'stopPropagation'>,
  menu: HTMLElement | null,
  selector = 'button[role="menuitem"]:enabled',
) {
  const { key } = event
  if (!menu || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return
  const items = Array.from(menu.querySelectorAll<HTMLButtonElement>(selector))
    .filter(node => node.getClientRects().length > 0)
  if (!items.length) return
  event.preventDefault()
  event.stopPropagation()
  const index = items.indexOf(document.activeElement as HTMLButtonElement)
  const backwards = key === 'ArrowUp'
  const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1
    : index === -1 ? (backwards ? items.length - 1 : 0)
      : (index + (backwards ? -1 : 1) + items.length) % items.length
  items[next].focus()
}
