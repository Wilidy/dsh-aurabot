import type { DownloadFetch } from './github-download.ts'

const endpoint = 'https://web-proxy.apifox.cn/api/v1/request'

function fields(headers: Headers, prefix: string) {
  const entries: [string, string][] = []
  for (let i = 0; headers.has(prefix + i); i++) {
    for (const pair of headers.get(prefix + i)!.split(',')) {
      const sep = pair.indexOf('=')
      if (sep <= 0) continue
      const key = pair.slice(0, sep).trim().toLowerCase()
      const value = pair.slice(sep + 1).trim()
      try {
        entries.push([key, decodeURIComponent(value)])
      } catch {
        entries.push([key, value])
      }
    }
  }
  return entries
}

function proxyHeaders(request: Request, url: URL) {
  const headers = new Headers({ 'api-u': url.href, 'api-o0': 'method=' + request.method })
  const target = []
  for (const [key, value] of request.headers) {
    if (/^(authorization|proxy-authorization|cookie|x-api-key|api-.*)$/i.test(key))
      throw Error('请勿向 Apifox 转发凭据或代理控制头')
    if (['host', 'content-length', 'connection', 'transfer-encoding'].includes(key)) continue
    target.push(key + '=' + encodeURIComponent(value))
  }
  if (target.length) headers.set('api-h0', target.join(', '))
  return headers
}

export async function apifoxFetch(fetcher: DownloadFetch, input: string | URL | Request, init?: RequestInit) {
  const request = new Request(input, init)
  request.signal.throwIfAborted()
  const url = new URL(request.url)
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('Apifox 只支持 HTTP(S)')
  url.hash = ''
  const headers = proxyHeaders(request, url)
  const response = await fetcher(endpoint, {
    method: 'POST',
    headers,
    body: request.body ? await request.arrayBuffer() : undefined,
    signal: request.signal,
    credentials: 'omit',
    redirect: 'error',
  })
  const options = new Map(fields(response.headers, 'api-o'))
  const status = Number(options.get('statuscode') || response.headers.get('api-s') || response.status)
  if (response.headers.get('api-e') || !Number.isInteger(status) || status < 200 || status > 599) {
    await response.body?.cancel()
    throw Error('Apifox 请求上游失败')
  }
  if (!response.ok) return response
  const upstream = new Headers()
  if (response.headers.has('api-h0')) {
    for (const [name, value] of fields(response.headers, 'api-h')) {
      if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || /[\r\n\0]/.test(value)) continue
      upstream.append(name, value)
    }
  } else {
    for (const [name, value] of response.headers) {
      if (!name.startsWith('api-')) upstream.append(name, value)
    }
  }
  const noBody = request.method === 'HEAD' || [204, 205, 304].includes(status)
  if (noBody) await response.body?.cancel()
  const statusText = options.get('statustext') || ''
  return new Response(noBody ? null : response.body, {
    status,
    statusText: /^[\x20-\x7e]*$/.test(statusText) ? statusText : '',
    headers: upstream,
  })
}
