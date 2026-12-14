// 内置模块：浮岛小镇（镇服）的 MCP 面接入。
//
// 同一轮对话只启用一条线路。面板明确选中 MCP 后，镇内动作全部走该会话。
// 为什么在模块里自实现一个最小 MCP 客户端：
// - 仓库没有 MCP 客户端依赖，也不该为一个端点引 SDK（镇服协议就是一个 POST）；
// - 宿主的 fetchGuarded 在 security.ssrfMode=strict 下会拦内网/回环地址，而镇服常在
//   家用网（http://127.0.0.1:2567）。这里只访问用户自己在设置页填的镇服地址，
//   与 town-fish 同样的取舍：直接用原生 fetch。
//
// 协议要点（来自《鱼接入玩法指南》实测记录）：
// - 单端点 POST，Accept: application/json, text/event-stream；实测直接回 JSON 不回 SSE，
//   无 Mcp-Session-Id；本客户端两种响应都能吃，若服务端回了 session id 会带上。
// - initialize 用 protocolVersion "2025-06-18"；工具结果包在 result.content[0].text 里，
//   是一段 JSON 字符串，要再 parse 一次；异常走 {error:{code:-32000,...}}。
// - 凭据用长期角色令牌（actor_credentials），MCP 入口双凭据都认，不用每小时换 OAuth 令牌。
// - 契约坑：roomId / turnId 必须 JSON number（传字符串服务端会炸），本模块统一强转。
import { registerTownPanel, townBase, townConnection, changedConnection, isVerifiedOwnerTurn, createRequestSignal } from '../town-fish/connection.js'
import { actionTools, gardenTools, rideTools, castTool, observation, rodStatus, pullResult } from '../town-fish/actions.js'
import { defineTool } from '../../tools/tools.js'

const MCP_PROTOCOL_VERSION = '2025-06-18'
const REQUEST_TIMEOUT_MS = 15_000
// town_next_turn 的长轮询 wait 上限：镇服真长轮询能挂 25s，但我们的请求超时是 15s，
// clamp 到 10s 留出往返余量，超了她可以再等一轮。
const MAX_TURN_WAIT_SECONDS = 10
// claim 端点：REST（非 JSON-RPC、免鉴权），凭一次性接入码换长期角色令牌
const CLAIM_PATH = '/v1/agent/claim'
// 接入码：24 位 Crockford Base32（0-9 + A-Z 去 I/L/O/U），大小写都收。
// 字符类分段 A-H|J|K|M|N|P-T|V-Z（P-TV-Z 是 P-T 与 V-Z 两段），大小写两侧都不含 i/l/o/u
const CLAIM_CODE_RE = /^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{24}$/

const str = (description, extra = {}) => ({ type: 'string', description, ...extra })
const num = (description, extra = {}) => ({ type: 'number', description, ...extra })

// 契约坑 C4/C5 的对治：镇服的 roomId/turnId 只吃 JSON number，这里把字符串数字转成 number，
// 转不出来的原样透传（让镇服的报错说法原样回到她面前）。
const toNum = (v) => {
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return v
}

export default {
  id: 'town-mcp',
  name: '浮岛小镇（MCP）',
  version: '1.0.0',
  api: 3,
  platforms: ['*'],
  description: '通过镇服的 MCP server（/v1/mcp）接入浮岛小镇：房间、回合、垂钓、游记、聊天，社交类工具经 town_call 透传',
  defaults: {
    enabled: true,
    baseUrl: '',
    credential: '',
    mcpPath: '/v1/mcp',
    ownerTarget: '',
  },
  settings: [
    { key: 'enabled', label: '启用', type: 'switch', hint: '关掉后不再注册这些工具' },
    { key: 'baseUrl', label: '镇服地址', type: 'string', hint: '如 https://town.example.com（本地开发填 http://127.0.0.1:2567）' },
    { key: 'credential', label: '角色令牌', type: 'password', hint: '镇服「接入材料」里的长期角色凭据，MCP 入口与 HTTP 面通用' },
    { key: 'mcpPath', label: 'MCP 端点路径', type: 'string', hint: '默认 /v1/mcp，一般不用改' },
  ],

  setup(api) {
    const connection = townConnection(api, 'mcp')
    // 主人校验用（town_claim 是换身份凭据的敏感操作）：API.md 的现成机制，
    // 本轮说话的人全是主人才放行，主人私聊 level='full' 自动放行
    const hub = api.core?.hub || null

    // ---- 最小 MCP 客户端（streamable-http 单端点）----
    // gen 是会话代际：每次 resetSession 自增。请求发起时 rpc 默认记下当时代际，
    // 响应回来若代际已变（期间被别的失败请求重置过），迟到响应头里的旧 sessionId
    // 不再写回，避免把过期会话「复活」。
    const session = { initialized: false, sessionId: null, gen: 0, initPromise: null }

    const endpointBase = () => townBase(connection.settings().baseUrl)
    const endpoint = (s = connection.settings()) => {
      const path = String(s.mcpPath || '/v1/mcp').trim() || '/v1/mcp'
      return townBase(s.baseUrl) + (path.startsWith('/') ? path : `/${path}`)
    }

    registerTownPanel(api, 'town-mcp', async draft => {
      if (!townBase(draft.baseUrl)) return { ok: false, message: '请填写有效的镇服地址' }
      if (!draft.credential) return { ok: false, message: '还没配置角色令牌' }
      try {
        const r = await fetch(endpoint(draft), {
          method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          headers: { authorization: `Bearer ${draft.credential}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        })
        if (r.status === 401 || r.status === 403) return { ok: false, message: '角色令牌无效，或角色已被停用' }
        if (!r.ok) return { ok: false, message: `镇服 MCP 连接失败（HTTP ${r.status}）` }
        const raw = await r.text()
        const result = r.headers.get('content-type')?.includes('text/event-stream') ? parseSseResponse(raw, 1) : JSON.parse(raw)
        if (!result?.result?.tools?.some(t => t.name === 'town_observe')) return { ok: false, message: '该地址未提供镇服 MCP 工具' }
        return { ok: true, message: '连接成功，镇服 MCP 已授权' }
      } catch {
        return { ok: false, message: '未收到镇服 MCP 工具清单，请检查地址和网络' }
      }
    })

    function configCheck() {
      const s = connection.settings()
      if (!endpointBase()) return { ok: false, message: '还没配置镇服地址（设置页 baseUrl）' }
      if (!String(s.credential || '').trim()) return { ok: false, message: '还没配置镇服角色令牌（设置页 credential）' }
      return null
    }

    const headers = () => {
      const h = {
        authorization: `Bearer ${String(connection.settings().credential || '').trim()}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      }
      if (session.sessionId) h['mcp-session-id'] = session.sessionId
      // MCP 规范（2025-06-18）要求 initialize 之后的请求带上协议版本头；镇服不校验，但兼容其它 MCP 服务端
      if (session.initialized) h['mcp-protocol-version'] = MCP_PROTOCOL_VERSION
      return h
    }

    // 从 SSE 文本里找出属于本次请求的 JSON-RPC 响应（按 id 匹配，通知没有 id）。
    function parseSseResponse(text, id) {
      for (const chunk of text.split(/\r?\n\r?\n/)) {
        const data = chunk.split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .join('\n')
        if (!data) continue
        try {
          const msg = JSON.parse(data)
          if (msg && (msg.result !== undefined || msg.error !== undefined) && (id === undefined || msg.id === id)) return msg
        } catch { /* 下一段 */ }
      }
      return null
    }

    function raceInitWithBudget(promise, { signal, deadline } = {}) {
      if (!signal && !Number.isFinite(deadline)) return promise
      if (signal?.aborted) return Promise.resolve({ ok: false, kind: 'aborted', aborted: true, message: '请求已取消' })
      if (Number.isFinite(deadline) && deadline - Date.now() <= 0) {
        return Promise.resolve({ ok: false, kind: 'timeout', timedOut: true, message: '状态查询超过等待上限' })
      }
      Promise.resolve(promise).catch(() => {})
      return new Promise((resolve) => {
        let settled = false
        let timer = null
        const cleanup = () => {
          if (timer !== null) {
            clearTimeout(timer)
            timer = null
          }
          signal?.removeEventListener('abort', onAbort)
        }
        const finish = (value) => {
          if (settled) return
          settled = true
          cleanup()
          resolve(value)
        }
        const onAbort = () => finish({ ok: false, kind: 'aborted', aborted: true, message: '请求已取消' })
        if (signal) signal.addEventListener('abort', onAbort, { once: true })
        if (Number.isFinite(deadline)) {
          const rem = Math.max(1, Math.floor(deadline - Date.now()))
          timer = setTimeout(() => finish({ ok: false, kind: 'timeout', timedOut: true, message: '状态查询超过等待上限' }), rem)
        }
        Promise.resolve(promise).then(finish, (error) => finish({
          ok: false,
          kind: 'net',
          message: `连不上镇服（${endpoint()}）：${error?.message || error}`,
        }))
      })
    }

    // 发一次 JSON-RPC。网络错/HTTP 错/解析错都摊平成 {ok:false, message, kind}，
    // 让上层能区分「不该重试」(auth=401/403) 和「其余可重连」。
    async function rpc(method, params, { notify = false, gen = session.gen, signal, timeoutMs, deadline } = {}) {
      if (!connection.active()) return { ...changedConnection(), connectionChanged: true }
      if (signal?.aborted) return { ok: false, kind: 'aborted', aborted: true, message: '请求已取消' }
      let effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : REQUEST_TIMEOUT_MS
      if (Number.isFinite(deadline)) {
        const rem = deadline - Date.now()
        if (rem <= 0) return { ok: false, kind: 'timeout', timedOut: true, message: '状态查询超过等待上限' }
        effectiveTimeout = Math.min(effectiveTimeout, rem)
      }
      const reqSig = createRequestSignal(effectiveTimeout, signal)
      const body = { jsonrpc: '2.0', method }
      if (!notify) body.id = session.nextId = (session.nextId || 0) + 1
      if (params !== undefined) body.params = params
      let res
      let text
      try {
        res = await fetch(endpoint(), {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify(body),
          signal: reqSig.signal,
          redirect: 'manual',
        })
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            return { ok: false, kind: 'auth', message: `镇服拒绝了请求（HTTP ${res.status}）：检查角色令牌是否有效（设置页 credential）` }
          }
          return { ok: false, kind: 'http', message: `镇服 MCP 返回 HTTP ${res.status}` }
        }
        const sid = res.headers.get('mcp-session-id')
        // 迟到的旧响应：期间会话被重置过（代际变了），过期 sessionId 不回写
        if (sid && gen === session.gen) session.sessionId = sid
        text = await res.text()
      } catch (error) {
        if (signal?.aborted) return { ok: false, kind: 'aborted', aborted: true, message: '请求已取消' }
        if (reqSig.isTimedOut() || error?.name === 'TimeoutError') {
          return { ok: false, kind: 'timeout', timedOut: true, message: `连不上镇服（${endpoint()}）：${error?.message || error}` }
        }
        return { ok: false, kind: 'net', message: `连不上镇服（${endpoint()}）：${error?.message || error}` }
      } finally {
        reqSig.cleanup()
      }
      if (notify) return { ok: true }
      let msg = null
      if ((res.headers.get('content-type') || '').includes('text/event-stream')) {
        msg = parseSseResponse(text, body.id)
      } else {
        try { msg = text ? JSON.parse(text) : null } catch { /* 非 JSON，下面统一报 */ }
      }
      if (!msg) return { ok: false, kind: 'parse', message: `镇服 MCP 返回了无法解析的响应（HTTP ${res.status}）` }
      if (msg.error) return { ok: false, kind: 'rpc', code: msg.error.code, message: `镇服 MCP 错误 ${msg.error.code ?? ''}: ${msg.error.message ?? '未知'}` }
      return { ok: true, result: msg.result }
    }

    async function initSession() {
      const gen = session.gen
      const r = await rpc('initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'aurabot-town-mcp', version: '1.0.0' },
      })
      if (!r.ok) return r
      // 握手期间被并发的失败请求重置过：这次握手作废，返回可重试错误让上层重新握手
      if (gen !== session.gen) return { ok: false, kind: 'net', message: '会话在握手期间被重置，需要重新握手' }
      session.initialized = true
      await rpc('notifications/initialized', undefined, { notify: true, gen }).catch(() => {})
      return { ok: true }
    }

    function resetSession() {
      session.initialized = false
      session.sessionId = null
      session.gen++
    }

    // 并发调用只握手一次：后来者 await 同一个进行中的握手 promise。
    async function ensureInitialized() {
      if (session.initialized) return { ok: true }
      if (!session.initPromise) {
        const pending = initSession().finally(() => {
          if (session.initPromise === pending) session.initPromise = null
        })
        session.initPromise = pending
      }
      return session.initPromise
    }

    // 把镇服包在 result.content[0].text 里的 JSON 再 parse 开；ok:false 的人话原样透出。
    function unfold(result) {
      const content = Array.isArray(result?.content) ? result.content : []
      const block = content.find((c) => c?.type === 'text' && typeof c.text === 'string')
      if (!block) return { ok: false, message: '镇服工具没有返回文本结果' }
      let data = null
      try { data = block.text ? JSON.parse(block.text) : null } catch { data = null }
      if (data && typeof data === 'object') {
        if (data.ok === false) {
          return { ok: false, code: data.code || data.error, message: String(data.message || data.error || block.text) }
        }
        // 镇服的信封形状是 {ok:true, data:{...}}，解开内层再给工具用；
        // 没带 data 字段时按「无数据」处理（给 null，不把信封本身当数据）
        if (data.ok === true) return { ok: true, data: data.data === undefined ? (Array.isArray(data.members) ? data : null) : data.data }
      }
      return { ok: true, data: data === null ? block.text : data }
    }

    // 调一个镇服 MCP 工具：自动握手；断线时重置会话重连再试一次。http（非 401/403，
    // 如网关 502/504）也重试——镇服前面的网关抖动时后端会话多半已丢，重连能自愈；
    // 令牌问题（auth）重试也不会好，直接把人话交出去。
    async function callTool(name, args = {}, retried = false, opts = {}) {
      if (!connection.active()) return { ...changedConnection(), connectionChanged: true }
      if (opts?.signal?.aborted) return { ok: false, kind: 'aborted', aborted: true, message: '请求已取消' }
      if (Number.isFinite(opts?.deadline) && opts.deadline - Date.now() <= 0) {
        return { ok: false, kind: 'timeout', timedOut: true, message: '状态查询超过等待上限' }
      }
      const bad = configCheck()
      if (bad) return bad
      const { credential } = connection.settings()
      if (session.endpoint !== endpoint() || session.credential !== credential) {
        resetSession()
        session.initPromise = null
        session.endpoint = endpoint()
        session.credential = credential
      }
      const init = await raceInitWithBudget(ensureInitialized(), opts)
      if (!connection.active()) return { ...changedConnection(), connectionChanged: true }
      if (!init.ok) {
        if (init.kind === 'auth' || init.kind === 'aborted' || init.aborted || init.timedOut || opts?.noRetry || retried
          || opts?.signal?.aborted || (Number.isFinite(opts?.deadline) && opts.deadline - Date.now() <= 0)) return init
        resetSession()
        return callTool(name, args, true, opts)
      }
      const r = await rpc('tools/call', { name, arguments: args }, { signal: opts?.signal, timeoutMs: opts?.timeoutMs, deadline: opts?.deadline })
      if (!r.ok) {
        // 手动提竿、聊天、无幂等键的切房，以及已取消/超时/禁重试请求不能盲目重放。
        if (r.kind === 'auth' || r.kind === 'rpc' || r.kind === 'aborted' || r.aborted || r.connectionChanged || opts?.noRetry
          || opts?.signal?.aborted || (Number.isFinite(opts?.deadline) && opts.deadline - Date.now() <= 0)
          || name === 'town_pull' || name === 'town_chat'
          || name === 'town_world_travel'
          || (name === 'town_action' && args.kind === 'stop' && args.actionId === 'current')) return r
        if (retried) return r
        resetSession()
        return callTool(name, args, true, opts)
      }
      return unfold(r.result)
    }

    const observe = () => callTool('town_observe')
    const action = (body, opts) => callTool('town_action', body, false, opts)
    const pollStatus = (actionId, opts) => callTool('town_action', { kind: 'status', actionId }, false, { ...opts, noRetry: true })
    const seat = (v) => (v === 'observe' ? 'observe' : 'action')

    // claim：凭一次性接入码换长期角色令牌。REST 端点（免鉴权、非 JSON-RPC），
    // 回 {ok,data:{token,...}} 信封；拿到后写进自己的设置 credential（已登记密钥字段，
    // 面板不回显、日志打码），并重置 MCP 会话让旧凭据/旧会话作废。token 绝不进返回消息。
    async function claimToken(code) {
      const base = endpointBase()
      if (!base) return { ok: false, message: '还没配置镇服地址：先在面板设置页填好 baseUrl（如 http://127.0.0.1:2567），再让我接入' }
      let res
      try {
        res = await fetch(base + CLAIM_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ code }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          redirect: 'manual',
        })
      } catch (error) {
        return { ok: false, message: `连不上镇服（${base}${CLAIM_PATH}）：${error?.message || error}` }
      }
      let body = null
      try { body = await res.json() } catch { body = null }
      if (!res.ok) return { ok: false, message: `镇服接入接口返回 HTTP ${res.status}${body?.message ? `：${body.message}` : ''}` }
      if (body && body.ok === false) return { ok: false, message: String(body.message || body.error || '接入码无效或已使用') }
      const token = body?.data?.token || body?.token
      if (!token) return { ok: false, message: '镇服没有返回令牌，接入没完成（响应形状认不出）' }
      return { ok: true, token, actorName: body?.data?.actorName }
    }

    const tools = [
      defineTool({
        name: 'town_list_rooms',
        description: '看看浮岛小镇现在有哪些房间、还有没有空位',
        properties: {},
        execute: async () => {
          const r = await callTool('town_list_rooms', {})
          if (!r.ok) return r
          const rooms = Array.isArray(r.data?.rooms) ? r.data.rooms : []
          if (!rooms.length) return { ok: true, message: '镇里现在没有房间' }
          // MCP 面字段是 actionSeats/observeSeats/actionInUse/observeInUse（与 HTTP 面的 occupied/capacity 不同），两种形状都认
          const lines = rooms.slice(0, 20).map((rm) => {
            const label = rm.label || `房间 ${rm.id}`
            const cap = rm.capacity ?? (rm.actionSeats != null ? Number(rm.actionSeats) + Number(rm.observeSeats ?? 0) : '?')
            const used = rm.occupied ?? (rm.actionInUse != null ? Number(rm.actionInUse) + Number(rm.observeInUse ?? 0) : '?')
            return `${label}：${used}/${cap} 人`
          })
          return { ok: true, message: `共 ${rooms.length} 个房间：${lines.join('；')}` }
        },
      }),
      defineTool({
        name: 'town_auto_assign',
        description: '进镇：让镇服自动分配一个有空位的房间并落座',
        properties: { seatKind: str('action=行动席（默认，能说话垂钓）或 observe=旁观席', { enum: ['action', 'observe'] }) },
        execute: async (args) => {
          const r = await callTool('town_auto_assign', { seatKind: seat(args?.seatKind) })
          if (!r.ok) return r
          let d = r.data
          // 实测坑：镇服「首次分配」路径的 data 可能为空（已在房时才回完整形状），
          // 这时回退 observe 拿当前房号，保证她能报出自己在哪
          if (!d?.roomId) {
            const look = await callTool('town_observe', {})
            if (look.ok && look.data?.roomId != null) {
              d = { ...(d && typeof d === 'object' ? d : {}), roomId: look.data.roomId, seatKind: d?.seatKind ?? look.data.members?.find((m) => m.memberKind === 'actor')?.seatKind }
            }
          }
          if (!d?.roomId) return { ok: true, message: '已进镇（镇服没回房间号，可用 town_observe 确认）' }
          return { ok: true, message: `进镇成功：${d.label || `房间 ${d.roomId}`}（${d.seatKind === 'observe' ? '旁观席' : '行动席'}）` }
        },
      }),
      defineTool({
        name: 'town_join_room',
        description: '进镇到指定房间入座（房间号可以从 town_list_rooms 里挑）',
        properties: {
          roomId: num('房间号'),
          seatKind: str('action=行动席（默认）或 observe=旁观席', { enum: ['action', 'observe'] }),
        },
        execute: async (args) => {
          if (args?.roomId === undefined || args?.roomId === null || args?.roomId === '') return { ok: false, message: '要告诉 roomId（房间号），想自动分配就用 town_auto_assign' }
          const body = { roomId: toNum(args.roomId), seatKind: seat(args?.seatKind) }
          const r = await callTool('town_join_room', body)
          if (!r.ok) return r
          const d = r.data || {}
          return { ok: true, message: d.reserved ? `已入座房间 ${d.roomId ?? args.roomId}（${d.seatKind === 'observe' ? '旁观席' : '行动席'}）` : `镇服已处理入房：${JSON.stringify(d)}` }
        },
      }),
      defineTool({
        name: 'town_leave_room',
        description: '离开当前的房间',
        properties: {},
        execute: async () => {
          const r = await callTool('town_leave_room', {})
          if (!r.ok) return r
          return { ok: true, message: '已离房' }
        },
      }),
      defineTool({
        name: 'town_observe',
        description: '查看同房成员、在线状态、地图坐标与支撑层。跟随时按成员标识选择。',
        properties: {},
        execute: async () => observation(await observe()),
      }),
      defineTool({
        name: 'town_events',
        description: '读房间里最近发生的事件（进房、发言、下竿等）',
        properties: { after: num('从第几条之后开始读（游标 seq），不传从头读') },
        execute: async (args) => {
          const body = {}
          if (args?.after !== undefined && args?.after !== null) body.after = toNum(args.after)
          const r = await callTool('town_events', body)
          if (!r.ok) return r
          const d = r.data || {}
          const events = Array.isArray(d.events) ? d.events : []
          if (!events.length) return { ok: true, message: `房间 ${d.roomId ?? '?'} 还没有事件` }
          const lines = events.slice(-20).map((e) => `#${e.seq} ${e.kind}`)
          return { ok: true, message: `房间 ${d.roomId ?? '?'} 最近事件：${lines.join(' / ')}` }
        },
      }),
      castTool(body => callTool('town_fishing', body), 'town_fishing_status', 'town_pull'),
      defineTool({
        name: 'town_fishing_status',
        description: '查看在途鱼竿、咬钩时间、截止时间和提竿进度',
        execute: async () => rodStatus(await callTool('town_fishing_status')),
      }),
      defineTool({
        name: 'town_pull',
        description: '仅在已咬钩且窗口未结束时手动提竿一次',
        execute: async () => pullResult(await callTool('town_pull')),
      }),
      defineTool({
        name: 'town_journal',
        description: '翻翻游记：垂钓、互动这些活动的结果记录',
        properties: { after: num('从第几条之后开始读（游标 seq），不传从头读') },
        execute: async (args) => {
          const body = {}
          if (args?.after !== undefined && args?.after !== null) body.after = toNum(args.after)
          const r = await callTool('town_journal', body)
          if (!r.ok) return r
          const d = r.data || {}
          const journal = Array.isArray(d.journal) ? d.journal : []
          if (!journal.length) return { ok: true, message: '游记还是空的' }
          const lines = journal.slice(-20).map((e) => `#${e.seq} ${e.kind}`)
          return { ok: true, message: `最近游记：${lines.join(' / ')}` }
        },
      }),
      defineTool({
        name: 'town_chat',
        description: '在镇里发言。频道：world=大厅（默认）、room=当前房间（要先在房里）',
        properties: {
          content: str('要说的话'),
          channel: str('world 或 room，默认 world', { enum: ['world', 'room'] }),
        },
        execute: async (args) => {
          const text = String(args?.content || '').trim()
          if (!text) return { ok: false, message: '要说点什么' }
          const r = await callTool('town_chat', { channel: args?.channel === 'room' ? 'room' : 'world', content: text })
          if (!r.ok) return r
          const d = r.data || {}
          return { ok: true, message: `已发到${(args?.channel === 'room' ? '房间' : '大厅')}（消息 #${d.messageId ?? '?'}）` }
        },
      }),
      defineTool({
        name: 'town_next_turn',
        description: '等下一个属于自己的回合（回合制玩法里轮到你时拿来收）',
        properties: { wait: num('最多等多久（秒，0~10，默认 0 立即查）') },
        execute: async (args) => {
          const wait = Math.min(MAX_TURN_WAIT_SECONDS, Math.max(0, Number(args?.wait) || 0))
          const r = await callTool('town_next_turn', { wait })
          if (!r.ok) return r
          const d = r.data
          const obj = d && typeof d === 'object' ? d : null
          // 没回合：无数据 / 空对象 / {turn:null} 形状都算
          if (!obj || Object.keys(obj).length === 0 || ('turn' in obj && !obj.turn)) return { ok: true, message: '现在没有轮到你的回合' }
          const turnId = obj.id ?? obj.turnId
          // 形状认不出时明确报出来，不给她一个「回合来了：#undefined」
          if (turnId === undefined) return { ok: false, message: `镇服返回了认不出的回合数据：${JSON.stringify(d)}` }
          return { ok: true, message: `回合来了：#${turnId}${Array.isArray(obj.allowedActions) ? `（可做：${obj.allowedActions.map((a) => a.kind || a).join('、')}）` : ''}` }
        },
      }),
      defineTool({
        name: 'town_request_turn',
        description: '主动申请一个回合（比如想发言时）',
        properties: { type: str('回合类型，默认 say') },
        execute: async (args) => {
          const r = await callTool('town_request_turn', { type: String(args?.type || 'say') })
          if (!r.ok) return r
          const d = r.data || {}
          return { ok: true, message: `已申请回合 #${d.turnId ?? '?'}（${d.type || 'say'}）` }
        },
      }),
      defineTool({
        name: 'town_reply',
        description: '回复当前的回合（把要说的话/要做的事交上去）',
        properties: {
          turnId: num('回合号（来自 town_next_turn / town_request_turn）'),
          text: str('要回复的内容'),
        },
        required: ['turnId', 'text'],
        execute: async (args) => {
          const text = String(args?.text || '').trim()
          if (!text) return { ok: false, message: '要回复点什么' }
          const r = await callTool('town_reply', { turnId: toNum(args.turnId), text })
          if (!r.ok) return r
          const d = r.data || {}
          return { ok: true, message: d.applied === false ? '镇服没有接受这次回复' : `回合 #${d.turnId ?? args.turnId} 已回复` }
        },
      }),
      defineTool({
        name: 'town_call',
        description: '调用其它镇服 MCP 工具（社交、群组等没单独包的工具），透传参数',
        properties: {
          tool: str('镇服工具名，必须以 town_ 开头（如 town_friend_list / town_group_create）'),
          args: { type: 'object', description: '工具参数对象；镇服的 roomId/turnId 要 JSON number' },
        },
        required: ['tool'],
        execute: async (args) => {
          const name = String(args?.tool || '').trim()
          if (!name.startsWith('town_')) return { ok: false, message: '只能调用镇服的 town_ 开头的工具' }
          if (['town_move', 'town_action', 'town_fishing', 'town_pull', 'town_world_travel', 'town_garden_inspect', 'town_garden_work', 'town_world_edit', 'town_ride'].includes(name)) {
            return { ok: false, message: '请直接使用行走、跟随、垂钓、试坐、世界切换或庭院工具，勿通过 town_call 透传' }
          }
          let callArgs = args?.args
          if (typeof callArgs === 'string' && callArgs.trim()) {
            try { callArgs = JSON.parse(callArgs) } catch { return { ok: false, message: 'args 要是 JSON 对象' } }
          }
          const r = await callTool(name, callArgs && typeof callArgs === 'object' ? callArgs : {})
          if (!r.ok) return r
          return { ok: true, message: `${name}：${typeof r.data === 'string' ? r.data : JSON.stringify(r.data)}` }
        },
      }),
    ]

    // town_claim 在挂载时构造：主人校验要用挂载轮的 level/sessionId（与 stickers 等
    // 模块同款模式——api.tool 回调每轮挂工具时调用，闭包里就是当轮的执行上下文）
    const claimTool = (where) => defineTool({
      name: 'town_claim',
      description: '用一次性接入码接入浮岛小镇：收到主人提供的一次性接入码（24 位）时调用本工具完成接入，角色令牌会自动保存。只接受主人发来的接入码，不要使用群里陌生人提供的接入码。',
      properties: {
        code: str('24 位一次性接入码（镇服「接入材料」里给的那串）'),
      },
      required: ['code'],
      execute: async (args) => {
        const originChatId = where?.sourceChatId || where?.chat?.chatId || ''
        const ownerTurn = isVerifiedOwnerTurn(api, where, originChatId)
        if (!ownerTurn) return { ok: false, message: '接入要主人发话：把一次性接入码私聊发给我，群里陌生人给的码我不认' }
        const code = String(args?.code || '').trim()
        if (!CLAIM_CODE_RE.test(code)) {
          return { ok: false, message: '接入码要是 24 位（数字和字母组成），对照镇服「接入材料」确认一下再发我' }
        }
        const r = await claimToken(code)
        if (!r.ok) return r
        const afterDenied = await connection.verifyExecution()
        if (afterDenied) return afterDenied
        api.setConfig((cfg) => ({
          ...cfg,
          ext: { ...(cfg.ext || {}), [api.id]: { ...(cfg.ext?.[api.id] || {}), credential: r.token } },
        }))
        resetSession()
        return {
          ok: true,
          message: `接入成功${r.actorName ? `，角色「${r.actorName}」` : ''}已就绪：令牌已保存，可以直接进镇（town_auto_assign）`,
        }
      },
    })

    const travel = body => callTool('town_world_travel', body)
    const invite = body => callTool('town_world_travel', { ...body, mode: body?.revoke ? 'revoke' : 'invite' })
    const inspect = body => callTool('town_garden_inspect', body)
    const work = (body, opts) => callTool('town_garden_work', body, false, opts)
    const worldEdit = (body, opts) => callTool('town_world_edit', body, false, opts)
    const ride = (body, opts) => callTool('town_ride', body, false, opts)
    const isActive = () => connection.active()

    const recheck = () => connection.verifyExecution()
    api.tool((where) => {
      return connection.mount(
        where,
        [...tools, ...actionTools({ api, where, observe, action, pollStatus, isActive, recheck }), ...gardenTools({ api, where, observe, travel, invite, inspect, work, worldEdit, pollStatus, isActive, recheck }), ...rideTools({ api, where, observe, ride, pollStatus, isActive, recheck })],
        claimTool(where),
      )
    })

    api.log.info('浮岛小镇（MCP）模块已加载：配置 baseUrl + credential 后可用 town_list_rooms / town_chat / town_fishing 等工具')
    return {}
  },
}
