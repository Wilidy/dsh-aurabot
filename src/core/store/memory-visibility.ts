export function isSecretMemory(item: { cls?: unknown }) {
  return typeof item?.cls === 'string' && item.cls.trim().toLowerCase() === 'secret'
}
