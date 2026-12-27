import { MESSAGE_FORMAT } from '../../chat/reply/format/messages.ts'
import { describeReplyDifferences } from '../../chat/reply/format/platform.ts'
import type { BotLike } from '../../types/adapter/bot.ts'
import { isOwnerRoom, mainRoom, ownerRoom } from '../config/owners.ts'
import { roomOf } from '../bot/room.ts'

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { defineTool, withAuraToolPrefix } from '../../tools/index.ts'
import type { JsonSchemaProp } from '../../tools/index.ts'
import { selfName } from '../../persona/personas.ts'
import type { AurabotConfig } from '../config/index.ts'
import type { AreaLogger } from '../support/log/logger.ts'

const RING = 300

interface BridgeContext {
  provide?: (name: string, service: unknown) => void
  get?: (name: string) => unknown
}

interface BridgeHub {
  deliver(target: string, text: string, options?: { modelReply: boolean }): Promise<unknown>
  runSystemTurn(source: string, label: string, prompt: string): Promise<unknown>
}

interface ModuleStatus {
  id: string
  name: string
  running: boolean
}

interface BridgeModules {
  use(id: string): Record<string, unknown> | null | undefined
  status(): ModuleStatus[]
  dshTools(): unknown[]

  listen<A extends unknown[]>(event: string, fn: (...args: A) => void): () => void
}

interface BridgeOverview {
  connections: Array<{
    platform: string
    id: string
    selfId: string
    status: string
    stage: string
  }>
  config: { enabled: boolean }
  mood?: { label?: string } | null
}

export interface BridgeDeps {
  resolveBot: (id: string, platform: string) => BotLike | undefined
  ctx: BridgeContext
  getConfig: () => AurabotConfig
  setConfig: (cfg: AurabotConfig) => void
  hub: BridgeHub
  mods: BridgeModules
  log: AreaLogger
  version: string

  apiVersion: number
  overview: () => Promise<BridgeOverview>
}

interface BridgeEvent {
  seq: number
  at: number
  type: string
  [key: string]: unknown
}

export interface ActivityEvent {
  kind: 'in' | 'out'
  chatId: string
  userId?: string
  nickname?: string
  text?: string
  reply?: string
}

interface SendArgs {
  target?: string
  text?: string
}

interface ThinkArgs {
  prompt?: string
  to?: string
}

interface CallArgs {
  module?: string
  method?: string
  args?: unknown
}

interface EventsArgs {
  after?: number
  limit?: number
}

const optText = (v: unknown): string | undefined =>
  v === undefined || v === null ? undefined : String(v)

const text = (v: unknown): string => (v === undefined || v === null ? '' : String(v))

export function createBridge({
  ctx,
  getConfig,
  setConfig,
  hub,
  mods,
  log,
  version,
  apiVersion,
  overview,
  resolveBot,
}: BridgeDeps) {
  const events: BridgeEvent[] = []
  let seq = 0
  let disposed = false
  let toolOffs: Array<() => void> = []
  let toolNames: string[] = []

  function record(type: string, data: Record<string, unknown>): void {
    events.push({ seq: ++seq, at: Date.now(), type, ...data })
    if (events.length > RING) events.shift()
  }

  function resolveTarget(target: unknown): string {
    const text = String(target || '').trim()
    if (roomOf(text)) return text
    const [kind, id] = text.split(':')
    return kind === 'private' || kind === 'group' ? mainRoom(getConfig(), kind, id) : ''
  }
  function canSend(room: string): string {
    const cfg = getConfig()
    const parsed = roomOf(room)
    if (!parsed || !['private', 'group'].includes(parsed.kind))
      return '目标要写成 private:用户ID 或 group:群ID'
    const owner = isOwnerRoom(cfg, room)
    if (cfg.bridge.allowTargets === 'owner') return owner ? '' : '设置成了只能发给主人'
    const ok = parsed.kind === 'group' ? cfg.allow.groups : cfg.allow.private
    return owner || ok.map(String).includes(parsed.id) ? '' : '不在白名单里，不能发'
  }
  const ownerTarget = (): string => ownerRoom(getConfig())

  const ops = {
    info: async () => {
      const o = await overview()
      return {
        ok: true,
        version,
        apiVersion,
        online: o.connections.some((row) => row.stage === 'connected'),
        bots: o.connections,
        enabled: o.config.enabled,
        ...(o.mood && { mood: o.mood.label }),
        modules: mods.status().map((m) => ({ id: m.id, name: m.name, running: m.running })),
      }
    },

    send: async ({ target, text: body }: SendArgs = {}) => {
      if (disposed || getConfig().enabled === false) return { ok: false, message: '机器人总开关已关闭' }
      const t = target ? resolveTarget(target) : ownerTarget()
      const why = canSend(t)
      if (why) return { ok: false, message: why }
      if (!String(body || '').trim()) return { ok: false, message: '要说点什么' }
      await hub.deliver(t, String(body))
      const cfg = getConfig()
      return { ok: true, message: !cfg.enabled ? '总开关关着，没真发' : '发出去了' }
    },

    think: async ({ prompt, to }: ThinkArgs = {}) => {
      if (disposed || getConfig().enabled === false) return { ok: false, message: '机器人总开关已关闭' }
      if (!String(prompt || '').trim()) return { ok: false, message: 'prompt 不能空' }
      const dest = to ? resolveTarget(to) : ''
      if (to) {
        const why = canSend(dest)
        if (why) return { ok: false, message: why }
      }
      const room = roomOf(dest)
      const format = room
        ? [
            MESSAGE_FORMAT,
            describeReplyDifferences(resolveBot(room.botId, room.platform), room.kind),
          ]
            .filter(Boolean)
            .join('\n')
        : '只写你要说的话。'
      const reply = await hub.runSystemTurn(
        'bridge',
        '联动',
        `【系统提醒·来自联动接口】${prompt}\n${format}\n不想说就输出 /。`,
      )
      const text = String(reply || '').trim()
      if (dest && text && text.trim() !== '/' && text !== '[沉默]') await hub.deliver(dest, text, { modelReply: true })
      return { ok: true, reply: text }
    },

    call: async ({ module, method, args }: CallArgs = {}) => {
      if (disposed || getConfig().enabled === false) return { ok: false, message: '机器人总开关已关闭' }
      const m = mods.use(String(module || ''))
      if (!m) return { ok: false, message: `模块「${module}」没在跑` }
      const fn = m[String(method || '')]
      if (typeof fn !== 'function')
        return { ok: false, message: `模块「${module}」没有 ${method} 这个函数` }
      const r = await (fn as (...a: unknown[]) => unknown).apply(
        m,
        Array.isArray(args) ? args : args === undefined ? [] : [args],
      )
      return { ok: true, result: safeJson(r) }
    },
    events: ({ after = 0, limit = 100 }: EventsArgs = {}) => ({
      ok: true,
      seq,
      list: events
        .filter((e) => e.seq > Number(after || 0))
        .slice(0, Math.min(300, Number(limit) || 100)),
    }),
  }

  const service = {
    version,
    apiVersion,
    ...ops,

    use: (id: string) => mods.use(id),
    modules: () => mods.status(),

    on: <A extends unknown[]>(event: string, fn: (...args: A) => void) => mods.listen(event, fn),
    hub,
  }
  try {
    if (typeof ctx.provide === 'function') ctx.provide('aurabot', service)
  } catch (error) {
    log.debug('没能登记 aurabot 服务：', error instanceof Error ? error.message : error)
  }

  const str = (description: string): JsonSchemaProp => ({ type: 'string', description })
  function builtinTools() {
    const name = selfName(getConfig())
    return [
      defineTool({
        name: 'aurabot_qq_send',
        description: `让 QQ 上的「${name}」（Aurabot 插件里的 AI 伙伴）替你发一条 QQ 消息。target 写 private:QQ号 或 group:群号，不填就发给主人。text 是要发的话，每条分别用 <message>…</message> 包裹、<voice>…</voice> 发语音。`,
        properties: {
          target: str('private:QQ号 / group:群号，可不填（发给主人）'),
          text: str('要发的话'),
        },
        required: ['text'],
        execute: async (args) => ops.send({ target: optText(args.target), text: text(args.text) }),
      }),
      defineTool({
        name: 'aurabot_status',
        description: `看看 QQ 上的「${name}」是否在线、正在运行哪些模块。`,
        execute: async () => ops.info(),
      }),
      defineTool({
        name: 'aurabot_call',
        description: `调用${name}某个模块导出的函数（高级）。比如 module=memory, method=recall, args=["香菜"] 查她的记忆；module=memory, method=add, args=[{"text":"…"}] 让她记住一件事。模块和函数列表用 aura-tool-aurabot_status 看，说明在她的数据目录 modules/API.md。`,
        properties: {
          module: str('模块 id'),
          method: str('函数名'),
          args: { type: 'array', items: {}, description: '参数列表' },
        },
        required: ['module', 'method'],
        execute: async (args) =>
          ops.call({ module: text(args.module), method: text(args.method), args: args.args }),
      }),
    ]
  }

  function clearTools() {
    for (const off of toolOffs) {
      try {
        off()
      } catch (error) {}
    }
    toolOffs = []
    toolNames = []
  }
  function dispose() {
    disposed = true
    clearTools()
  }
  function refresh() {
    if (disposed) return
    clearTools()
    if (getConfig().enabled === false || !getConfig().bridge.dshTools) return
    const tools = ctx.get?.('tools') as { register?: (tool: unknown) => () => void } | undefined
    if (!tools || typeof tools.register !== 'function') {
      log.warn('DSH 没有提供全局工具注册，联动工具挂不上')
      return
    }
    for (const t of [...builtinTools(), ...mods.dshTools().map(wrapModuleTool)]) {
      try {
        toolOffs.push(tools.register(t))
        toolNames.push(t.name)
      } catch (error) {
        log.warn(`联动工具 ${t.name} 挂不上：`, error instanceof Error ? error.message : error)
      }
    }
    if (toolNames.length) log.info(`DSH 会话里能用的联动工具：${toolNames.join('、')}`)
  }

  function wrapModuleTool(t: unknown) {
    const tool = t as { name?: string; parameters?: unknown; output?: unknown }
    return tool.parameters && tool.output
      ? ({ ...tool, name: withAuraToolPrefix(tool.name || '') } as { name: string })
      : defineTool(t as Parameters<typeof defineTool>[0])
  }

  function ensureToken() {
    const cfg = getConfig()
    if (cfg.bridge.token) return cfg.bridge.token
    const token = 'ab_' + randomBytes(24).toString('base64url')
    setConfig({ ...cfg, bridge: { ...cfg.bridge, token } })
    return token
  }
  function resetToken() {
    const cfg = getConfig()
    setConfig({ ...cfg, bridge: { ...cfg.bridge, token: '' } })
    return ensureToken()
  }
  function authorized(req) {
    const cfg = getConfig()
    if (!cfg.bridge.http || !cfg.bridge.token) return false
    const h = req.headers || {}
    const auth = String(h.authorization || h.Authorization || '')
    let given = auth.startsWith('Bearer ')
      ? auth.slice(7).trim()
      : String(h['x-aurabot-token'] || '')
    if (!given)
      try {
        given = new URL(req.url, 'http://x').searchParams.get('token') || ''
      } catch (error) {}
    const a = Buffer.from(given)
    const b = Buffer.from(cfg.bridge.token)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  mods.listen<[ActivityEvent]>('activity', (a) => {
    if (a.kind === 'in')
      record('message', { chatId: a.chatId, userId: a.userId, nickname: a.nickname, text: a.text })
    else if (a.kind === 'out') record('reply', { chatId: a.chatId, text: a.reply })
  })
  mods.listen<[string, unknown]>('open/event', (type, data) =>
    record(String(type), data && typeof data === 'object' ? { data } : { data: String(data) }),
  )

  return {
    ops,
    service,
    refresh,
    dispose,
    ensureToken,
    resetToken,
    authorized,
    deniedTools: () => toolNames.slice(),
    examples: (base) => examples(base, getConfig().bridge.token),
  }
}

function safeJson(v) {
  try {
    return JSON.parse(JSON.stringify(v ?? null))
  } catch (error) {
    return String(v)
  }
}

function examples(base, token) {
  const t = token || '<密钥>'
  return {
    curl: `curl -X POST ${base}/aurabot/api/open/send -H "Authorization: Bearer ${t}" -H "content-type: application/json" -d "{\\"text\\":\\"下班啦\\"}"`,
    powershell: `Invoke-RestMethod -Method Post -Uri ${base}/aurabot/api/open/send -Headers @{Authorization='Bearer ${t}'} -ContentType 'application/json' -Body '{"text":"下班啦"}'`,
    python: `import requests\nrequests.post("${base}/aurabot/api/open/send", headers={"Authorization": "Bearer ${t}"}, json={"text": "下班啦"})`,

    plugin: `// 别的 DSH 插件里\nexport function apply(ctx) {\n  // 用的时候再拿（Aurabot 没装 / 没启动时是 undefined）\n  ctx.get('aurabot')?.send({ text: '构建完成啦' })\n}`,
  }
}
