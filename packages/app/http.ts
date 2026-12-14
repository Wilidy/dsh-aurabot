import { encodeResponse } from '../../src/core/net/http-compress.ts'
import { bindHostPeer, isHostOwner } from '../../src/core/runtime/host-owner.ts'
import { redact } from '../../src/core/support/log/redact.ts'

export interface HttpOptions {
  ctx: any
  getConfig: () => any
  log: any
  prefix: string
  getMods: () => {
    routeAccess: (path: string, method?: string) => string | null
    handle: (path: string, req: any, res: any) => unknown
  } | null
}

export type RouteOptions = Partial<Record<'skipHostCheck', any>>

const offlineRoutes = new Set([
  '/avatar', '/panel/v1/rollback',
  '/state', '/save', '/usage', '/panel/bootstrap', '/panel/config', '/panel/state',
  '/panel/pulse', '/panel/machine', '/panel/browser', '/panel/secret', '/panel/bots',
  '/panel/connections', '/panel/adapters', '/panel/console-addresses', '/panel/lan-console',
  '/modules', '/modules/builtins', '/logs', '/logs/files', '/logs/tail',
])
const disabled = () => ({ ok: false, code: 'DISABLED', message: '机器人总开关已关闭，请先在概览中开启' })

export function createHttp({ ctx, getConfig, log, prefix, getMods }: HttpOptions) {
  const send = (res, code, body, type = 'application/json; charset=utf-8', req = null) => {
    try {
      const { payload, encoding } = encodeResponse(
        body,
        type,
        req?.headers?.['accept-encoding'] || '',
      )
      res.statusCode = code
      res.setHeader?.('content-type', type)
      res.setHeader?.('cache-control', 'no-store')
      if (encoding) {
        res.setHeader?.('content-encoding', encoding)
        res.setHeader?.('vary', 'accept-encoding')
      }
      res.end?.(payload)
    } catch (error) {}
  }
  const readBody = async (req): Promise<Record<string, any>> => {
    let s = ''
    try {
      for await (const c of req) s += c
    } catch (error) {}
    try {
      return JSON.parse(s || '{}')
    } catch (error) {
      return {}
    }
  }

  const readRaw = async (req, max) => {
    const parts = []
    let n = 0
    for await (const c of req) {
      const b = Buffer.isBuffer(c) ? c : Buffer.from(c)
      n += b.length
      if (n > max) throw new Error(`文件太大了（最多 ${Math.round(max / 1024 / 1024)}MB）`)
      parts.push(b)
    }
    return Buffer.concat(parts)
  }
  const query = (req) => {
    try {
      return Object.fromEntries(new URL(req.url, 'http://x').searchParams)
    } catch (error) {
      return {}
    }
  }

  const answer = async (req, res, fn) => {
    try {
      const r = await fn()
      if (r !== undefined)
        send(res, res.statusCode || 200, r, 'application/json; charset=utf-8', req)
    } catch (error) {
      send(
        res,
        200,
        { ok: false, message: redact(String(error && error.message ? error.message : error)) },
        'application/json; charset=utf-8',
        req,
      )
    }
  }

  const isLoopbackAddr = (ip) => {
    const s = String(ip || '')
    return (
      s === '::1' ||
      s === '127.0.0.1' ||
      s === '::ffff:127.0.0.1' ||
      /^127\./.test(s) ||
      s.startsWith('::ffff:127.')
    )
  }
  const normAddr = (ip) =>
    String(ip || '')
      .trim()
      .replace(/^::ffff:/i, '')
      .replace(/^\[|\]$/g, '')
  const requestIsLocal = (req) => {
    const sock = normAddr(req?.socket?.remoteAddress || req?.connection?.remoteAddress || '')
    return !sock || isLoopbackAddr(sock)
  }

  const lanOwner = (req) => {
    const address = getConfig()?.consoleNetwork?.host
    const local = normAddr(req?.socket?.localAddress)
    if (!local || address !== '0.0.0.0' || stripHostPort(req.headers?.host) !== local) return false
    return isHostOwner(ctx, req)
  }
  const ADMIN_EXEMPT_PREFIXES = [prefix + '/ext/', prefix + '/asset/', prefix + '/open/']
  const panelBlocked = (req, res, force = false) => {
    let path = ''
    try {
      path = new URL(req.url, 'http://x').pathname
    } catch {
      return false
    }
    if (!path.startsWith(prefix + '/') && path !== prefix) return false
    if (!force && ADMIN_EXEMPT_PREFIXES.some((p) => path.startsWith(p))) return false
    if (requestIsLocal(req) || lanOwner(req)) return false
    log.warn(`管理接口拒绝远端访问：${path}`)
    send(res, 403, {
      ok: false,
      message: isLoopbackAddr(getConfig()?.consoleNetwork?.host || '127.0.0.1')
        ? '管理接口只允许本机访问'
        : '局域网管理需要使用已登录的 DSH 控制台',
    })
    return true
  }
  const normalizeHost = (raw) =>
    String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.$/, '')
  const stripHostPort = (raw) => String(raw || '').replace(/:\d+$/, '')
  const localHost = (raw) => {
    const h = normalizeHost(raw)
    return Boolean(h) && (h === 'localhost' || h.endsWith('.localhost') || isLoopbackAddr(h))
  }
  const originAllowed = (hostname) => localHost(hostname)

  const hostAllowedForAdmin = (hostRaw) => localHost(stripHostPort(hostRaw))

  const adminHostBlocked = (req, res) => {
    const hostHeader = String(req.headers?.host || '')
    if (hostAllowedForAdmin(hostHeader) || lanOwner(req)) return false
    log.warn(`管理接口拒绝异常 Host：${hostHeader}`)
    send(res, 403, { ok: false, message: '管理接口只接受本机回环或 localhost' })
    return true
  }

  const csrfBlocked = (req, res) => {
    const method = String(req.method || 'GET').toUpperCase()
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false
    const site = String(req.headers?.['sec-fetch-site'] || '')
      .trim()
      .toLowerCase()
    if (site && !['same-origin', 'same-site', 'none'].includes(site)) {
      log.warn(`CSRF 拒绝（Sec-Fetch-Site=${site}）：${req.method} ${req.url}`)
      send(res, 403, { ok: false, message: '跨站请求被拒绝（Sec-Fetch-Site 不符）' })
      return true
    }
    const origin = String(req.headers?.origin || '').trim()
    if (origin) {
      let host = ''
      try {
        host = new URL(origin).hostname
      } catch {}
      if (!originAllowed(host) && !lanOwner(req)) {
        log.warn(`CSRF 拒绝（Origin=${origin}）：${req.method} ${req.url}`)
        send(res, 403, { ok: false, message: '跨站请求被拒绝（Origin 不在同源白名单）' })
        return true
      }
    }
    return false
  }

  const route = (path, handler, opts: RouteOptions = {}) =>
    ctx.effect(
      () =>
        ctx.webServer.register({
          kind: 'exact',
          path: prefix + path,
          handler: (req, res, peer) =>
            answer(req, res, () => {
              bindHostPeer(req, peer)
              if (panelBlocked(req, res)) return undefined
              if (!opts.skipHostCheck && adminHostBlocked(req, res)) return undefined
              if (csrfBlocked(req, res)) return undefined
              if (getConfig().enabled === false && !offlineRoutes.has(path)) return disabled()
              return handler(req, res)
            }),
        }),
      `aurabot: 路由 ${path}`,
    )
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: prefix,
        handler: (req, res, peer) =>
          answer(req, res, () => {
            bindHostPeer(req, peer)
            let path = ''
            try {
              path = new URL(req.url, 'http://x').pathname
            } catch (error) {}

            if (csrfBlocked(req, res)) return undefined
            const admin = getMods().routeAccess(path, req.method) === 'panel'
            if (panelBlocked(req, res, admin) || (admin && adminHostBlocked(req, res)))
              return undefined
            if (getConfig().enabled === false) return disabled()
            return getMods().handle(path, req, res)
          }),
      }),
    'aurabot: 模块接口',
  )

  return {
    send,
    readBody,
    readRaw,
    query,
    answer,
    route,
    panelBlocked,
    adminHostBlocked,
    csrfBlocked,
    isLoopbackAddr,
  }
}
