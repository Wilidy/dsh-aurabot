const API = '/aurabot/api'

const get = (p, signal?: AbortSignal) =>
  fetch(API + p, { cache: 'no-store', signal })
    .then((r) => r.json())
    .catch((e) => ({ ok: false, message: '连不上插件：' + e.message }))

const getCache = new Map()

const CACHE_TTL = 30000

const bustCache = () => getCache.clear()

const getCached = (p, force = false) => {
  const hit = getCache.get(p)
  if (!force && hit && Date.now() - hit.at < CACHE_TTL) return Promise.resolve(hit.data)
  return get(p).then((data) => {
    if (!data || data.ok !== false) getCache.set(p, { at: Date.now(), data })
    return data
  })
}

const post = (p, body?, signal?: AbortSignal) =>
  fetch(API + p, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  })
    .then((r) => r.json())
    .then((data) => {
      if (!data || data.ok !== false) bustCache()
      return data
    })
    .catch((e) => ({ ok: false, message: '连不上插件：' + e.message }))

const clone = (o) => JSON.parse(JSON.stringify(o))

const maskSecretFields = (value, source = null) => {
  const walk = (node, src) => {
    if (!node || typeof node !== 'object') return
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object') walk(v, src && typeof src === 'object' ? src[k] : null)
      if (k.endsWith('Set') && typeof v === 'boolean') {
        const base = k.slice(0, -3)

        if (!base || !Object.hasOwn(node, base)) continue
        if (!source || (src && Object.hasOwn(src, base) && node[base] === src[base]))
          node[base] = ''
      }
    }
  }
  walk(value, source)
  return value
}

const copySecretFlags = (target, source) => {
  const walk = (node, src) => {
    if (!node || typeof node !== 'object' || !src || typeof src !== 'object') return
    for (const [k, v] of Object.entries(src)) {
      if (v && typeof v === 'object') walk(node[k], v)
      else if (k.endsWith('Set') && typeof v === 'boolean') {
        const key = k.slice(0, -3)
        if (Object.hasOwn(node, k) || (key && src[key] === '' && Object.hasOwn(node, key)))
          node[k] = v
      } else if (k.endsWith('Hint') && Object.hasOwn(node, k)) node[k] = v
    }
  }
  walk(target, source)
  return target
}

const inflight = new Map()

const sharedGet = (p) => {
  if (inflight.has(p)) return inflight.get(p)
  const pr = get(p).finally(() => inflight.delete(p))
  inflight.set(p, pr)
  return pr
}

const PANEL_READ_TIMEOUT = 3000

const panelGet = (p, opts) => {
  const timeout = (opts && opts.timeout) || PANEL_READ_TIMEOUT
  const registry = opts && opts.registry
  const ctl = new AbortController()
  if (registry) registry.add(ctl)
  const done = (v) => {
    clearTimeout(timer)
    if (registry) registry.delete(ctl)
    return v
  }
  const timer = setTimeout(() => ctl.abort(), timeout)
  return fetch(API + p, { cache: 'no-store', signal: ctl.signal })
    .then(async (r) => {
      if (r.status === 401 || r.status === 403) {
        const body = await r.json().catch(() => null)
        const reason = ['PANEL_LOCAL', 'PANEL_OWNER'].includes(body?.code)
          ? body.message
          : r.status === 401
            ? 'DSH 会话未通过认证，请重新打开 DSH 控制台后重试。'
            : '请求被拒绝，请检查 DSH 会话、访问地址和代理设置。'
        return done({ ok: false, code: 'AUTH', reason, message: API + p + ' 返回 HTTP ' + r.status + '。' + reason })
      }
      if (r.status === 404)
        return done({
          ok: false,
          code: 'CONNECT',
          message: API + p + ' 返回 HTTP 404。请在 Harness 的「插件」中确认 AuraBot 已启用。如果刚升级了 Harness，请更新 AuraBot 后重启 Harness。',
        })
      const data = await r.json().catch(() => null)
      if (r.status === 503 && data?.code === 'BOOTSTRAPPING')
        return done({
          ok: false,
          code: 'BOOTSTRAPPING',
          bootId: data.bootId,
          message: '插件正在启动',
        })
      if (!r.ok)
        return done({
          ok: false,
          code: 'CONNECT',
          message: API + p + ' 返回 HTTP ' + r.status + '，请检查 Harness 的插件启动日志。',
        })
      if (!data || typeof data !== 'object' || Array.isArray(data))
        return done({
          ok: false,
          code: 'CONNECT',
          message: API + p + ' 未返回预期的 JSON 数据，请检查插件是否已启动。',
        })
      return done(data)
    })
    .catch((e) => {
      if (e && e.name === 'AbortError')
        return done({
          ok: false,
          code: 'TIMEOUT',
          message: '读取超时（' + Math.round(timeout / 1000) + ' 秒），插件还没有应答',
        })
      return done({
        ok: false,
        code: 'CONNECT',
        message: '无法访问 ' + API + p + '（' + (e?.message || e) + '），请检查 Harness 连接。',
      })
    })
}

const sharedPanelGet = (p, opts) => {
  const key = 'panel:' + p
  if (inflight.has(key)) return inflight.get(key)
  const pr = panelGet(p, opts).finally(() => inflight.delete(key))
  inflight.set(key, pr)
  return pr
}

const bustPanelGet = (p) => {
  inflight.delete('panel:' + p)
}

export {
  API,
  get,
  getCache,
  CACHE_TTL,
  bustCache,
  getCached,
  post,
  clone,
  maskSecretFields,
  copySecretFlags,
  inflight,
  sharedGet,
  PANEL_READ_TIMEOUT,
  panelGet,
  sharedPanelGet,
  bustPanelGet,
}
