import { AsyncLocalStorage } from 'node:async_hooks'

interface ToolRequest {
  sessionId: string
  authorized: () => boolean
}

const request = new AsyncLocalStorage<ToolRequest>()
export const currentToolRequest = () => request.getStore()

export async function withToolRequest<T>(sessionId: string, allowed: () => boolean, run: () => Promise<T>) {
  let open = true
  try {
    return await request.run({ sessionId, authorized: () => open && allowed() }, run)
  } finally {
    open = false
  }
}
