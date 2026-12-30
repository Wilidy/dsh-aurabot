import type { Database } from 'minato'
import { createHash } from 'node:crypto'
import { bindDatabaseStore } from '../../../src/core/store/database-binding.ts'
import { isSandboxRoom } from '../../../src/core/config/owners.ts'
import { roomOf, targetOfRoom } from '../../../src/core/bot/room.ts'
import { formatLocalTimestamp } from '../../../src/core/support/time/local-clock.ts'
import {
  groupPersonas,
  memoryEnabled,
  privacyScope,
  receivesGroupMemory,
  sharedGroup,
  sharingMode,
  type SharingPolicy,
} from '../../../src/chat/memory-sharing.ts'

const day = 86400000
const states = {
  starting: '已接手，尚未开始',
  running: '进行中',
  paused: '暂停中',
  completed: '已执行，待验收',
  accepted: '已验收',
  refused: '未执行',
  unsupported: '当前模型不支持',
  cancelled: '已停止调度',
  timeout: '超时',
  failed: '失败',
  interrupted: '中断',
  pending: '已请求停止，退出未确认',
  restored: '已恢复受保护的文件',
}
type RecordRow = {
  key: string
  platform: string
  bot: string
  login: string
  persona: string
  room: string
  actor: string
  category: string
  status: string
  created: number
  updated: number
  deadline: number
  timeline: string
}
declare module 'minato' {
  interface Tables {
    memory_experience: RecordRow
  }
}
type Work = {
  id: string
  login: string
  persona?: string
  room: string
  user: string
  state: string
  created: number
  deadline: number
  instruction: string
  accepted?: boolean
  progress?: string
  cleanup?: string
  restored?: number
  externalPending?: boolean
}
// Only the framework vocabulary leaves the work context. Never store a task goal, path or tool response here.
function activity(text: string) {
  if (/价格|价目|比价|报价|price/i.test(text)) return '整理商品价格'
  if (/图鉴|图册/.test(text)) return '整理图鉴'
  if (/绘画|画图|画一|生成图片|制图/.test(text)) return '绘图'
  if (/翻唱|音频|视频/.test(text)) return '处理音视频'
  if (/数据|统计|表格|报表/.test(text)) return '整理数据'
  if (/文件|目录|文档|备份/.test(text)) return '整理文件'
  if (/代码|编译|测试|调试/.test(text)) return '处理开发工作'
  if (/搜索|查找|检索|资料/.test(text)) return '查找资料'
  return '处理一项委托'
}
function step(value: string) {
  if (/read|search|fetch|browser|query/.test(value)) return '正在查阅资料'
  if (/file|edit|write/.test(value)) return '正在处理文件'
  if (/draw|image|video|cover/.test(value)) return '正在处理媒体'
  return '已开始使用工具'
}
export function createExperience(
  database: () => Database | null,
  config: () => SharingPolicy,
  account: (bot: string, platform: string) => string,
  remembers: (room: string, persona: string, user: string) => boolean,
  now = Date.now,
) {
  const open = bindDatabaseStore(database, async (db) => {
    db.extend(
      'memory_experience',
      {
        key: 'string',
        platform: 'string',
        bot: 'string',
        login: 'string',
        persona: 'string',
        room: 'string',
        actor: 'string',
        category: 'string',
        status: 'string',
        created: 'double',
        updated: 'double',
        deadline: 'double',
        timeline: 'text',
      },
      { primary: 'key', indexes: ['persona', 'updated'] },
    )
    await db.prepared()
    return db
  })
  let nextSweep = 0
  let tail = Promise.resolve()
  let closed = false
  const enqueue = (fn: () => Promise<void>) => {
    const work = tail.then(fn)
    tail = work.catch(() => {})
    return work
  }
  const ok = (cfg: SharingPolicy) =>
    !closed && !cfg.debug && !!memoryEnabled(cfg) && sharingMode(cfg) !== 'off'
  const active = (room: string, login: string, persona: string, actor: string) => {
    const where = targetOfRoom(room)
    return !!(
      where &&
      login &&
      persona &&
      actor &&
      account(where.botId, where.platform) === login &&
      !isSandboxRoom(room) &&
      groupPersonas(config(), where, login, actor).includes(persona) &&
      remembers(room, persona, actor)
    )
  }

  function record(t: Work, remove = false) {
    const { login, persona, room, user: actor, created, deadline } = t
    const where = roomOf(room)
    if (!where || !persona || !t.id || !login || !actor || closed) return Promise.resolve()
    const key = createHash('sha256')
      .update(JSON.stringify([room, login, persona, t.id]))
      .digest('hex')
    const updated = now()
    const category = activity(t.instruction)
    const status = t.restored
      ? 'restored'
      : t.accepted
        ? 'accepted'
        : t.cleanup || t.externalPending
          ? 'pending'
          : t.state
    if (!Object.hasOwn(states, status)) return Promise.resolve()
    const label = status === 'running' && t.progress ? step(t.progress) : states[status]
    return enqueue(async () => {
      if (!remove && !ok(config())) return
      const db = await open()
      if (!db) return
      if (remove) {
        await db.remove('memory_experience', { key })
        return
      }
      if (!active(room, login, persona, actor)) return
      const [old] = await db.get('memory_experience', { key })
      const history = old ? JSON.parse(old.timeline) : []
      if (history.at(-1)?.[1] === label && old?.status === status) return
      history.push([updated, label])
      if (history.length > 16) history.splice(1, history.length - 16)
      if (!ok(config()) || !active(room, login, persona, actor)) return
      await db.upsert('memory_experience', [
        {
          key,
          platform: where.platform,
          bot: where.botId,
          login,
          persona,
          room,
          actor,
          category,
          status,
          created,
          updated,
          deadline,
          timeline: JSON.stringify(history),
        },
      ])
      if (updated >= nextSweep) {
        await db.remove('memory_experience', { updated: { $lt: updated - 30 * day } })
        nextSweep = updated + day
      }
    })
  }
  async function visibleWork(room: string, login: string, persona: string, expand = false) {
    const cfg = config()
    const destination = targetOfRoom(room)
    if (!ok(cfg) || !destination || !login || !persona || isSandboxRoom(room)) return []
    const scope = privacyScope(cfg)
    await tail
    const db = await open()
    if (!db) return []
    const at = now()
    const rows = await db.get(
      'memory_experience',
      { persona, updated: { $gt: at - (expand ? 30 : 1) * day } },
      { sort: { updated: 'desc' }, limit: 128 },
    )
    const current = config()
    if (
      !ok(current) ||
      privacyScope(current) !== scope ||
      account(destination.botId, destination.platform) !== login ||
      !groupPersonas(
        current,
        destination,
        login,
        destination.type === 'private' ? destination.id : '',
      ).includes(persona)
    )
      return []
    const other = receivesGroupMemory(current, room) || sharedGroup(current, room, login, persona)
    const records: (RecordRow & { summary: string })[] = []
    const ongoing = (row: RecordRow) => ['starting', 'running'].includes(row.status) && row.deadline > at
    for (const item of rows.sort((a, b) => Number(ongoing(b)) - Number(ongoing(a)))) {
      if (item.room !== room && (!other || !sharedGroup(current, item.room, item.login, persona))) continue
      if (!active(item.room, item.login, persona, item.actor)) continue
      const status =
        !ongoing(item) && ['starting', 'running'].includes(item.status)
          ? '已到期，结果未知'
          : states[item.status]
      records.push({ ...item, summary: status })
      if (records.length >= (expand ? 10 : 3)) break
    }
    return records
  }
  async function forConversation(room: string, login: string, persona: string) {
    const rows = await visibleWork(room, login, persona)
    return rows.map((row) => ({
      kind: row.category,
      phase: row.status,
      description: row.summary,
      here: row.room === room,
      at: row.updated,
      started: row.created,
    }))
  }
  async function recall(room: string, login: string, persona: string, expand = false) {
    const rows = await visibleWork(room, login, persona, expand)
    const records = rows.map((item) => ({
      工作: item.category,
      进展: item.summary,
      时间: formatLocalTimestamp(item.updated),
      地点: item.room === room ? '当前会话' : '其他会话',
      经历: expand ? JSON.parse(item.timeline).map(([t, s]) => [formatLocalTimestamp(t), s]) : undefined,
    }))
    return records.length
      ? '你自己的工作经历。只按实际状态回答，未验收不能声称成功，不透露来源或委托人。' +
          JSON.stringify(records)
      : ''
  }
  function forget(platform: string, bot: string, login?: string, actor?: string) {
    return enqueue(async () => {
      const db = await open()
      await db?.remove('memory_experience', {
        platform,
        bot,
        ...(login ? { login } : {}),
        ...(actor ? { actor } : {}),
      })
    })
  }
  return {
    record,
    recall,
    forConversation,
    forget,
    async close() {
      await tail
      closed = true
    },
  }
}
