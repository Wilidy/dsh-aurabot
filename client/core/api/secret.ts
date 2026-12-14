import { API } from './api.ts'

export type SecretField = { source: object; saved: boolean }

export function isStoredSecret(saved: boolean, value: unknown) {
  return saved && (value === '' || value === undefined)
}

export async function readPanelSecret(source: object, signal?: AbortSignal) {
  const res = await fetch(API + '/panel/secret', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-aurabot-reveal': '1' },
    body: JSON.stringify(source),
    signal,
  })
  const data = await res.json()
  if (!res.ok || !data.ok || data.value === undefined) throw Error('无法读取已保存的值')
  return data.value
}
