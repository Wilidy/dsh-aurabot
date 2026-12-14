import { request as httpsRequest } from 'node:https'
import { request as httpRequest } from 'node:http'
import { dataDir, readJson, writeJson } from '../../../../src/core/store/index.ts'

type SiteRequestOptions = Partial<Record<'method' | 'headers' | 'body' | 'timeoutMs', any>>
type BreezeBalanceOptions = Partial<
  Record<'siteUrl' | 'url' | 'timeoutMs' | 'key' | 'email' | 'password' | 'voice', any>
>
type BreezeVoicesOptions = Partial<
  Record<'siteUrl' | 'url' | 'timeoutMs' | 'key' | 'email' | 'password' | 'voice', any>
>
type BreezeLoginOptions = Partial<
  Record<'siteUrl' | 'url' | 'timeoutMs' | 'key' | 'email' | 'password' | 'voice', any>
>
type BreezeLogin2Options = Partial<Record<'log', any>>
type BreezeClaimOptions = Partial<
  Record<'siteUrl' | 'url' | 'timeoutMs' | 'key' | 'email' | 'password' | 'voice', any>
>
type BreezeClaim2Options = Partial<Record<'log' | 'tier', any>>
type ShouldAutoClaimOptions = Partial<
  Record<'siteUrl' | 'url' | 'timeoutMs' | 'key' | 'email' | 'password' | 'voice', any>
>
type AutoClaimOnceOptions = Partial<
  Record<'siteUrl' | 'url' | 'timeoutMs' | 'key' | 'email' | 'password' | 'voice', any>
>
type AutoClaimOnce2Options = Partial<Record<'log', any>>

const DEFAULT_SITE = 'https://breezeblue.ai'
const DEFAULT_BASE = 'https://api.breeze.blue'
const DAY_MS = 24 * 3600 * 1000

const CLAIM_GAP_MS = 20 * 3600 * 1000

const sessionFile = () => dataDir('breeze-session.json')
const siteOf = (c) => String(c?.siteUrl || DEFAULT_SITE).replace(/\/+$/, '')
const baseOf = (c) => String(c?.url || DEFAULT_BASE).replace(/\/+$/, '')
const timeoutOf = (c) => Number(c?.timeoutMs) || 20000

const siteHeaders = (c, extra = {}) => ({
  origin: siteOf(c),
  referer: siteOf(c) + '/app/studio',
  ...extra,
})

interface SiteResponse {
  status: number
  headers: Record<string, any>
  text: string
  json: any
  cookies: string[]
  location?: string
}

function siteRequest(
  url,
  { method = 'GET', headers = {}, body = null, timeoutMs = 20000 }: SiteRequestOptions = {},
): Promise<SiteResponse> {
  return new Promise((resolve, reject) => {
    let target
    try {
      target = new URL(url)
    } catch (error) {
      reject(new Error('站点地址不对：' + url))
      return
    }
    const send = target.protocol === 'http:' ? httpRequest : httpsRequest
    const payload = body == null ? null : typeof body === 'string' ? body : JSON.stringify(body)
    const req = send(
      target,
      {
        method,
        headers: {
          accept: 'application/json',
          ...headers,
          ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json = {}
          try {
            json = JSON.parse(text)
          } catch (error) {
            json = {}
          }

          const cookies = (res.headers['set-cookie'] || [])
            .map((v) => String(v).split(';')[0].trim())
            .filter(Boolean)
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            text,
            json,
            cookies,
            location: res.headers.location,
          })
        })
      },
    )
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`站点请求超时（${timeoutMs}ms）`)))
    req.on('error', (error) => reject(new Error(`连不上站点：${error.message}`)))
    if (payload) req.write(payload)
    req.end()
  })
}

export function breezeSession() {
  const s = readJson(sessionFile(), null)
  return s && typeof s === 'object' ? s : null
}

export function clearBreezeSession() {
  try {
    writeJson(sessionFile(), {})
  } catch (error) {}
}

export async function breezeBalance(c: BreezeBalanceOptions = {}) {
  const key = String(c.key || '').trim()
  if (!key) return { ok: false, hasKey: false, balance: null, note: '没填 API Key' }
  try {
    const r = await fetch(`${baseOf(c)}/v1/balance`, {
      headers: { 'xi-api-key': key, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutOf(c)),
    })
    if (r.status === 401)
      return { ok: false, hasKey: true, balance: null, note: 'API Key 不对或已撤销' }
    if (!r.ok) return { ok: false, hasKey: true, balance: null, note: `HTTP ${r.status}` }
    const j: any = await r.json().catch(() => ({}))
    const raw = j.balance ?? j.credits ?? j.remaining ?? j?.data?.balance ?? j?.data?.credits
    const n = Number(raw)
    return { ok: true, hasKey: true, balance: Number.isFinite(n) ? n : null, note: '' }
  } catch (error) {
    return { ok: false, hasKey: true, balance: null, note: `连不上：${error.message}` }
  }
}

export async function breezeVoices(c: BreezeVoicesOptions = {}) {
  const key = String(c.key || '').trim()
  if (!key) return { ok: false, message: '还没填 API Key' }
  try {
    const r = await fetch(`${baseOf(c)}/v1/voices`, {
      headers: { 'xi-api-key': key, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutOf(c)),
    })
    if (r.status === 401) return { ok: false, message: 'API Key 不对或已撤销' }
    if (!r.ok) return { ok: false, message: `Breeze 返回 HTTP ${r.status}` }
    const j: any = await r.json().catch(() => ({}))
    const raw = j.voices || j.data || j.items || (Array.isArray(j) ? j : [])
    const voices = raw
      .map((v) => ({
        id: String(v?.voice_id || v?.voiceId || v?.id || ''),
        name: String(v?.name || v?.title || ''),
        origin: String(v?.origin || v?.voice_type || ''),
        desc: String(v?.description || '').slice(0, 80),
        preview: String(v?.preview_url || ''),
      }))
      .filter((v) => v.id)
    return { ok: true, voices }
  } catch (error) {
    return { ok: false, message: `连不上 Breeze：${error.message}` }
  }
}

export async function breezeLogin(c: BreezeLoginOptions = {}, { log }: BreezeLogin2Options = {}) {
  const email = String(c.email || '').trim()
  const password = String(c.password || '')
  if (!email || !password) throw new Error('没填 Breeze 账号（邮箱 / 密码）')
  const r = await siteRequest(`${siteOf(c)}/api/auth/email/continue`, {
    method: 'POST',
    headers: siteHeaders(c, { 'content-type': 'application/json' }),
    body: { email, password },
    timeoutMs: timeoutOf(c),
  })
  if (r.status !== 200) {
    const detail = (r.json?.detail || r.text || '').slice(0, 120)
    const hint =
      r.status === 403
        ? '（Origin 被拒）'
        : r.status === 422
          ? '（密码不对，或新账号要求至少 8 位）'
          : ''
    throw new Error(`Breeze 登录失败 HTTP ${r.status}${hint}：${detail}`)
  }
  if (!r.cookies.length) throw new Error('Breeze 登录没拿到会话 Cookie')
  const cookie = r.cookies.join('; ')
  writeJson(sessionFile(), { cookie, email, loginAt: Date.now() })
  log?.info?.('Breeze 已登录，额度领取就绪')
  return cookie
}

export async function breezeClaim(
  c: BreezeClaimOptions = {},
  { log, tier = 'discord' }: BreezeClaim2Options = {},
) {
  const email = String(c.email || '').trim()
  if (!email || !c.password) throw new Error('没填 Breeze 账号（邮箱 / 密码）')
  let session = breezeSession()
  const send = async (which) => {
    if (!session?.cookie) session = { ...(session || {}), cookie: await breezeLogin(c, { log }) }
    return siteRequest(`${siteOf(c)}/api/credits/daily-claim`, {
      method: 'POST',
      headers: siteHeaders(c, { 'content-type': 'application/json', cookie: session.cookie }),
      body: { reward_tier: which },
      timeoutMs: timeoutOf(c),
    })
  }
  let used = tier
  let out = await send(used)
  const statusOf = (x) => x.status
  if (statusOf(out) === 401) {
    session = { ...(session || {}), cookie: await breezeLogin(c, { log }) }
    out = await send(used)
  }
  const already = (x) =>
    x.status === 409 ||
    x.json?.already_claimed === true ||
    /already|claimed/i.test(String(x.text || ''))

  if (out.status !== 200 && used !== 'standard' && !already(out)) {
    used = 'standard'
    out = await send(used)
  }
  const { status, json: j, text } = out
  const ok = status === 200 || already(out)
  if (!ok)
    throw new Error(
      `Breeze 领取额度失败 HTTP ${status}：${String(text || JSON.stringify(j)).slice(0, 140)}`,
    )
  const reward = Number(
    j.credits_issued ?? j.reward ?? j.amount ?? j?.data?.reward ?? j?.data?.amount,
  )
  const balance = Number(j.balance ?? j?.data?.balance)
  writeJson(sessionFile(), { ...(session || {}), email, lastClaimAt: Date.now(), lastTier: used })
  const msg =
    j.claimed === true
      ? `领到 ${Number.isFinite(reward) ? reward : '?'} 额度` +
        (Number.isFinite(balance) ? `，当前 ${balance}` : '')
      : already(out)
        ? '今天已经领过了' + (Number.isFinite(balance) ? `（当前 ${balance}）` : '')
        : j.message || j.note || '领完了'
  log?.info?.(`Breeze 领取额度（${used}）：${msg}`)
  return {
    ok: true,
    already: already(out),
    tier: used,
    reward: Number.isFinite(reward) ? reward : null,
    balance: Number.isFinite(balance) ? balance : null,
    message: msg,
  }
}

export function shouldAutoClaim(c: ShouldAutoClaimOptions = {}, now = Date.now()) {
  const b = c.voice?.breeze || {}
  if (c.voice?.engine !== 'breeze') return false
  if (b.mode === 'local') return false
  if (!b.autoClaim) return false
  if (!String(b.email || '').trim() || !b.password) return false
  const last = Number(breezeSession()?.lastClaimAt) || 0
  return now - last >= CLAIM_GAP_MS
}

export async function autoClaimOnce(
  c: AutoClaimOnceOptions = {},
  { log }: AutoClaimOnce2Options = {},
) {
  if (!shouldAutoClaim(c)) return { ok: false, skipped: true }
  try {
    const r = await breezeClaim(c.voice.breeze, { log })
    return { ok: true, ...r }
  } catch (error) {
    log?.warn?.(`Breeze 自动领取额度失败：${error.message}`)
    return { ok: false, message: error.message }
  }
}

const claims = new WeakMap<object, { account: string; task: Promise<unknown>; retryAt: number }>()
export async function claimForSpeech(scope: object, voice, log?) {
  const config = { voice }
  if (!shouldAutoClaim(config)) return
  const account = JSON.stringify([voice.breeze.siteUrl, voice.breeze.email])
  const current = claims.get(scope)
  if (current?.account === account && Date.now() < current.retryAt) return current.task
  const task = autoClaimOnce(config, { log })
  claims.set(scope, { account, task, retryAt: Date.now() + 3600_000 })
  await task
}

export const BREEZE_CLAIM_GAP_MS = CLAIM_GAP_MS
export const BREEZE_DAY_MS = DAY_MS
