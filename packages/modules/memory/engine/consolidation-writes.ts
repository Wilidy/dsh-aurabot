import { isMemoryConflict } from './store/store.ts'

export interface ConsolidationState {
  forgetVersion(): number
  closed(): boolean
  begin(): void
  commit(): void
  end(): void
  checkpoint?(): Promise<void>
  refresh?(): void
}

export const CONFLICT_RETRIES = 4

export function createConsolidationWrites(shared: ConsolidationState, log) {
  async function flush() {
    if (!shared.checkpoint) return true
    try {
      await shared.checkpoint()
      return true
    } catch (error) {
      if (!isMemoryConflict(error)) throw error
      shared.refresh?.()
      log.debug?.('后台整理有一部分改动和别的操作冲突，已丢弃，按最新记忆继续')
      return false
    }
  }

  async function persist<T>(apply: () => T): Promise<T> {
    if (!shared.checkpoint) return apply()
    await flush()
    for (let attempt = 0; ; attempt++) {
      const value = apply()
      try {
        await shared.checkpoint()
        return value
      } catch (error) {
        shared.refresh?.()
        if (!isMemoryConflict(error) || attempt >= CONFLICT_RETRIES) throw error
      }
    }
  }

  return { persist, flush }
}
