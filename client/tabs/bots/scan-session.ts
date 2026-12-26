export interface ScanState {
  phase: 'starting' | 'waiting' | 'scanned' | 'authorized' | 'failed' | 'expired'
  instance?: string
  ticket?: string
  image?: string
  appId?: string
  nickname?: string
  message?: string
}

type Reply = Partial<ScanState> & { ok: boolean }
type Request = (body: { action: 'start' | 'status' | 'cancel'; ticket?: string }) => Promise<Reply>

export function watchScan(request: Request, update: (state: ScanState) => void) {
  let closed = false
  let ticket = ''
  let timer: ReturnType<typeof setTimeout>
  const stop = () => {
    closed = true
    clearTimeout(timer)
    if (ticket) {
      const stale = ticket
      ticket = ''
      void request({ action: 'cancel', ticket: stale }).catch(() => {})
    }
  }
  const fail = (message?: string) => {
    if (!closed) update({ phase: 'failed', message })
    stop()
  }
  const poll = async () => {
    try {
      const result = await request({ action: 'status', ticket })
      if (closed) return
      if (!result?.ok || !result.phase) return fail(result?.message)
      update({ ...result, phase: result.phase, ticket })
      if (result.phase === 'expired' || result.phase === 'failed') return stop()
      if (!result.instance) timer = setTimeout(poll, 1200)
    } catch {
      fail('读取扫码状态失败，请重新获取二维码。')
    }
  }
  async function start() {
    try {
      const result = await request({ action: 'start' })
      if (!result?.ok || !result.ticket) return fail(result?.message)
      ticket = result.ticket
      if (closed) return stop()
      await poll()
    } catch {
      fail('获取二维码失败，请重试。')
    }
  }
  void start()
  return stop
}
