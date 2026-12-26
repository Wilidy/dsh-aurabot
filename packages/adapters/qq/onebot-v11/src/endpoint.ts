export function gatewayAddress(value?: string) {
  if (!value) return
  try {
    const url = new URL(value)
    if (!['ws:', 'wss:', 'http:', 'https:'].includes(url.protocol)) return
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const port = Number(url.port || (url.protocol.endsWith('s:') ? 443 : 80))
    if (!host || !port) return
    return {
      host, port, ws: url.protocol.startsWith('ws'), display: url.origin,
      local: host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host),
    }
  } catch {
    return
  }
}

export function oneBotAddressError(settings: {
  connectionMode?: unknown
  wsUrl?: unknown
  httpEnabled?: unknown
  httpUrl?: unknown
}) {
  if (settings.connectionMode === 'notrainmeow') return ''
  const ws = String(settings.wsUrl ?? '').trim()
  if (!ws) return '请填写正向 WebSocket 地址。'
  if (!/^wss?:\/\//i.test(ws) || !gatewayAddress(ws)?.ws || ws.includes('#'))
    return '正向 WebSocket 地址应以 ws:// 或 wss:// 开头，并包含有效主机名。'
  const http = String(settings.httpUrl ?? '').trim()
  if (settings.httpEnabled && (!/^https?:\/\//i.test(http) || gatewayAddress(http)?.ws !== false))
    return 'HTTP 接口地址应以 http:// 或 https:// 开头，并包含有效主机名。'
  return ''
}
