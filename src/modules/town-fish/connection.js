import { isOwnerPrivateChat } from '../../chat/access.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { parseChatId } from '../../gateway/address.js'

const INVITE_CODE = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{24}$/i
const OWNER_ONLY_TOOLS = new Set(['town_world_travel', 'town_garden_inspect', 'town_garden_work', 'town_world_edit', 'town_ride'])

export function townBase(value) {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return ''
    const mount = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')
    return url.origin + mount
  } catch {
    return ''
  }
}

function isPanelJsonPost(req) {
  return req.method === 'POST' && /^application\/json(?:\s*;|$)/i.test(String(req.headers?.['content-type'] || ''))
}

// 旧配置只启用已填好的线路。两边都有令牌时优先沿用接鱼卡片。
// 一旦明确选择，当前线路缺配置或被关闭也不改走另一个角色。
function selected(api, transport) {
  const config = api.config?.() || {}
  const http = transport === 'http' ? api.settings() : config.ext?.['town-fish'] || {}
  const mcp = transport === 'mcp' ? api.settings() : config.ext?.['town-mcp'] || {}
  const enabled = (id, s) => s.enabled !== false && config.modules?.[id]?.enabled !== false
  const ready = (s) => String(s.baseUrl || '').trim() && String(s.credential || '').trim()
  const chooseMcp = !(enabled('town-fish', http) && ready(http)) && String(mcp.baseUrl || '').trim()
  const chosen = http.route || (chooseMcp ? 'mcp' : 'http')
  return transport === chosen && (transport === 'http' ? enabled('town-fish', http) : enabled('town-mcp', mcp))
}

export function isVerifiedOwnerTurn(api, where, originChatId = '') {
  const checkSenders = api?.core?.hub?.turnSendersAllOwner
  if (typeof checkSenders === 'function') {
    return Boolean(where?.sessionId && checkSenders(where.sessionId) === true)
  }
  if (where?.chat?.kind === 'group') return false
  const identity = api?.core?.identity
  return Boolean(
    isOwnerPrivateChat(identity, originChatId)
    || isOwnerPrivateChat(identity, where?.chat),
  )
}

// 一个工具可能先观察再提交，MCP 还会握手和重试。保存新地址、令牌或线路后，
// 中途的请求必须停下。聊天会话会缓存工具实例，所以执行时仍要查一次。
export function townConnection(api, transport) {
  const scope = new AsyncLocalStorage()
  let closed = false
  api.onDispose?.(() => { closed = true; scope.disable() })
  const settings = () => scope.getStore() || api.settings()
  function active() {
    if (closed || !selected(api, transport)) return false
    const initial = scope.getStore()
    const current = api.settings()
    return !initial || (current.baseUrl === initial.baseUrl && current.credential === initial.credential && current.mcpPath === initial.mcpPath
      && current.ownerTarget === initial.ownerTarget)
  }
  async function verifyExecution(overrideGuard = null) {
    if (!active()) return changedConnection()
    const guard = overrideGuard || scope.getStore()?.__guard
    if (guard) {
      const { where, toolName, fromWudu, originChatId } = guard
      const needsOwner = fromWudu || OWNER_ONLY_TOOLS.has(toolName)
      if (needsOwner && !isVerifiedOwnerTurn(api, where, originChatId)) {
        return {
          ok: false,
          message: fromWudu
            ? '只有主人才能在雾都频道指挥我行动'
            : '只有主人才能指挥我切换世界或打理庭院',
        }
      }
      if (fromWudu && typeof api.core?.verifyWuduToolScope === 'function') {
        const valid = await api.core.verifyWuduToolScope(originChatId)
        if (valid !== true || !active()) return changedConnection()
      }
    }
    return null
  }
  function mount(where, tools, claim) {
    if (where?.chat?.kind === 'system' || !active()) return []
    const { baseUrl, credential } = settings()
    if (!String(baseUrl || '').trim()) return []
    const originChatId = where?.sourceChatId || where?.chat?.chatId || ''
    const fromWudu = where?.sourcePlatform === 'wudu' || parseChatId(originChatId)?.platform === 'wudu'
    if (fromWudu && where?.chat?.kind === 'private') {
      const isOwnerPriv = isOwnerPrivateChat(api.core?.identity, originChatId)
        || isOwnerPrivateChat(api.core?.identity, where?.chat)
        || (api.core?.hub?.isSharedSession?.(where?.sessionId) === true && isVerifiedOwnerTurn(api, where, originChatId))
      if (!isOwnerPriv) return []
    }
    const list = String(credential || '').trim() ? tools : []
    return [...list, ...(claim ? [claim] : [])].map(tool => ({
      ...tool,
      async execute(...args) {
        const guard = { where, toolName: tool.name, fromWudu, originChatId }
        return scope.run({ ...api.settings(), __guard: guard }, async () => {
          const denied = await verifyExecution()
          if (denied) return denied
          return tool.execute(...args)
        })
      },
    }))
  }
  return { active, settings, mount, verifyExecution }
}

export const changedConnection = () => ({ ok: false, message: '接鱼线路或角色已更改，请重新查询角色状态后再操作' })

export function createRequestSignal(timeoutMs, signal) {
  const controller = new AbortController()
  let timedOut = false
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.max(1, Math.floor(timeoutMs)) : 15_000
  const onExternalAbort = () => controller.abort(signal.reason)
  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      return { signal: controller.signal, isTimedOut: () => false, cleanup: () => {} }
    }
    signal.addEventListener('abort', onExternalAbort, { once: true })
  }
  // 正在被 await 的一次性请求超时禁止 .unref?.()，且清理外部监听（Node 22 的 AbortSignal.timeout 为 unref）。
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
  }, ms)
  const cleanup = () => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onExternalAbort)
  }
  return { signal: controller.signal, isTimedOut: () => timedOut, cleanup }
}

export function registerTownPanel(api, moduleId, test) {
  if (!api.route) return
  api.route(`/${moduleId}/test-connection`, async (req) => {
    if (!isPanelJsonPost(req)) {
      return { ok: false, message: '连接测试需要 POST JSON 请求' }
    }
    const draft = await api.core.http.body(req)
    const saved = api.settings()
    const baseUrl = typeof draft?.baseUrl === 'string' ? draft.baseUrl.trim() : ''
    const base = townBase(baseUrl)
    const sameTarget = base && base === townBase(String(saved.baseUrl || '').trim())
    const entered = typeof draft?.credential === 'string' ? draft.credential.trim() : ''
    if (base && !sameTarget && !entered && draft?.credential !== null && saved.credential) {
      return { ok: false, message: '镇服地址已更改，请填写该镇服的角色令牌' }
    }
    const credential = entered || (sameTarget && draft?.credential !== null ? saved.credential : '')
    if (INVITE_CODE.test(credential)) return { ok: false, message: '这是一次性接入码，请切换接入方式后兑换' }
    return test({ baseUrl, credential, mcpPath: draft?.mcpPath ?? saved.mcpPath })
  }, { access: 'panel' })

  api.route(`/${moduleId}/claim`, async (req) => {
    if (!isPanelJsonPost(req)) return { ok: false, message: '兑换接入码需要 POST JSON 请求' }
    const input = await api.core.http.body(req)
    const baseUrl = typeof input?.baseUrl === 'string' ? input.baseUrl.trim() : ''
    const base = townBase(baseUrl)
    if (!base) return { ok: false, message: '镇服地址须为有效的 HTTP 或 HTTPS 地址' }
    const code = typeof input?.code === 'string' ? input.code.trim().toUpperCase() : ''
    if (!INVITE_CODE.test(code)) return { ok: false, message: '请输入 24 位一次性接入码' }

    let result
    try {
      const response = await fetch(base + '/v1/agent/claim', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      })
      if (response.status >= 300 && response.status < 400) return { ok: false, message: '镇服地址发生跳转，请填写跳转后的镇服地址' }
      if (response.status === 404) return { ok: false, message: '接入码无效、已过期或已被使用，请核对镇服地址并重新生成' }
      if (response.status === 403) return { ok: false, message: '镇服拒绝兑换，请检查角色是否已暂停' }
      if (!response.ok) return { ok: false, message: `接入码兑换失败（HTTP ${response.status}）` }
      result = await response.json()
    } catch {
      return { ok: false, message: '未收到兑换结果，请检查镇服地址和网络。接入码已使用时，请重新生成' }
    }
    const credential = result?.data?.token
    if (result?.ok !== true || typeof credential !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(credential)) {
      return { ok: false, message: '镇服未返回有效的角色令牌，请检查镇服地址' }
    }
    try {
      const changedServer = townBase(api.settings().baseUrl) !== base
      const saved = await api.saveSettings({ baseUrl, credential, ...(changedServer && { ownerTarget: '' }) })
      if (saved?.credential !== credential || saved?.baseUrl !== baseUrl) {
        return { ok: false, message: '接入码已兑换，但本机设置未保存，请重新生成接入码' }
      }
    } catch {
      return { ok: false, message: '接入码已兑换，但本机设置未保存，请重新生成接入码' }
    }
    return { ok: true, message: '接入成功，角色令牌已保存' }
  }, { access: 'panel' })
}
