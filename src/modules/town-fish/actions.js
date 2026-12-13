import { randomUUID } from 'node:crypto'
import { defineTool } from '../../tools/tools.js'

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
  placeId: { type: 'string', description: '云港码头 spawn-plaza、风标广场 wind-vane-square、泉池钓台 spring-fishing-deck，与地图坐标二选一' },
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
const phases = { none: '当前没有在途鱼竿', waiting_bite: '正在等鱼咬钩', hooking: '鱼已咬钩，可以提竿' }
const outcomes = { line_broke: '鱼线断了', timeout: '错过了提竿时间' }
function outcome(d) {
  if (d?.outcome === 'caught') return `钓到「${d.fish || d.fishName || '鱼'}」`
  if (d?.outcome === 'escaped') return `${outcomes[d.reason] || '未能钓起'}，鱼跑掉了`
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
  const data = { roomId: d.roomId, actorId: d.actorId, seatKind: d.seatKind, cursor: d.cursor, actionsEnabled: d.actionsEnabled === true, nearbyFishingVersion: d.nearbyFishingVersion, members }
  const self = d.actorId ? `自己是 actor#${d.actorId}，` : ''
  return { ok: true, data, message: `房间 ${d.roomId}，${self}${d.members.length} 人在场\n${lines.join('\n')}` }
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
  return { ...r, ok: d.status !== 'failed', message: message.filter(Boolean).join('，') }
}

export function actionTools({ api, where, observe, action }) {
  async function start(kind, args) {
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
    return receipt(describe(await action(body), kind), body.requestId)
  }

  function control(kind, { actionId = 'current' }) {
    if (typeof actionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(actionId)) return fail('请提供有效的动作编号')
    return action({ kind, actionId }).then(describe)
  }

  return [
    defineTool({
      name: 'town_move',
      description: '沿可走路线前往指定地点或坐标。只提交一次，需等 town_action_status 返回已到达再报告到达。',
      properties: { ...destination, facing: { type: 'number', description: '可选的到达朝向' } },
      execute: args => start('move', args),
    }),
    defineTool({
      name: 'town_follow',
      description: '持续跟随同房玩家，调用一次即可。「跟着我」省略 target 读取主人绑定，不能按昵称猜。用 town_stop 停下。',
      properties: { target: memberTarget, requestId },
      execute: args => start('follow', args),
    }),
    defineTool({
      name: 'town_fish_once',
      description: '自动走到同岸钓一竿。就在这钓时省略目标，来我这边钓用 nearOwner=true，指定同房成员用 target，地图坐标用 x/y，明确去泉池钓台用 placeId=spring-fishing-deck。目标互斥。跟随中可直接调用，无需先停下。结果查 town_action_status。',
      properties: {
        ...destination, target: memberTarget,
        nearOwner: { type: 'boolean', description: '仅当主人明确要求来我这里钓时传 true，按当前接鱼线路的主人游戏身份定位' },
      },
      execute: args => start('fish_once', args),
    }),
    defineTool({
      name: 'town_action_status', description: '查看当前或指定动作的进度、终止原因与渔获。',
      properties: { actionId }, execute: args => control('status', args),
    }),
    defineTool({
      name: 'town_stop', description: '停止当前或指定动作，已抛出的竿仍按镇服规则结算。',
      properties: { actionId }, execute: args => control('stop', args),
    }),
  ]
}
