export function watchTouchDrag(row: HTMLElement, dragging: () => boolean) {
  const move = (event: TouchEvent) => {
    if (event.cancelable && event.touches.length === 1 && dragging()) event.preventDefault()
  }
  row.addEventListener('touchmove', move, { passive: false })
  return () => row.removeEventListener('touchmove', move)
}
