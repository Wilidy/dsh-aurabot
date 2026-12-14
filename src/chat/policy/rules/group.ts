export const DEFAULT_GROUP_POLICY = {
  proactiveEnabled: true,
  engagedEnabled: null,
  interjectChance: 0.22,
  cooldownSec: 60,
  maxPerHour: 10,
  quietHours: [1, 8],

  guestQuietFrom: null,
  guestQuietTo: null,
  minRecentMessages: 2,
  activeWindowSec: 300,

  interests: [
    '白米饭',
    '米饭',
    '吃饭',
    '好吃',
    '饿了',
    '游戏',
    '追剧',
    '番剧',
    '动漫',
    '猫',
    '狗',
    '鲸鱼',
    '鱼',
    '睡觉',
    '熬夜',
    '困',
    '天气',
    '下雨',
    '表情包',
    '女仆',
    '可爱',
    '奶茶',
    '甜品',
  ],
  engagedMax: 4,
  burstMax: 8,
  burstWindowSec: 120,
  ignoreAtOthers: false,
  mustMaxPerHour: 100,
}

export function policyFor(global, overrides, groupId) {
  const g = { ...DEFAULT_GROUP_POLICY, ...(global || {}) }
  const o = overrides && overrides[String(groupId)]
  return o ? { ...g, ...o } : g
}

function guestQuietActive(now, from, to) {
  const parse = (v) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim())
    if (!m) return null
    const h = Number(m[1])
    const mi = Number(m[2])
    return h >= 0 && h <= 23 && mi >= 0 && mi <= 59 ? h * 60 + mi : null
  }
  const a = parse(from)
  const b = parse(to)
  if (a === null || b === null || a === b) return false
  const d = new Date(now)
  const cur = d.getHours() * 60 + d.getMinutes()
  return a < b ? cur >= a && cur < b : cur >= a || cur < b
}

export function inQuietHours(hour, quiet) {
  if (!Array.isArray(quiet) || quiet.length !== 2) return false
  const [a, b] = quiet.map(Number)
  if (a === b) return false
  return a < b ? hour >= a && hour < b : hour >= a || hour < b
}

export function groupBudgetReason(
  mode: string,
  policy,
  times: number[],
  now: number,
  exempt = false,
) {
  if (mode === 'must')
    return !exempt && policy.mustMaxPerHour > 0 && times.length >= policy.mustMaxPerHour
      ? '本小时被叫次数已达上限'
      : ''
  if (
    mode === 'interject' &&
    (times.length >= policy.maxPerHour || times.some((at) => now - at < policy.cooldownSec * 1000))
  )
    return '旁听预算或间隔'
  return ''
}

export function groupBurstReached(policy, times: number[], now: number) {
  return times.filter((at) => now - at < policy.burstWindowSec * 1000).length >= policy.burstMax
}

export function decideGroupReply(p) {
  const pol = p.policy || DEFAULT_GROUP_POLICY
  const scene = p.scene
  const quiet = (reason: string) => ({ reply: false, mode: 'none', reason })
  const accept = (mode: string) => ({ reply: true, mode, reason: scene.reason })
  if (!p.fromOwner && guestQuietActive(p.now, pol.guestQuietFrom, pol.guestQuietTo))
    return quiet('对外静默窗口')
  const called = scene.kind === 'direct'
  if (called) {
    const times = (p.mustTimes || []).filter((t) => p.now - t < 3600_000)
    const reason = groupBudgetReason('must', pol, times, p.now, p.fromOwner)
    if (reason) return quiet(reason)
    return accept('must')
  }
  if (scene.kind === 'ambiguous' || scene.kind === 'background') return quiet(scene.reason)
  if (p.continuing) return accept('engaged')
  if (inQuietHours(p.hour, pol.quietHours)) return quiet('静默时段')
  if (scene.directFollowup && pol.engagedEnabled !== false && pol.engagedMax > 0)
    return accept('engaged')
  if (groupBurstReached(pol, p.botReplyTimes || [], p.now)) return quiet('短时间发言已达上限')
  if (scene.kind === 'continue') {
    if (
      !(pol.engagedEnabled ?? pol.interjectChance > 0) ||
      (scene.engagedRun || 0) >= pol.engagedMax
    )
      return quiet('群聊续接关闭或已达连续次数上限')
    return accept('engaged')
  }
  if (p.joined && (pol.engagedEnabled ?? true) && p.engagedRun < pol.engagedMax)
    return accept('engaged')
  if (!pol.proactiveEnabled || pol.interjectChance <= 0) return quiet('主动旁听关闭')
  const times = (p.interjectTimes || []).filter((t) => p.now - t < 3600_000)
  const reason = groupBudgetReason('interject', pol, times, p.now)
  if (reason) return quiet(reason)
  if (p.recentCount < pol.minRecentMessages && !scene.anchored) return quiet('等待更多群消息')
  if (!scene.anchored && (p.rand || Math.random)() >= pol.interjectChance) return quiet('本次旁听')
  return accept('interject')
}

export function pickDirectRequester(fresh) {
  const direct = fresh.filter((x) => x.direct && x.uid && x.mid && String(x.mid) !== '0')
  if (new Set(direct.map((x) => String(x.uid))).size !== 1) return null
  const target = direct.at(-1)
  return { mid: String(target.mid), uid: String(target.uid) }
}

export function engagedHint(run = 0) {
  const said =
    run > 1
      ? `你已经连着接了 ${run - 1} 次，这期间没人叫你或回你，如果大家没接你的话可以自然停下。`
      : ''
  return `（群里这段没直接叫你，但话题和你沾边。${said}有想搭的话就自然接一句；实在接不上或话题重复无聊时再回 [沉默]）`
}

export function sameNameNote(lines) {
  const byName = new Map()
  for (const x of lines) {
    if (!x.nick || !x.uid) continue
    if (!byName.has(x.nick)) byName.set(x.nick, new Set())
    byName.get(x.nick).add(String(x.uid))
  }
  const dup = [...byName].filter(([, ids]) => ids.size > 1).map(([name]) => `「${name}」`)
  return dup.length
    ? `【注意：${dup.join('、')}这个名字不止一个人在用，他们是不同的人，按消息的 userId 区分，别把一个人的事安到另一个人头上。】
`
    : ''
}

type RoleQueryOptions = Partial<Record<'fresh', boolean>>
const ROLE_TTL = 10 * 60_000
export const ROLE_LABEL = { owner: '群主', admin: '管理员', member: '普通成员' }

export function createGroupRoles({ bot, getConfig, log }) {
  const cache = new Map()
  const inflight = new Map()

  async function fetchRole(gid) {
    const r = await bot().internal(
      'get_group_member_info',
      { group_id: Number(gid), user_id: Number(bot().selfId), no_cache: true },
      { timeoutMs: 8000 },
    )
    const role = ['owner', 'admin', 'member'].includes(r && r.role) ? r.role : 'member'
    cache.set(String(gid), { role, at: Date.now() })
    return role
  }

  async function get(gid, { fresh = false }: RoleQueryOptions = {}) {
    const c = cache.get(String(gid))
    if (!fresh && c && Date.now() - c.at < ROLE_TTL) return c.role
    if (!inflight.has(String(gid))) {
      inflight.set(
        String(gid),
        fetchRole(gid)
          .catch((error) => {
            log?.debug(`查群 ${gid} 里的身份失败：`, error.message)
            return c ? c.role : ''
          })
          .finally(() => inflight.delete(String(gid))),
      )
    }
    return inflight.get(String(gid))
  }

  function peek(gid) {
    const c = cache.get(String(gid))
    if (!c || Date.now() - c.at >= ROLE_TTL) get(gid).catch(() => {})
    return c ? c.role : ''
  }

  const canManage = (role) => role === 'owner' || role === 'admin'

  return { get, peek, canManage, label: (role) => ROLE_LABEL[role] || '不清楚' }
}
