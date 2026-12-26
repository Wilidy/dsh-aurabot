export const faNum = (n: number) => n.toLocaleString('zh-CN')
export const faDuration = (sec: number) => {
  const s = Math.max(0, Math.round(sec))
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
}
export const faText = (s: string | null | undefined) => s ?? ''
