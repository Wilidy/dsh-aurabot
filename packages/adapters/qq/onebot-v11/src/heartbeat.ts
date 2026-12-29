import { heartbeatMs } from '../../../heartbeat.ts'
import { OneBotError, type createOneBotClient } from './client.ts'

export interface GatewayEvent {
  self_id?: string | number
  notice_type?: string
  status?: { online?: boolean }
  post_type?: string
  meta_event_type?: string
  interval?: number
}

export function startOneBotHeartbeat(
  client: ReturnType<typeof createOneBotClient>,
  account: string,
  seconds: number | undefined,
  warn: (message: string) => void,
) {
  const period = heartbeatMs(seconds)
  const options = { timeoutMs: period, retries: 0 }
  let stopped = false
  let failures = 0
  let loginOnly = false
  let verifyAt = Date.now() + 30_000
  let pushDeadline = 0
  let timer: ReturnType<typeof setTimeout>

  async function probe() {
    if (pushDeadline && Date.now() > pushDeadline) return '网关停止推送心跳'
    if (!loginOnly) {
      try {
        const status = await client.call('get_status', {}, options)
        if (status?.online === false) return 'QQ 账号离线'
        if (status?.good === false) return '网关报告通信异常'
        loginOnly = status?.online !== true && status?.good !== true
      } catch (error) {
        if (!(error instanceof OneBotError) || !(
          [404, 1404].includes(Number(error.data?.retcode)) ||
          /不支持|未实现|unsupported|not (?:found|implemented|supported)|unknown action/i.test(error.message)
        )) throw error
        loginOnly = true
      }
      if (stopped || (!loginOnly && Date.now() < verifyAt)) return ''
    }
    const info = await client.call('get_login_info', {}, options)
    if (stopped) return ''
    const actual = String(info?.user_id ?? '')
    if (!actual || actual === '0') return '无法核对当前登录账号'
    if (actual !== account) {
      client.reconnect('QQ 登录账号已变更，重新核对账号')
      return ''
    }
    verifyAt = Date.now() + 30_000
    return ''
  }

  function schedule(delay: number) {
    timer = setTimeout(tick, delay)
    timer.unref?.()
  }

  async function tick() {
    if (stopped) return
    // A healthy HTTP endpoint does not imply that the event socket is still open.
    if (!client.isConnected()) {
      client.reconnect('OneBot 事件连接已关闭')
      return
    }
    const started = Date.now()
    const reason = await probe().catch(() => '网关心跳请求失败或超时')
    if (stopped) return
    if (reason) {
      failures++
      warn(`OneBot 心跳异常（${failures}/2）：${reason}`)
      if (failures >= 2) {
        client.reconnect(reason)
        return
      }
    } else {
      failures = 0
      client.markHealthy()
    }
    schedule(Math.max(1, period - (Date.now() - started)))
  }

  schedule(period)
  return {
    observe(event: GatewayEvent) {
      if (event.post_type !== 'meta_event' || event.meta_event_type !== 'heartbeat') return
      const interval = Number(event.interval)
      if (Number.isFinite(interval) && interval > 0)
        pushDeadline = Date.now() + Math.max(period, interval) * 3
    },
    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}
