import { networkInterfaces } from 'node:os'
import { isLanAddress } from '../../../../src/core/runtime/host-owner.ts'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

interface PocketStatus {
  proxyRunning: boolean
  lanEnabled: boolean
  lanAuthEnabled: boolean
  lanUrl: string
  lanCandidates?: string[]
  proxyPort: number
  dshPort: number
}

export async function detectLanConsole(server, instanceId: string, req: IncomingMessage) {
  const addresses = Object.values(networkInterfaces())
    .flat()
    .filter((row) => row && !row.internal && isLanAddress(row.address))
    .map((row) => row.address)
  const entry = (origins: string[], provider: string, access: 'pocket-pin' | 'pocket-no-pin') => ({
    urls: origins.map((origin) => origin + '/?aurabotTab=global'),
    provider,
    access,
  })
  const options = () => ({ redirect: 'manual' as const, signal: AbortSignal.timeout(1800) })

  try {
    const origin = new URL(server.getOrigin())
    const authority = req.headers.host
    const localAlias = ['localhost', '127.0.0.1', '[::1]'].some(
      (host) => authority === host + ':' + server.port,
    )
    const host =
      localAlias && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
        ? authority
        : origin.host
    const method = 'pocket.status',
      rpcId = randomUUID()
    const response = await fetch(new URL('/dsh-pocket/' + method, origin), {
      ...options(),
      method: 'POST',
      headers: { host, 'content-type': 'application/json', cookie: req.headers.cookie || '' },
      body: JSON.stringify({ rpcId, method, payload: {} }),
    })
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel()
      return null
    }
    const reply = (await response.json()) as {
      rpcId?: string
      result?: { ok: boolean; value?: PocketStatus }
    }
    if (reply?.rpcId !== rpcId || reply.result?.ok !== true) return null
    const status = reply.result.value
    if (
      status?.proxyRunning !== true ||
      status.lanEnabled !== true ||
      status.dshPort !== server.port
    )
      return null
    const url = new URL(status.lanUrl)
    if (
      url.protocol !== 'http:' ||
      url.username ||
      url.password ||
      Number(url.port || 80) !== status.proxyPort
    )
      return null
    const candidates = new Set([url.hostname, ...(status.lanCandidates ?? [])])
    const verified = await Promise.all(
      [...candidates]
        .filter((ip) => addresses.includes(ip))
        .map(async (ip) => {
          const origin = 'http://' + ip + ':' + status.proxyPort
          try {
            const probe = await fetch(
              origin + (status.lanAuthEnabled ? '/?aurabotTab=global' : '/aurabot/login'),
              options(),
            )
            try {
              if (
                status.lanAuthEnabled === false &&
                probe.headers.get('x-aurabot-instance') === instanceId &&
                [302, 401].includes(probe.status)
              )
                return origin
              if (
                status.lanAuthEnabled &&
                probe.status === 200 &&
                probe.headers.get('content-type')?.includes('text/html')
              ) {
                const html = await probe.text()
                if (
                  html.includes('<title>DSH Pocket · 访问验证</title>') &&
                  html.includes('action="/pocket-login"')
                )
                  return origin
              }
            } finally {
              await probe.body?.cancel().catch(() => {})
            }
          } catch {}
          return null
        }),
    )
    const origins = verified.filter((origin) => origin !== null)
    return origins.length
      ? entry(origins, 'DSH Pocket', status.lanAuthEnabled ? 'pocket-pin' : 'pocket-no-pin')
      : null
  } catch {
    return null
  }
}
