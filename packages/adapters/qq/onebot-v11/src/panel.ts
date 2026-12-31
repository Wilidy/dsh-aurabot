import { portOpen } from './warmup.ts'
import { gatewayAddress } from './endpoint.ts'
import type { PluginContext } from '../../../../../src/types/plugin/ctx.ts'
import type { createOneBotConnection } from './connection.ts'
import type { createWarmup } from './warmup.ts'
import { FACE_TABLE } from './face/table.ts'
import { buildFaceIndex } from './face/index.ts'

type Connection = ReturnType<typeof createOneBotConnection>
type Warmup = ReturnType<typeof createWarmup>
interface Endpoint {
  wsUrl: string
  httpUrl?: string
  selfId?: string
}

const REACT_EMOJIS = [
  { char: '👍', name: '赞', id: '128077' },
  { char: '❤️', name: '爱心', id: '10084' },
  { char: '😂', name: '笑哭', id: '128514' },
  { char: '😭', name: '大哭', id: '128557' },
  { char: '🤔', name: '思考', id: '129300' },
  { char: '😅', name: '冷汗', id: '128517' },
  { char: '😳', name: '脸红', id: '128563' },
  { char: '🥺', name: '委屈', id: '129402' },
  { char: '🎉', name: '庆祝', id: '127881' },
  { char: '🌹', name: '玫瑰', id: '127801' },
  { char: '🍬', name: '糖', id: '127852' },
  { char: '✨', name: '闪', id: '10024' },
  { char: '🔥', name: '火', id: '128293' },
  { char: '🙏', name: '拜托', id: '128591' },
]

export function oneBotState(
  connection: Connection | undefined,
  warmup: Warmup,
  endpoint: Endpoint,
) {
  const state = connection?.client.state ?? (endpoint.wsUrl ? 'stopped' : 'unconfigured')
  const verified = Boolean(connection?.verified)
  const snap = warmup.snapshot()
  return {
    state,
    verified,
    login: verified ? { uin: connection!.login.uin, nickname: connection!.login.nickname } : null,
    wrongAccount: connection?.wrongAccount ?? '',
    endpoint: { wsUrl: gatewayAddress(endpoint.wsUrl)?.display || '', httpUrl: gatewayAddress(endpoint.httpUrl)?.display || '' },
    warmup: snap.since
      ? {
          since: snap.since,
          seconds: Math.max(0, Math.round((Date.now() - snap.since) / 1000)),
          phase: snap.phase,
          label: snap.label,
        }
      : null,
  }
}

export function oneBotProblem(
  view: ReturnType<typeof oneBotState>,
  endpoint: Endpoint,
  mode: 'external' | 'notrainmeow' = 'external',
) {
  if (view.state === 'connected' && view.verified) return ''
  if (!endpoint.wsUrl) {
    if (mode === 'notrainmeow')
      return '正在等待内置 OneBot 协议端初始化并分配本地连接，请确认本机 QQ 客户端已启动且已登录对应账号'
    return '还没填 OneBot 的 WebSocket 地址：填你的 OneBot v11 正向 WebSocket 地址（收消息要靠它；HTTP 可以不填）'
  }
  const gateway = gatewayAddress(endpoint.wsUrl)
  if (!gateway || !gateway.ws) return 'WebSocket 地址无效，请填写 ws:// 或 wss:// 开头的正向连接地址。'
  if (view.wrongAccount)
    return `连上的是 ${view.wrongAccount}，不是限定的机器人号 ${endpoint.selfId}，已经断开：让 OneBot 服务登录机器人号，再点「重新连接」`
  if (view.state === 'connected') return 'WebSocket 已连接，正在核验登录账号。若一直未上线，请核对令牌、HTTP 地址和账号。'
  if (view.warmup?.label && view.warmup.seconds < 300)
    return `网关预热中（已等 ${Math.max(1, view.warmup.seconds)} 秒）：${view.warmup.label || '正在等 OneBot 会话'}`
  if (mode === 'notrainmeow')
    return `内置 OneBot 协议端连接 ${gateway.display} 失败：请检查本机 QQ 客户端状态以及是否存在冲突的注入进程`
  return `连 ${gateway.display} 没连上：确认 OneBot 服务开着、地址和 token 填对了（Docker 里要用 DSH 能访问到的主机名 / 端口）`
}

export function registerOneBotPanel(
  ctx: PluginContext,
  endpoint: () => Endpoint,
  connection: () => Connection | undefined,
  warmup: Warmup,
  managedState?: () => { mode: 'external' | 'notrainmeow'; webuiUrl: string; loginHint?: string },
) {
  const view = () => oneBotState(connection(), warmup, endpoint())
  const bot = () => connection()?.bot
  ctx.server.get('/status', () => {
    const current = view()
    const managed = managedState?.()
    return {
      ok: true,
      ...current,
      ...(managed
        ? { connectionMode: managed.mode, notRainMeowWebuiUrl: managed.webuiUrl || undefined }
        : {}),
      problem: managed?.loginHint || oneBotProblem(current, endpoint(), managed?.mode),
    }
  })
  ctx.server.get('/diagnose', async () => {
    const ep = endpoint()
    const managed = managedState?.()
    const items: Array<{ id: string; label: string; ok: boolean; detail: string; hint: string }> =
      []
    const add = (id: string, label: string, ok: unknown, detail: string, hint = '') =>
      items.push({ id, label, ok: Boolean(ok), detail, hint })
    const ws = gatewayAddress(ep.wsUrl)
    const http = gatewayAddress(ep.httpUrl)
    add(
      'onebot-config',
      managed?.mode === 'notrainmeow' ? '内置 OneBot 协议端连接' : 'OneBot 地址',
      ws?.ws && (!ep.httpUrl || (http && !http.ws)),
      managed?.mode === 'notrainmeow'
        ? ep.wsUrl
          ? `内部 WS ${ws?.display || '无效地址'}`
          : '尚未分配内部 WS 端口'
        : `WS ${ws?.display || '未配置或地址错误'} / HTTP ${http?.display || '—'}`,
      managed?.mode === 'notrainmeow'
        ? '由适配器自动托管内部 OneBot WebSocket 端口，无需手动填写'
        : '填 OneBot v11 正向 WebSocket 地址（收消息靠它；HTTP 可选）',
    )
    for (const [kind, url, label] of [
      ['http', ep.httpUrl, 'OneBot HTTP'],
      ['ws', ep.wsUrl, 'OneBot WebSocket'],
    ]) {
      if (!url) continue
      const gateway = gatewayAddress(url)
      if (!gateway || gateway.ws !== (kind === 'ws')) {
        add(kind + '-port', label, false, '协议或地址有误', kind === 'ws' ? '请使用 ws 或 wss' : '请使用 http 或 https')
        continue
      }
      const { host, port } = gateway
      const open = await portOpen(port, host)
      add(
        `${kind}-port`, `${label} · ${host}:${port}`, open,
        open ? '端口可达' : '无法从 DSH 连接这个端口',
        gateway.local ? '如果 DSH 在容器里，回环地址指向容器本身。请填写网关服务名和容器端口。' : '检查服务名解析、容器网络和网关监听端口',
      )
    }
    const current = view()
    add(
      'gateway',
      'OneBot 网关',
      current.state === 'connected' && current.verified,
      current.verified ? '登录核验成功' : managed?.loginHint || oneBotProblem(current, ep, managed?.mode),
      '连不上时看上面几项，或者点「重新连接」',
    )
    return {
      ok: items.every((item) => item.ok),
      items,
      problem: managed?.loginHint || oneBotProblem(current, ep, managed?.mode),
    }
  })
  ctx.server.get('/test', async () => {
    const target = bot()
    if (!target) return { ok: false, message: 'OneBot 还没连上' }
    try {
      const info = await target.internal('get_login_info', {}, { timeoutMs: 8000 })
      const uin = String(info?.user_id ?? '')
      const expected = endpoint().selfId
      const ok = !expected || uin === expected
      return {
        ok,
        message: ok
          ? `连上了：${info.nickname}（${uin}）`
          : `连上的是 ${uin}，不是限定的机器人号 ${expected}`,
        info,
      }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  })
  ctx.server.get('/faces', async () => {
    let byId = new Map(FACE_TABLE.map((f) => [String(f.id), f.name]))
    try {
      const r: any = await bot()?.internal('fetch_sys_faces', {}, { timeoutMs: 8000 })
      const built = buildFaceIndex(r?.packs ? r : r?.data)
      if (built.byId.size) byId = new Map([...byId, ...built.byId])
    } catch (error) {
      ctx.logger.debug('取系统表情目录失败，只用内置的：', (error as Error).message)
    }
    const faces = [...byId.entries()]
      .map(([id, name]) => ({
        id,
        name,
        image: 'https://face.viki.moe/png/' + encodeURIComponent(id) + '.png',
      }))
      .sort((a, b) => Number(a.id) - Number(b.id))
    return { ok: true, faces, emojis: REACT_EMOJIS }
  })
  ctx.server.post('/avatar', async (req) => {
    const target = bot()
    if (!target) return { ok: false, message: 'OneBot 还没连上' }
    const body: Record<string, any> = await ctx.server.body(req).catch(() => ({}))
    const data = String(body?.data || '').replace(/^data:[^,]+,/, '')
    if (!data || data.length > 8 * 1024 * 1024) return { ok: false, message: '图片是空的或太大' }
    try {
      await target.internal('set_qq_avatar', { file: 'base64://' + data })
      return { ok: true, message: '已经设成机器人号的头像' }
    } catch (error) {
      return { ok: false, message: '头像没换成：' + (error as Error).message }
    }
  })
}
