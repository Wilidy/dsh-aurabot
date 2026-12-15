import { createHash, randomUUID } from 'node:crypto'
import { defineTool } from '../../tools/tools.js'
import { isVerifiedOwnerTurn } from './connection.js'

const STATUS_THROTTLE_MS = 3000
const IN_PROGRESS_STATUSES = new Set(['moving', 'following', 'waiting', 'fishing'])
const statusPollCache = new Map()
const statusClock = { now: () => Date.now() }
export function _setStatusClockForTest(fn) {
  statusClock.now = typeof fn === 'function' ? fn : () => Date.now()
  statusPollCache.clear()
}

const DEFAULT_WAIT_CONFIG = {
  singleBudgetMs: 15_000,
  batchBudgetMs: 35_000,
  perRequestTimeoutMs: 4_000,
  minPollRemainingMs: 250,
  backoffMs: [350, 700, 1000],
  shortMoveMaxMeters: 50,
}
let waitConfig = { ...DEFAULT_WAIT_CONFIG }
export function _setWaitConfigForTest(patch) {
  waitConfig = patch && typeof patch === 'object' ? { ...DEFAULT_WAIT_CONFIG, ...patch } : { ...DEFAULT_WAIT_CONFIG }
}

function sleepAbortable(ms, signal) {
  if (signal?.aborted) return Promise.resolve(false)
  if (ms <= 0) return Promise.resolve(true)
  // 正在被 await 的一次性定时器禁止调用 .unref?.()，避免 Node 22 事件循环提前排空退出。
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
    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve(false)
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      resolve(true)
    }, ms)
  })
}

function progressSignature(d) {
  const rem = Number.isFinite(d?.remaining) ? Math.round(d.remaining * 10) : ''
  const completed = Array.isArray(d?.result?.completed) ? d.result.completed.length : ''
  const skipped = Array.isArray(d?.result?.skipped) ? d.result.skipped.length : ''
  return `${d?.status || ''}|${d?.phase || ''}|${rem}|${completed}|${skipped}`
}

function withWaitNotice(latest, requestId, reason) {
  const aid = latest?.data?.actionId
  const note = reason === 'aborted'
    ? `（本轮等待已取消，已提交的镇服动作仍可能继续执行，如需停下请调用 town_stop，后续可用 actionId=${aid || '?'} 查询结果）`
    : reason === 'connection_changed'
      ? '（接鱼线路或配置已变更，已停止等待该动作，后续请重新确认角色状态）'
      : `（已等待至本轮上限，动作仍在进行中，可后续用 actionId=${aid || '?'} 查询进展）`
  return {
    ...latest,
    ...(aid ? { actionId: aid } : {}),
    ...(requestId ? { requestId } : {}),
    waitEnded: reason,
    message: `${latest.message}${note}`,
  }
}

async function waitActionSettle(initialReply, { kind, requestId, budgetMs, signal, pollStatus, isActive }) {
  if (!initialReply?.ok || !initialReply.data?.actionId || !IN_PROGRESS_STATUSES.has(initialReply.data?.status)) {
    return initialReply
  }
  if (!Number.isFinite(budgetMs) || budgetMs <= 0 || typeof pollStatus !== 'function') {
    return initialReply
  }
  const actionId = String(initialReply.data.actionId)
  const deadline = statusClock.now() + budgetMs
  let latest = initialReply
  let step = 0
  let lastSig = progressSignature(latest.data)
  let consecutiveErrors = 0

  while (true) {
    if (signal?.aborted) return withWaitNotice(latest, requestId, 'aborted')
    if (typeof isActive === 'function' && !isActive()) return withWaitNotice(latest, requestId, 'connection_changed')

    const remainingBeforeSleep = deadline - statusClock.now()
    if (remainingBeforeSleep < waitConfig.minPollRemainingMs) {
      return withWaitNotice(latest, requestId, 'timeout')
    }

    const backoff = waitConfig.backoffMs[Math.min(step, waitConfig.backoffMs.length - 1)]
    const delay = Math.min(backoff, Math.max(0, remainingBeforeSleep - waitConfig.minPollRemainingMs))
    if (delay > 0) {
      const slept = await sleepAbortable(delay, signal)
      if (!slept || signal?.aborted) return withWaitNotice(latest, requestId, 'aborted')
    }

    if (typeof isActive === 'function' && !isActive()) return withWaitNotice(latest, requestId, 'connection_changed')

    const remaining = deadline - statusClock.now()
    if (remaining < waitConfig.minPollRemainingMs) {
      return withWaitNotice(latest, requestId, 'timeout')
    }

    const reqTimeout = Math.min(remaining, waitConfig.perRequestTimeoutMs)
    const raw = await pollStatus(actionId, { signal, timeoutMs: reqTimeout, deadline })

    if (signal?.aborted || raw?.aborted) return withWaitNotice(latest, requestId, 'aborted')
    if (raw?.connectionChanged || (typeof isActive === 'function' && !isActive())) {
      return withWaitNotice(latest, requestId, 'connection_changed')
    }

    if (!raw?.ok) {
      if (raw?.code === 'NOT_FOUND' || raw?.kind === 'rpc' || raw?.kind === 'auth') {
        return latest
      }
      consecutiveErrors++
      if (consecutiveErrors >= 2 || (deadline - statusClock.now()) < waitConfig.minPollRemainingMs) {
        return withWaitNotice(latest, requestId, 'timeout')
      }
      step++
      continue
    }

    consecutiveErrors = 0
    const next = describe(raw, kind)
    if (!next?.data?.actionId) return latest
    latest = next

    if (!IN_PROGRESS_STATUSES.has(latest.data.status)) {
      return latest
    }

    const sig = progressSignature(latest.data)
    if (sig !== lastSig) {
      lastSig = sig
      step = Math.min(step, 1)
    } else {
      step++
    }
  }
}

const requestId = { type: 'string', description: '留空自动生成，重试同一动作时复用原值' }
const coordinateFields = {
  x: { type: 'number', description: '地图 X 坐标' },
  y: { type: 'number', description: '地图 Y 坐标，对应世界 Z 轴，不是高度' },
  requestId,
}
const destination = {
  ...coordinateFields,
  height: { type: 'number', description: '可选的脚下高度，同一坐标有多层时按观察回执区分' },
  surface: { type: 'string', description: '从同房观察取得的支撑层标识' },
  placeId: { type: 'string', description: '地点编号：云港码头 spawn-plaza、风标广场 wind-vane-square、泉池钓台 spring-fishing-deck、蔬果装订工坊 shop-produce、麦香面包坊 shop-bakery、海港船坊 shop-boatshop、单车停靠点 ride-bike、马车停靠点 ride-coach，与地图坐标二选一' },
}
const memberTarget = { type: 'string', description: '观察取得的同房成员标识 actor#12 或 player#完整编号，不可填昵称' }
const actionId = { type: 'string', description: '动作回执中的 actionId，省略时为当前动作' }
const fail = message => ({ ok: false, message })
const validPoint = ({ x, y }) => Number.isFinite(x) && Number.isFinite(y)
const validId = value => typeof value === 'string' && value.trim() && value.length <= 128
const fmt = n => Number(n.toFixed(2))
const position = p => p && Number.isFinite(p.x) && Number.isFinite(p.z)
  ? `地图（${fmt(p.x)}, ${fmt(p.z)}）${Number.isFinite(p.y) ? '，脚高 ' + fmt(p.y) : ''}${p.surface ? '，支撑层 ' + p.surface : ''}`
  : '位置未知'
const RIDE_VEHICLE_NAMES = { bike: '单车', coach: '马车' }
const VALID_RIDE_VEHICLES = new Set(['bike', 'coach'])
const phases = { none: '当前没有在途鱼竿', waiting_bite: '正在等鱼咬钩', hooking: '鱼已咬钩，可以提竿' }
const outcomes = { line_broke: '鱼线断了', timeout: '错过了提竿时间' }
function outcome(d) {
  if (d?.outcome === 'caught') return `钓到「${d.fish || d.fishName || '鱼'}」`
  if (d?.outcome === 'escaped') return `${outcomes[d.reason] || '未能钓起'}，鱼跑掉了`
  if (d?.action === 'sit') return `已坐上${RIDE_VEHICLE_NAMES[d.vehicle] || d.vehicle || '载具'}`
  if (d?.action === 'leave') return '已下车'
  if (d?.batch === true && Object.hasOwn(GARDEN_OP_NAMES, d.op)) {
    const opName = GARDEN_OP_NAMES[d.op]
    const replay = d.replayed ? '（幂等回放）' : ''
    const ver = d.finalVersion != null ? `庭院版本 v${d.finalVersion}` : ''
    if (d.total === 0) {
      return `本次批量「${opName}」没有符合条件的地块${ver ? `（${ver}）` : ''}${replay}`
    }
    const comp = Array.isArray(d.completed) ? d.completed : []
    const skip = Array.isArray(d.skipped) ? d.skipped : []
    const failList = Array.isArray(d.failed) ? d.failed : []
    const unproc = Array.isArray(d.unprocessed) ? d.unprocessed : []
    const parts = [`批量「${opName}」共 ${d.total} 块：已完成 ${comp.length} 块${comp.length ? `（${comp.map(c => `#${c.slot}${c.crop ? `(${CROP_NAMES[c.crop] || c.crop})` : ''}`).join('、')}）` : ''}`]
    if (skip.length) {
      parts.push(`跳过 ${skip.length} 块（${skip.map(s => `#${s.slot}:${actionReason(s.reason, 'garden_act') || s.message || s.reason}`).join('、')}）`)
    }
    if (failList.length) {
      parts.push(`失败 ${failList.length} 块（${failList.map(f => `#${f.slot}:${actionReason(f.reason, 'garden_act') || f.message || f.reason}`).join('、')}）`)
    }
    if (unproc.length) {
      parts.push(`未处理 ${unproc.length} 块（${unproc.map(u => `#${typeof u === 'object' && u !== null ? u.slot : u}`).join('、')}）`)
    }
    if (d.abortReason) {
      parts.push(`中断原因：${actionReason(d.abortReason, 'garden_act') || d.abortReason}`)
    }
    if (ver) parts.push(ver)
    const incomplete = Boolean(d.abortReason || unproc.length || failList.length)
    return `${parts.join('，')}${incomplete ? '（批次未全部完成，查询回执仅供核对后续动作）' : ''}${replay}`
  }
  if (d?.op && Object.hasOwn(GARDEN_OP_NAMES, d.op)) {
    const crop = d.crop ? `（${CROP_NAMES[d.crop] || d.crop}）` : ''
    return `已完成「${GARDEN_OP_NAMES[d.op]}」${crop}${d.replayed ? '（幂等回放）' : ''}`
  }
  if (d?.op && Object.hasOwn(WORLD_OP_NAMES, d.op)) {
    const rev = d.world?.revision != null ? `，布置版本 v${d.world.revision}` : ''
    return `已完成「${WORLD_OP_NAMES[d.op]}」${rev}${d.replayed ? '（幂等回放）' : ''}`
  }
  return ''
}

export function rodStatus(r) {
  if (!r.ok) return r
  const d = r.data || {}
  const until = d.hookEndAt ? `，提竿截止 ${d.hookEndAt}` : ''
  return { ...r, message: (phases[d.phase] || '已取得鱼竿状态') + until }
}

export function pullResult(r) {
  if (!r.ok) return r
  return { ...r, message: outcome(r.data) || `已提竿，当前进度 ${Math.round(Number(r.data?.progress ?? 0) * 100)}%` }
}

function receipt(r, id) {
  // 包括网络超时在内，始终把这一步使用的标识交还给调用者。
  return { ...r, requestId: id, message: `${r.message}（requestId=${id}，重试复用）` }
}

// 两种线路只向模型展示一个手动抛竿工具，旧脚本可按 town_fish 别名调用。
export function castTool(send, status = 'town_fish_status', pull = 'town_fish_pull') {
  return defineTool({
    name: 'town_fishing',
    description: `仅手动抛竿，需已在合法水边。按脚下地图坐标抛竿后用 ${status} 等咬钩，${pull} 提竿。若要自动走到水边并钓一竿，用 town_fish_once。`,
    properties: coordinateFields,
    required: ['x', 'y'],
    execute: args => castAt(send, args),
  })
}

async function castAt(send, args) {
  if (!validPoint(args)) return fail('需提供合法钓点的地图 x、y 坐标。要自动到水边钓一竿，请用 town_fish_once。')
  const id = args.requestId || randomUUID()
  if (!validId(id)) return fail('请求标识应为 1 至 128 个字符')
  const r = await send({ x: args.x, y: args.y, requestId: id })
  if (!r.ok) return receipt(r, id)
  const d = r.data || {}
  if (!d.activityId) return receipt(fail('镇服没有返回活动编号，请查询鱼竿状态'), id)
  const point = validPoint(d) ? `（${d.x}, ${d.y}）` : ''
  return receipt({ ...r, message: `${d.already ? '已有在途鱼竿' : '已抛竿'}${point}，活动 #${d.activityId}。${phases[d.phase] || '请查询鱼竿状态'}` }, id)
}

// 默认的工具渲染器只读 message，所以给人和模型的摘要也要包含 ID、坐标及可用性。
export function observation(r) {
  if (!r.ok) return r
  const d = r.data || {}
  if (!d.roomId || !Array.isArray(d.members)) return fail('没有可读的房间快照，请先确认已进房')
  const members = d.members.slice(0, 40).map(m => {
    const { memberKind, memberId, seatKind, online, ts, positionState } = m
    const nickname = String(m.nickname || '').replace(/[\r\n]/g, ' ').slice(0, 60)
    const point = online && positionState === 'known' ? m.position : null
    return { memberKind, memberId: String(memberId), nickname, seatKind, online, ts, positionState, position: point }
  })
  const lines = members.map(m => {
    const name = `${m.memberKind}#${m.memberId}${m.nickname ? ' ' + JSON.stringify(m.nickname) : ''}`
    const state = m.online === false ? '离线' : m.online ? '在线' : '在线状态未知'
    const point = m.positionState === 'stale' ? '位置过期' : position(m.position)
    return `${name}（${m.seatKind === 'observe' ? '旁观席' : '行动席'}，${state}）${point}`
  })
  const rides = Array.isArray(d.rides) ? d.rides : []
  const rideSummary = rides.length
    ? `\n试坐中：${rides.map(s => `${RIDE_VEHICLE_NAMES[s.vehicle] || s.vehicle} ${s.memberKind}#${s.memberId}`).join('；')}`
    : ''
  const data = {
    roomId: d.roomId, actorId: d.actorId, seatKind: d.seatKind, garden: d.garden === true,
    cursor: d.cursor, actionsEnabled: d.actionsEnabled === true,
    nearbyFishingVersion: d.nearbyFishingVersion, gardenAgentVersion: d.gardenAgentVersion,
    gardenBatchVersion: d.gardenBatchVersion,
    worldAgentVersion: d.worldAgentVersion,
    rideSyncVersion: d.rideSyncVersion, rideAgentVersion: d.rideAgentVersion, rideSeq: d.rideSeq,
    rides, members,
  }
  const self = d.actorId ? `自己是 actor#${d.actorId}，` : ''
  const worldTag = d.garden === true ? '（私人世界·庭院）' : ''
  return { ok: true, data, message: `房间 ${d.roomId}${worldTag}，${self}${d.members.length} 人在场\n${lines.join('\n')}${rideSummary}` }
}

const progress = {
  moving: '正在走，尚未到达', following: '正在跟随', waiting: '正在等待',
  fishing: '正在垂钓', arrived: '已到达', completed: '动作已完成', cancelled: '已停止', failed: '动作失败',
}
const reasons = {
  CONTROL_LOST: '角色操控权已移交', INVALID_SHORE: '目标附近没有合适的同岸钓点，请指定明确的岸边坐标或地标', STOPPED: '',
  MANUAL_CONTROL: '当前由真人接管', TARGET_LOST: '目标离开或位置已失效', NO_PATH: '找不到可通行的路线',
  REPLACED_BY_FISHING: '跟随已切换为钓鱼',
  NAV_UNAVAILABLE: '镇服导航数据暂不可用', SEAT_FORBIDDEN: '旁观席不能执行动作', NOT_IN_ROOM: '请先进入房间',
  CREDENTIAL_REQUIRED: '庭院与私人世界操作需要长期角色令牌，当前凭据类型不支持',
  VERSION_CONFLICT: '庭院状态已发生变化，请先用 town_garden_inspect 重新查看后再试',
  REQUEST_CONFLICT: '该 requestId 已用于其他操作，请换一个 requestId 或复用原参数',
  OUT_OF_REACH: '未站在田埂或目标物件旁',
  VISIT_ENDED: '这次庭院拜访已经结束',
  HOST_OFFLINE: '庭院房主暂不在线，无法继续操作',
  HOME_PAUSED: '镇服当前暂停开放庭院入场',
  ALREADY_FISHING: '正在钓鱼中，请先收竿或停止钓鱼后再试',
  HOST_RECONNECTING: '原主持角色正在重连，请稍后再回家',
  FRIEND_NOT_FOUND: '对方还不是已接受的好友或不能跨权限邀请',
  INVALID_PLACEMENT: '摆放位置、地面平整度或物件参数无效，请换平地再试',
  OCCUPIED: '该位置有人占用，请稍微让开后再摆放',
  MISSING_CROP: '背包里没有足够的指定作物',
  RIDE_OCCUPIED: '这辆车已经有人在坐了',
  RIDE_POSE_UNSUPPORTED: '这套造型暂时没有坐姿',
  SERVER_RESTART: '镇服已重启，批次已中断',
  BATCH_CHANGED: '地块作物已变化或已换茬',
  STEAL_DAY_LIMIT: '今天全镇的偷菜次数已用完',
  STEAL_HOME_LIMIT: '今天在这家的偷菜次数已用完',
}
function actionReason(code, kind) {
  if (kind === 'fish_once' && code === 'NO_PATH') return '附近有岸，但找不到可通行的路线'
  if (kind === 'fish_once' && code === 'TARGET_LOST') return '目标已离房、位置不可用或已离开选定河岸'
  return Object.hasOwn(reasons, code) ? reasons[code] : code
}

function describe(r, kind) {
  if (!r.ok) {
    const reason = actionReason(r.code, kind)
    return reason && (!r.message || r.message === r.code) ? { ...r, message: reason } : r
  }
  const d = r.data || {}
  if (!d.actionId || !Object.hasOwn(progress, d.status)) return fail('镇服没有确认动作状态，请查询动作进度')
  const reason = actionReason(d.reason, d.kind || kind)
  const phase = d.status === 'fishing' && d.phase === 'hooking'
    ? `正在提竿 ${Math.round(Number(d.progress || 0) * 100)}%`
    : d.status === 'fishing' && d.phase === 'waiting_bite' ? '正在等鱼咬钩' : ''
  const standing = d.status === 'moving' && d.remaining === 0
  const message = [phase || (standing ? '等待镇服确认站位' : progress[d.status]), reason, outcome(d.result), `动作 ${d.actionId}`, position(d.position)]
  if (d.activityId) message.push(`活动 #${d.activityId}`)
  if (!standing && ['moving', 'following'].includes(d.status) && Number.isFinite(d.remaining)) message.push(`剩余 ${fmt(d.remaining)} 米`)
  if (IN_PROGRESS_STATUSES.has(d.status)) {
    message.push('动作已在后台持续进行中（当前无法主动推送完成通知），请先回复玩家进展，勿在本轮连续重复查询，稍后下一轮再查结果')
  }
  return { ...r, ok: d.status !== 'failed', message: message.filter(Boolean).join('，') }
}

function scopeBaseKey(api, where) {
  const s = typeof api?.settings === 'function' ? (api.settings() || {}) : {}
  const credHash = createHash('sha256')
    .update(`${s.baseUrl || ''}\0${s.mcpPath || ''}\0${s.credential || ''}`)
    .digest('hex')
    .slice(0, 12)
  return `${where?.sessionId || where?.chat?.chatId || 'default'}:${credHash}`
}

function currentTurnKey(api, where) {
  const hubTurn = where?.sessionId && typeof api?.core?.hub?.currentTurnId === 'function'
    ? String(api.core.hub.currentTurnId(where.sessionId) || '')
    : ''
  if (hubTurn) return hubTurn
  return where?.turnId != null ? String(where.turnId) : ''
}

function actorScopeKey(api, where) {
  return `${scopeBaseKey(api, where)}:${currentTurnKey(api, where)}`
}

function clearStatusCacheFor(api, where, id) {
  const turnPrefix = `${actorScopeKey(api, where)}:`
  if (id) {
    statusPollCache.delete(turnPrefix + id)
    if (id === 'current') {
      statusPollCache.delete(`${turnPrefix}current`)
    } else {
      const cur = statusPollCache.get(`${turnPrefix}current`)
      if (cur?.reply?.data?.actionId === id) statusPollCache.delete(`${turnPrefix}current`)
    }
    return
  }
  const basePrefix = `${scopeBaseKey(api, where)}:`
  for (const key of statusPollCache.keys()) {
    if (key.startsWith(basePrefix)) statusPollCache.delete(key)
  }
}

export function actionTools({ api, where, observe, action, pollStatus, isActive, recheck }) {
  const clearStatusCache = (id) => clearStatusCacheFor(api, where, id)

  async function start(kind, args, exec) {
    const { x, y, facing, height, surface, placeId } = args
    const body = { kind, requestId: args.requestId || randomUUID() }
    if (!validId(body.requestId)) return fail('请求标识应为 1 至 128 个字符')
    const fishing = kind === 'fish_once'
    const coordinates = x !== undefined || y !== undefined
    if (fishing) {
      if (args.nearOwner !== undefined && typeof args.nearOwner !== 'boolean') return fail('nearOwner 只能为 true 或 false')
      const choices = [coordinates, placeId !== undefined, args.target !== undefined, args.nearOwner === true]
      if (choices.filter(Boolean).length > 1) return fail('同房成员、主人身边、地图坐标和地标只能指定一种，原地附近钓鱼请省略目标')
      if (!coordinates && (height !== undefined || surface !== undefined)) return fail('脚高和支撑层只可与地图 x、y 一起使用')
      if (placeId !== undefined && !validId(placeId)) return fail('请提供有效地标编号')
      if (surface !== undefined && !validId(surface)) return fail('请提供有效的支撑层标识')
    }
    if (kind === 'follow' || (fishing && (args.target !== undefined || args.nearOwner === true))) {
      let value = args.target
      if (value === undefined) {
        // 主人称呼仅在本轮发言者已核实时有意义，不能凭权限级别或同名角色推断。
        const owner = where?.sessionId && api.core?.hub?.turnSendersAllOwner?.(where.sessionId) === true
        if (!owner) return fail('无法确认本轮发言者为主人，请指定同房成员标识，例如 actor#12')
        value = api.settings().ownerTarget
        if (!value) return fail('请先在接鱼面板绑定主人游戏身份，或直接指定同房成员标识，例如 actor#12')
      }
      const match = typeof value === 'string' && /^(actor|player)#([^\s#]+)$/.exec(value.trim())
      if (!match) return fail('请指定同房成员标识，例如 actor#12 或 player#完整编号，不能用昵称猜。')
      body.target = { memberKind: match[1], memberId: match[2] }
    } else {
      if (coordinates) {
        if (!validPoint(args) || placeId) return fail('请提供一对地图数字坐标，或只提供地点编号')
        Object.assign(body, { x, y })
      } else if (placeId) body.placeId = placeId
      else if (kind === 'move') return fail('请指定地点编号或地图 x、y 坐标')
      if (surface) body.surface = surface
      if (height !== undefined) {
        if (!Number.isFinite(height)) return fail('脚高必须是有效数字')
        body.height = height
      }
      if (kind === 'move' && facing !== undefined) {
        if (!Number.isFinite(facing)) return fail('朝向必须是有效数字')
        body.f = facing
      }
    }
    const snap = await observe()
    if (!snap.ok) return snap
    if (typeof recheck === 'function') {
      const denied = await recheck()
      if (denied) return denied
    }
    if (snap.data?.seatKind === 'observe') return fail('旁观席不能执行动作，请先进入行动席')
    if (fishing) {
      const version = snap.data?.nearbyFishingVersion
      if (Number.isInteger(version) && version >= 1) body.shoreMode = 'nearby'
      // 旧站省略参数会直接去泉池钓台，只有显式地标请求才沿用旧协议。
      else if (!body.placeId) return fail('当前镇服不支持附近钓鱼，请升级镇服，或明确指定地标 placeId。未提交动作。')
    }
    if (snap.data?.actionsEnabled !== true) return fail('当前镇服或房间尚未启用连续行走，未提交动作')
    if (body.target) {
      if (body.target.memberKind === 'actor' && body.target.memberId === String(snap.data.actorId)) return fail(fishing ? '在自己附近钓鱼请省略目标' : '不能跟随自己，请选择另一名同房玩家')
      const m = snap.data.members?.find(m => m.memberKind === body.target.memberKind && String(m.memberId) === body.target.memberId)
      if (!m?.online || m.positionState !== 'known' || !m.position) {
        return { ok: false, code: 'TARGET_LOST', message: '目标不在同房、已离线或位置不可用，请重新观察' }
      }
    }
    clearStatusCache()
    const initial = describe(await action(body, { signal: exec?.signal }), kind)
    if (kind === 'move' && initial.ok && initial.data?.status === 'moving'
      && Number.isFinite(initial.data?.remaining) && initial.data.remaining <= waitConfig.shortMoveMaxMeters) {
      const settled = await waitActionSettle(initial, {
        kind,
        requestId: body.requestId,
        budgetMs: waitConfig.singleBudgetMs,
        signal: exec?.signal,
        pollStatus,
        isActive,
      })
      return receipt(settled, body.requestId)
    }
    return receipt(initial, body.requestId)
  }

  async function control(kind, { actionId = 'current' }) {
    if (typeof actionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(actionId)) return fail('请提供有效的动作编号')
    if (kind === 'stop') {
      clearStatusCache(actionId)
      return describe(await action({ kind, actionId }))
    }
    const prefix = `${actorScopeKey(api, where)}:`
    const now = statusClock.now()
    const cached = statusPollCache.get(prefix + actionId)
    if (cached && cached.inProgress && now - cached.at < STATUS_THROTTLE_MS) {
      const base = cached.reply
      return {
        ...base,
        throttled: true,
        message: `${base.message}（刚刚已查过进度，请勿在同一轮连续重复调用 town_action_status，先向玩家说明已出发或正在等待，下一轮再查结果）`,
      }
    }
    const reply = describe(await action({ kind, actionId }))
    if (reply.ok && IN_PROGRESS_STATUSES.has(reply.data?.status)) {
      if (statusPollCache.size > 256) statusPollCache.clear()
      const entry = { at: now, inProgress: true, reply }
      statusPollCache.set(prefix + actionId, entry)
      statusPollCache.set(`${prefix}current`, entry)
      if (reply.data?.actionId) statusPollCache.set(prefix + reply.data.actionId, entry)
    } else {
      clearStatusCache(actionId)
      if (reply.data?.actionId) clearStatusCache(reply.data.actionId)
    }
    return reply
  }

  return [
    defineTool({
      name: 'town_move',
      description: '沿可走路线前往指定地点或坐标。只提交一次，后台持续行走不会立刻返回到达，可直接回复玩家已出发，下一轮再用 town_action_status 查是否到达。',
      properties: { ...destination, facing: { type: 'number', description: '可选的到达朝向' } },
      execute: (args, exec) => start('move', args, exec),
    }),
    defineTool({
      name: 'town_follow',
      description: '持续跟随同房玩家，调用一次即可。「跟着我」省略 target 读取主人绑定，不能按昵称猜。用 town_stop 停下。',
      properties: { target: memberTarget, requestId },
      execute: (args, exec) => start('follow', args, exec),
    }),
    defineTool({
      name: 'town_fish_once',
      description: '自动走到同岸钓一竿。就在这钓时省略目标，来我这边钓用 nearOwner=true，指定同房成员用 target，地图坐标用 x/y，指定地标用 placeId。目标互斥。跟随中可直接调用，无需先停下。动作在后台持续进行，同一轮内勿反复调用 town_action_status 轮询结果。',
      properties: {
        ...destination, target: memberTarget,
        nearOwner: { type: 'boolean', description: '仅当主人明确要求来我这里钓时传 true，按当前接鱼线路的主人游戏身份定位' },
      },
      execute: (args, exec) => start('fish_once', args, exec),
    }),
    defineTool({
      name: 'town_action_status', description: '查看当前或指定动作的进度、终止原因与渔获。后台动作进行中时同一轮最多查询一次，勿连续重复调用；请先回复玩家当前进度，下一轮再查终态。',
      properties: { actionId }, execute: args => control('status', args),
    }),
    defineTool({
      name: 'town_stop', description: '停止当前或指定动作，已抛出的竿仍按镇服规则结算。',
      properties: { actionId }, execute: args => control('stop', args),
    }),
  ]
}

const GARDEN_OP_NAMES = {
  expand: '开荒新畦', till: '翻土', sow: '播种', water: '浇水', harvest: '收获',
  steal: '摘取成熟余果', place: '餐桌摆菜', clear: '撤下餐桌菜肴', deposit: '放鱼入池', withdraw: '从池中捞鱼',
}
const WORLD_OP_NAMES = {
  roof: '更换屋瓦', build: '摆放家具', remove: '收起家具', assign: '安排住民',
  list: '摊位上架', unlist: '摊位撤单', swap: '摊位换物',
}
const WORLD_ITEM_NAMES = { bench: '长椅', planter: '花箱', lantern: '街灯', tree: '花树', stall: '市集摊位', rug: '地毯' }
const ROOF_NAMES = { clay: '陶瓦', slate: '青石瓦', jade: '碧玉瓦' }
const GARDEN_STAGE_NAMES = { grass: '草地', soil: '已翻土', seed: '已播种', sprout: '发芽中', growing: '生长中', mature: '已成熟' }
const CROP_NAMES = { radish: '红白萝卜', carrot: '胡萝卜', wheat: '小麦' }
const PLOT_OPS = new Set(['expand', 'till', 'sow', 'water', 'harvest', 'steal'])
const BATCH_PLOT_OPS = new Set(['till', 'sow', 'water', 'harvest', 'steal'])
const VALID_CROPS = new Set(['radish', 'carrot', 'wheat'])
const VALID_WORLD_KINDS = new Set(['bench', 'lantern', 'tree', 'planter', 'rug', 'stall'])
const VALID_ROOFS = new Set(['clay', 'slate', 'jade'])

function normalizeGardenError(r, fallbackUpgrade) {
  if (!r || r.ok) return r
  if (r.code === 'CREDENTIAL_REQUIRED') {
    return { ...r, message: '庭院与私人世界操作需要长期角色令牌（请在接鱼面板配置长期角色凭据，不支持 OAuth 临时凭据）' }
  }
  if (r.code === 'NOT_FOUND' && fallbackUpgrade && String(r.message || '').includes('假镇服没配') === false) {
    return { ...r, message: fallbackUpgrade }
  }
  const msg = r.code && Object.hasOwn(reasons, r.code) && (!r.message || r.message === r.code)
    ? reasons[r.code]
    : r.message
  return { ...r, message: msg }
}

function summarizeInspect(d) {
  const sections = []
  if (d.roomId != null) {
    sections.push(`当前房间 ${d.roomId}${d.inGarden ? '（私人世界·庭院）' : '（非庭院）'}`)
  }
  if (d.state) {
    const st = d.state
    if (st.ended) {
      sections.push('庭院拜访已结束')
    } else {
      const plotSummary = Array.isArray(st.plots)
        ? st.plots.map((p) => {
            const cropText = p.crop ? (CROP_NAMES[p.crop] || p.crop) : ''
            const waterText = p.watered ? '已浇水' : ''
            const extraText = p.stage === 'mature' && p.extra ? '可偷' : ''
            return `#${p.slot}:${GARDEN_STAGE_NAMES[p.stage] || p.stage}${cropText ? `(${cropText})` : ''}${waterText ? `[${waterText}]` : ''}${extraText ? `[${extraText}]` : ''}`
          }).join(' ')
        : ''
      const dishText = st.dish ? (CROP_NAMES[st.dish] || st.dish) : '空'
      const pondCount = Array.isArray(st.pond) ? st.pond.length : 0
      sections.push(`庭院版本 v${st.version}（${st.host ? '本角色主持' : st.owner ? '同账号协助' : '受邀访客'}，房主${st.online ? '在线' : '离线'}）：地[${plotSummary}]，餐桌[${dishText}]，鱼池[${pondCount}/${st.pondCapacity ?? '?'}条]`)
      if (st.world) {
        const w = st.world
        const itemsText = Array.isArray(w.items) && w.items.length
          ? w.items.slice(0, 25).map((i) => {
              const name = WORLD_ITEM_NAMES[i.kind] || i.kind
              const res = i.resident ? `/住民#${i.resident}(${i.name || ''}${i.resting ? '·休憩' : ''})` : ''
              const trade = i.offer && i.wanted ? `/在售:${CROP_NAMES[i.offer] || i.offer}->${CROP_NAMES[i.wanted] || i.wanted}` : ''
              return `#${i.id}:${name}(${fmt(Number(i.x))},${fmt(Number(i.z))})${res}${trade}`
            }).join(' ')
          : '无'
        const resChoices = Array.isArray(w.residents) && w.residents.length
          ? `；可安排住民[${w.residents.map((r) => `#${r.id}:${r.name}`).join('、')}]`
          : ''
        sections.push(`私人世界 v${w.revision}（屋瓦[${ROOF_NAMES[w.roof] || w.roof}]，协作=${w.decorate ? '开' : '关'}）：物件[${itemsText}]${resChoices}`)
      }
    }
  }
  if (d.bag) {
    const c = d.bag.crops || {}
    const bagFish = Array.isArray(d.bag.fish) ? d.bag.fish.map((f) => `#${f.id}:${f.name || f.species}${f.canDeposit ? '' : '(不可入池)'}`).slice(0, 12).join(', ') : ''
    const pondList = Array.isArray(d.bag.pond) ? d.bag.pond.map((f) => `#${f.id}:${f.name || f.species}`).slice(0, 12).join(', ') : ''
    sections.push(`背包作物[萝卜=${c.radish ?? 0}, 胡萝卜=${c.carrot ?? 0}, 小麦=${c.wheat ?? 0}]；背包鱼[${bagFish || '无'}]；池中鱼[${pondList || '无'}]`)
  }
  if (Array.isArray(d.invites)) {
    const inv = d.invites.map((x) => `房间${x.roomId}(${x.name}${x.water ? '/浇水' : ''}${x.steal ? '/偷菜' : ''}${x.decorate ? '/布置' : ''})`).join('；')
    sections.push(`待接受邀请[${inv || '无'}]`)
  }
  if (d.friends && Array.isArray(d.friends.friends)) {
    const fl = d.friends.friends.map((f) => `${f.name}(#${f.id}${f.entered ? '/已入场' : f.invited ? '/已邀' : ''})`).join('、')
    sections.push(`可邀好友[${fl || '无'}]`)
  }
  return sections.join('\n') || '已取得庭院信息'
}

export function gardenTools({ api, where, observe, travel, invite, inspect, work, worldEdit, pollStatus, isActive, recheck }) {
  const clearStatusCache = (id) => clearStatusCacheFor(api, where, id)
  return [
    defineTool({
      name: 'town_world_travel',
      description: '在公共世界与私人世界（庭院）之间切换，或在自己主持的庭院中邀请/撤回好友。mode: open=回家开房/进己方庭院，accept=凭邀请进好友庭院（须 targetRoomId），return=回公共世界，invite/revoke=给好友发/撤庭院通行证（须 guestActorId）。',
      properties: {
        mode: { type: 'string', enum: ['open', 'accept', 'return', 'invite', 'revoke'], description: '操作模式' },
        targetRoomId: { type: 'integer', minimum: 1, description: 'mode=accept 时的目标庭院房间编号' },
        preferredRoomId: { type: 'integer', minimum: 1, description: 'mode=return 时优先返回的目标公共房间编号' },
        guestActorId: { type: 'integer', minimum: 1, description: 'mode=invite 或 revoke 时的好友角色编号' },
        water: { type: 'boolean', description: 'invite 时是否允许浇水' },
        steal: { type: 'boolean', description: 'invite 时是否允许偷菜' },
        decorate: { type: 'boolean', description: 'invite 时是否允许共同布置' },
      },
      required: ['mode'],
      execute: async (args) => {
        const mode = args?.mode
        if (!['open', 'accept', 'return', 'invite', 'revoke'].includes(mode)) {
          return fail('mode 须为 open、accept、return、invite 或 revoke')
        }
        if (mode === 'invite' || mode === 'revoke') {
          const guestActorId = Number(args?.guestActorId)
          if (!Number.isSafeInteger(guestActorId) || guestActorId < 1) {
            return fail('invite/revoke 模式须提供正整数 guestActorId')
          }
          const r = normalizeGardenError(
            await invite({
              guestActorId,
              water: args?.water === true,
              steal: args?.steal === true,
              decorate: args?.decorate === true,
              revoke: mode === 'revoke',
            }),
            '当前镇服暂不支持庭院邀请管理，请升级镇服',
          )
          if (!r.ok) return r
          return {
            ...r,
            message: mode === 'revoke' ? `已撤回角色 #${guestActorId} 的庭院邀请` : `已向角色 #${guestActorId} 发送庭院邀请`,
          }
        }
        if (mode === 'accept') {
          const tid = Number(args?.targetRoomId)
          if (!Number.isSafeInteger(tid) || tid < 1) return fail('accept 模式须提供正整数 targetRoomId')
        }
        let preferredTarget
        if (mode === 'return' && args?.preferredRoomId == null) {
          const originChatId = where?.sourceChatId || where?.chat?.chatId || ''
          if (isVerifiedOwnerTurn(api, where, originChatId)) {
            const rawOwner = String(api?.settings?.()?.ownerTarget || '').trim()
            const match = /^actor#([^\s#]+)$/.exec(rawOwner)
            if (match) preferredTarget = { memberKind: 'actor', memberId: match[1] }
          }
        }
        const r = normalizeGardenError(
          await travel({
            mode,
            ...(args?.targetRoomId != null ? { targetRoomId: Number(args.targetRoomId) } : {}),
            ...(args?.preferredRoomId != null ? { preferredRoomId: Number(args.preferredRoomId) } : {}),
            ...(preferredTarget ? { preferredTarget } : {}),
          }),
          '当前镇服暂不支持机器人世界切换，请升级镇服',
        )
        if (!r.ok) return r
        clearStatusCache()
        const d = r.data || {}
        const fallbackText = d.matchedOwner === true
          ? '（已回到主人所在公共房）'
          : d.fallbackReason === 'OWNER_IN_PRIVATE_ROOM'
            ? '（主人当前在私人房间，已回到公共房）'
            : d.fallbackReason === 'OWNER_OFFLINE'
              ? '（主人当前不在公共房，已回到公共房）'
              : d.fallbackReason === 'OWNER_ROOM_FULL'
                ? '（主人所在公共房已满，已回退到其他公共房）'
                : d.fallbackReason === 'OWNER_UNAUTHORIZED'
                  ? '（未匹配到可同房主人目标，已回到公共房）'
                  : ''
        const desc = mode === 'return'
          ? `已回到公共世界房间 ${d.roomId}${fallbackText}`
          : mode === 'open'
            ? `已进入己方私人世界（庭院）房间 ${d.roomId}`
            : `已进入好友庭院房间 ${d.roomId}`
        return { ...r, message: `${desc}${d.alreadyInRoom ? '（原已在场）' : ''}` }
      },
    }),
    defineTool({
      name: 'town_garden_inspect',
      description: '查看庭院地块状态、作物库存、餐桌摆菜、鱼池与背包渔获、收到的邀请或可邀好友。',
      properties: {
        scope: { type: 'string', enum: ['all', 'state', 'bag', 'invites', 'friends'], description: '查询范围，默认 all' },
        page: { type: 'integer', minimum: 1, description: '背包渔获页码（默认 1）' },
        species: { type: 'string', description: '按鱼种 assetKey 过滤背包渔获' },
      },
      execute: async (args) => {
        const scope = args?.scope || 'all'
        if (!['all', 'state', 'bag', 'invites', 'friends'].includes(scope)) {
          return fail('scope 须为 all、state、bag、invites 或 friends')
        }
        const r = normalizeGardenError(
          await inspect({
            scope,
            ...(args?.page != null ? { page: Number(args.page) } : {}),
            ...(typeof args?.species === 'string' && args.species.trim() ? { species: args.species.trim() } : {}),
          }),
          '当前镇服暂不支持庭院查看接口，请升级镇服',
        )
        if (!r.ok) return r
        const raw = r.data && typeof r.data === 'object' ? r.data : {}
        const d = scope !== 'all' && raw[scope] === undefined && !raw.actorId ? { [scope]: raw } : raw
        return { ...r, data: d, message: summarizeInspect(d) }
      },
    }),
    defineTool({
      name: 'town_garden_work',
      description: '在庭院中自动绕开房屋、围栏与鱼池走到目标位置旁并执行农作/餐桌/鱼池操作。till/sow/water/harvest/steal 支持传 all=true 或 slots 列表一次批量完成；工具会自动短等待结算（单步最多 15 秒，批量最多 35 秒）。',
      properties: {
        op: {
          type: 'string',
          enum: ['expand', 'till', 'sow', 'water', 'harvest', 'steal', 'place', 'clear', 'deposit', 'withdraw'],
          description: '操作类型',
        },
        slot: { type: 'integer', minimum: 0, maximum: 11, description: '单块地块编号 0~11（expand 须为 6~11；与 slots、all 互斥）' },
        slots: {
          type: 'array',
          items: { type: 'integer', minimum: 0, maximum: 11 },
          description: '批量操作地块编号列表 0~11（仅 till/sow/water/harvest/steal 支持，与 slot、all 互斥）',
        },
        all: {
          type: 'boolean',
          description: '传 true 自动处理当前庭院全部符合条件的地块（仅 till/sow/water/harvest/steal 支持，与 slot、slots 互斥）',
        },
        crop: { type: 'string', enum: ['radish', 'carrot', 'wheat'], description: 'sow/place 时的作物或菜肴种类' },
        catchId: { type: 'string', description: 'deposit/withdraw 时的渔获编号（用 town_garden_inspect 查询）' },
        expectedVersion: { type: 'integer', minimum: 1, description: '可选：期望的庭院版本号，防并发覆盖' },
        requestId,
      },
      required: ['op'],
      execute: async (args, exec) => {
        const op = args?.op
        if (!Object.hasOwn(GARDEN_OP_NAMES, op)) return fail('无效的庭院操作类型 op')
        const hasSlot = args?.slot !== undefined && args?.slot !== null
        const hasSlots = args?.slots !== undefined && args?.slots !== null
        const hasAll = args?.all !== undefined && args?.all !== null
        const firstSlot = op === 'expand' ? 6 : 0
        if (BATCH_PLOT_OPS.has(op)) {
          if (Number(hasSlot) + Number(hasSlots) + Number(hasAll) !== 1) {
            return fail('批量支持的地块操作须在 slot、slots 与 all: true 中且仅选择一种')
          }
          if (hasAll && args.all !== true) return fail('all 参数仅支持传入 true')
          if (hasSlots) {
            if (!Array.isArray(args.slots) || args.slots.length < 1 || args.slots.length > 12) {
              return fail('slots 须为长度 1~12 的地块编号数组')
            }
            const seen = new Set()
            for (const s of args.slots) {
              if (!Number.isInteger(s) || s < 0 || s > 11 || seen.has(s)) {
                return fail('slots 中不能包含越界或重复的地块编号（0~11）')
              }
              seen.add(s)
            }
          }
          if (hasSlot && (!Number.isInteger(args.slot) || args.slot < 0 || args.slot > 11)) {
            return fail('请提供有效的地块编号 slot（0~11）')
          }
        } else if (op === 'expand') {
          if (hasSlots || hasAll) return fail('expand 仅支持单块 slot 指定')
          if (!Number.isInteger(args?.slot) || args.slot < firstSlot || args.slot > 11) {
            return fail(`请提供有效的地块编号 slot（${firstSlot}~11）`)
          }
        } else if (hasSlot || hasSlots || hasAll) {
          return fail('餐桌与鱼池操作不需要传 slot、slots 或 all')
        }
        if ((op === 'sow' || op === 'place') && !VALID_CROPS.has(args?.crop)) {
          return fail('sow/place 操作须指定 crop（radish、carrot 或 wheat）')
        }
        if ((op === 'deposit' || op === 'withdraw') && (!args?.catchId || !/^[1-9]\d{0,18}$/.test(String(args.catchId)))) {
          return fail('deposit/withdraw 操作须提供有效的渔获编号 catchId')
        }
        const id = args?.requestId || randomUUID()
        if (!validId(id)) return fail('请求标识应为 1 至 128 个字符')
        if (id.startsWith('gb:')) return fail('请求标识不能使用系统保留前缀 gb:')

        const isBatch = hasSlots || hasAll
        const snap = await observe()
        if (!snap.ok) return snap
        if (typeof recheck === 'function') {
          const denied = await recheck()
          if (denied) return denied
        }
        if (snap.data?.seatKind === 'observe') return fail('旁观席不能执行庭院动作，请先进入行动席')
        if (!snap.data?.garden) return fail('当前不在庭院房间，请先用 town_world_travel(mode="open" 或 "accept") 进入庭院')
        if (snap.data?.actionsEnabled !== true) return fail('当前房间尚未启用连续动作，未提交庭院任务')
        if (!Number.isInteger(snap.data?.gardenAgentVersion) || snap.data.gardenAgentVersion < 1) {
          return fail('当前镇服暂不支持智能体庭院动作（缺少 gardenAgentVersion），请升级镇服')
        }
        if (isBatch && (!Number.isInteger(snap.data?.gardenBatchVersion) || snap.data.gardenBatchVersion < 1)) {
          return fail('当前镇服暂不支持批量庭院作业（缺少 gardenBatchVersion），请升级镇服或改为单块操作')
        }

        clearStatusCache()
        const body = {
          op,
          requestId: id,
          ...(hasSlot ? { slot: args.slot } : {}),
          ...(hasSlots ? { slots: args.slots } : {}),
          ...(hasAll ? { all: true } : {}),
          ...(args?.crop !== undefined ? { crop: args.crop } : {}),
          ...(args?.catchId !== undefined ? { catchId: String(args.catchId) } : {}),
          ...(args?.expectedVersion !== undefined ? { expectedVersion: Number(args.expectedVersion) } : {}),
        }
        const initial = describe(normalizeGardenError(await work(body, { signal: exec?.signal })), 'garden_act')
        const settled = await waitActionSettle(initial, {
          kind: 'garden_act',
          requestId: id,
          budgetMs: isBatch ? waitConfig.batchBudgetMs : waitConfig.singleBudgetMs,
          signal: exec?.signal,
          pollStatus,
          isActive,
        })
        return receipt(settled, id)
      },
    }),
    ...(typeof worldEdit === 'function' ? [defineTool({
      name: 'town_world_edit',
      description: '布置私人世界或操作市集摊位：切换屋瓦(roof)、摆放家具(build，省略坐标自动找空位)、收起家具(remove)、安排/清空住民(assign，residentActorId 传空串清除)、摊位挂单/撤单/换物(list|unlist|swap，任何已入园有效访客靠近摊位均可换物)。动作受持久化幂等回执与动态避障保护，后台进行中勿在同轮连续查 town_action_status。',
      properties: {
        op: {
          type: 'string',
          enum: ['roof', 'build', 'remove', 'assign', 'list', 'unlist', 'swap'],
          description: '操作类型',
        },
        roof: { type: 'string', enum: ['clay', 'slate', 'jade'], description: 'op=roof 时的屋瓦风格' },
        kind: { type: 'string', enum: ['bench', 'lantern', 'tree', 'planter', 'rug', 'stall'], description: 'op=build 时的家具种类' },
        x: { type: 'number', description: 'op=build 时可选世界 X（须落在 0.5 米网格；与 z 同留空则自动选位）' },
        z: { type: 'number', description: 'op=build 时可选世界 Z（须落在 0.5 米网格）' },
        turn: { type: 'integer', minimum: 0, maximum: 3, description: 'op=build 时的旋转方向 0~3（默认 0）' },
        itemId: { type: 'integer', minimum: 1, description: 'remove/assign/list/unlist/swap 时的目标物件编号' },
        residentActorId: { type: 'string', description: 'op=assign 时要安排的本账号角色编号，传空串 "" 清空住民' },
        offer: { type: 'string', enum: ['radish', 'carrot', 'wheat'], description: 'list/swap 时摊位给出的作物' },
        wanted: { type: 'string', enum: ['radish', 'carrot', 'wheat'], description: 'list/swap 时摊位换入的作物' },
        expectedVersion: { type: 'integer', minimum: 0, description: '可选：期望的私人世界版本号 world.revision，防并发覆盖' },
        requestId,
      },
      required: ['op'],
      execute: async (args, exec) => {
        const op = args?.op
        if (!Object.hasOwn(WORLD_OP_NAMES, op)) return fail('无效的私人世界操作类型 op')
        if (op === 'roof' && !VALID_ROOFS.has(args?.roof)) {
          return fail('切换屋瓦须指定 roof（clay、slate 或 jade）')
        }
        if (op === 'build') {
          if (!VALID_WORLD_KINDS.has(args?.kind)) return fail('摆放家具须指定 kind（bench、lantern、tree、planter、rug 或 stall）')
          if ((args?.x !== undefined) !== (args?.z !== undefined)) return fail('坐标 x 与 z 须同时提供或同时省略')
          if (args?.x !== undefined && (!Number.isFinite(args.x) || !Number.isFinite(args.z) || !Number.isInteger(args.x * 2) || !Number.isInteger(args.z * 2))) {
            return fail('摆放坐标 x、z 须落在 0.5 米网格上')
          }
          if (args?.turn !== undefined && (!Number.isInteger(args.turn) || args.turn < 0 || args.turn > 3)) {
            return fail('转向 turn 须为 0~3 的整数')
          }
        } else if (op !== 'roof') {
          const itemId = Number(args?.itemId ?? args?.id)
          if (!Number.isSafeInteger(itemId) || itemId < 1) return fail('请提供有效的物件编号 itemId')
          if ((op === 'list' || op === 'swap') && (!VALID_CROPS.has(args?.offer) || !VALID_CROPS.has(args?.wanted) || args.offer === args.wanted)) {
            return fail('list/swap 操作须指定不同的 offer 与 wanted 作物（radish、carrot 或 wheat）')
          }
          if (op === 'assign') {
            const rawRes = args?.residentActorId !== undefined ? args.residentActorId : args?.resident
            if (rawRes === undefined) return fail('assign 操作须指定 residentActorId（传空串 "" 可清空住民）')
          }
        }
        const id = args?.requestId || randomUUID()
        if (!validId(id)) return fail('请求标识应为 1 至 128 个字符')

        const snap = await observe()
        if (!snap.ok) return snap
        if (typeof recheck === 'function') {
          const denied = await recheck()
          if (denied) return denied
        }
        if (snap.data?.seatKind === 'observe') return fail('旁观席不能操作私人世界，请先进入行动席')
        if (!snap.data?.garden) return fail('当前不在私人世界，请先用 town_world_travel(mode="open" 或 "accept") 进入庭院/私人世界')
        if (snap.data?.actionsEnabled !== true) return fail('当前房间尚未启用连续动作，未提交世界布置任务')
        if (!Number.isInteger(snap.data?.worldAgentVersion) || snap.data.worldAgentVersion < 1) {
          return fail('当前镇服暂不支持智能体私人世界布置与换物（缺少 worldAgentVersion），请升级镇服')
        }

        clearStatusCache()
        const body = {
          op,
          requestId: id,
          ...(args?.roof !== undefined ? { roof: args.roof } : {}),
          ...(args?.kind !== undefined ? { kind: args.kind } : {}),
          ...(args?.x !== undefined ? { x: Number(args.x), z: Number(args.z) } : {}),
          ...(args?.turn !== undefined ? { turn: Number(args.turn) } : {}),
          ...(args?.itemId !== undefined || args?.id !== undefined ? { itemId: Number(args?.itemId ?? args?.id) } : {}),
          ...(args?.residentActorId !== undefined || args?.resident !== undefined
            ? { residentActorId: (args?.residentActorId ?? args?.resident) === '' ? null : (args?.residentActorId ?? args?.resident) }
            : {}),
          ...(args?.offer !== undefined ? { offer: args.offer } : {}),
          ...(args?.wanted !== undefined ? { wanted: args.wanted } : {}),
          ...(args?.expectedVersion !== undefined ? { expectedVersion: Number(args.expectedVersion) } : {}),
        }
        const initial = describe(normalizeGardenError(await worldEdit(body, { signal: exec?.signal })), 'world_edit')
        const settled = await waitActionSettle(initial, {
          kind: 'world_edit',
          requestId: id,
          budgetMs: waitConfig.singleBudgetMs,
          signal: exec?.signal,
          pollStatus,
          isActive,
        })
        return receipt(settled, id)
      },
    })] : []),
  ]
}

export function rideTools({ api, where, observe, ride, pollStatus, isActive, recheck }) {
  return [
    defineTool({
      name: 'town_ride',
      description: '在小镇街道上试坐单车（bike）或马车（coach）或下车（leave）。sit 时会自动走到对应停靠点再坐上（同一辆车先到先得）；下车传 action="leave"。',
      properties: {
        action: { type: 'string', enum: ['sit', 'leave'], description: 'sit=走到停靠点并试坐，leave=下车' },
        vehicle: { type: 'string', enum: ['bike', 'coach'], description: '载具类型：bike（单车）或 coach（马车）；sit 时必填，leave 时可省略' },
        requestId,
      },
      required: ['action'],
      execute: async (args, exec) => {
        const action = args?.action
        const vehicle = args?.vehicle
        if (action !== 'sit' && action !== 'leave') {
          return fail('action 须为 sit 或 leave')
        }
        if (action === 'sit' && !VALID_RIDE_VEHICLES.has(vehicle)) {
          return fail('sit 时必须指定 vehicle（bike 或 coach）')
        }
        if (vehicle !== undefined && !VALID_RIDE_VEHICLES.has(vehicle)) {
          return fail('vehicle 须为 bike 或 coach')
        }
        const id = args?.requestId || randomUUID()
        if (!validId(id)) return fail('请求标识应为 1 至 128 个字符')

        const snap = await observe()
        if (!snap.ok) return snap
        if (typeof recheck === 'function') {
          const denied = await recheck()
          if (denied) return denied
        }
        if (snap.data?.seatKind === 'observe') return fail('旁观席不能试坐单车或马车，请先进入行动席')
        if (snap.data?.actionsEnabled !== true) return fail('当前房间尚未启用连续动作，未提交试坐动作')
        if (!Number.isInteger(snap.data?.rideAgentVersion) || snap.data.rideAgentVersion < 1) {
          return fail('当前镇服暂不支持智能体单车/马车试坐（缺少 rideAgentVersion），请升级镇服')
        }

        clearStatusCacheFor(api, where)
        const rideKind = action === 'leave' ? 'dismount' : 'ride'
        const initial = describe(await ride({
          action,
          ...(vehicle !== undefined ? { vehicle } : {}),
          requestId: id,
        }, { signal: exec?.signal }), rideKind)
        const settled = await waitActionSettle(initial, {
          kind: rideKind,
          requestId: id,
          budgetMs: waitConfig.singleBudgetMs,
          signal: exec?.signal,
          pollStatus,
          isActive,
        })
        return receipt(settled, id)
      },
    }),
  ]
}
