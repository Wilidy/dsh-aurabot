import { scopeActions, scopeFields, scopeOperation } from './scope-operations.ts'
import { defineTool, str, bool, int } from '../../../src/tools/index.ts'
import {
  isOwner,
} from '../../../src/chat/policy/rules/access.ts'
import {
  isGroupSettingsId,
  planGroupSettings,
  readSettings,
} from '../../../src/chat/policy/rules/group-settings.ts'
import { roomKey } from '../../../src/core/bot/room.ts'

export { planGroupSettings, readSettings }

const visible = (cfg, chat, scope) =>
  chat.kind === 'private' && isOwner(cfg, chat.userId, scope)

export function groupSettingsTool(env, { chat, sessionId, bot, target }) {
  const scope = { platform: target.platform, botId: target.botId }
  if (!visible(env.root.config, chat, scope)) return null
  const report = (cfg, id) =>
    readSettings(
      cfg,
      id,
      scope.platform,
      env.chat.mutedUntil(roomKey({ ...scope, type: 'group', id })),
      scope.botId,
    )
  const permitted = (cfg) => visible(cfg, chat, scope) && env.turnFromOwner(sessionId)
  const scopes = typeof env.scopeControl === 'function'
  const login = bot?.selfId
  return defineTool({
    name: 'group_settings',
    description:
      '仅管理员或主人私聊：查看或修改群接话设置，只在本人明确要求时改动，不猜群号。list 分页查机器人全部群（有 next_offset 续读）；get 单群查询；set 仅传要改的参数，别动的项必须省略；reset 仅恢复接话继承。放行或移出会话请用 chat_whitelist。以本次回执为准，有暂停/总开关/调试提示时一并说明。' + (scopes ? '分组和过滤条件在白名单之后生效。groups 查分组，inspect 查插件和范围，create 创建，assign/remove 增减会话，move 移入插件，enable 启停，test 测试当前会话设置，undo 撤销。需要确认时先向用户说明影响。' : ''),
    properties: {
      action: {
        ...str('list 全群总览 / get 单群详情 / set 修改 / reset 恢复该群接话默认'),
        enum: ['list', 'get', 'set', 'reset', ...(scopes ? scopeActions : [])],
      },
      group_id: str('get/set/reset 填原始群 ID（保留前导零）；list 不填'),
      offset: int('分页填上次返回的 next_offset'),
      ...(scopes && scopeFields),
      proactive: bool('主动插话开关；省略不改'),
      engaged: bool('窗口接话开关；省略不改'),
    },
    required: ['action'],
    execute: async (args) => {
      const cfg = env.root.config
      if (!permitted(cfg))
        return { ok: false, message: '只有主人私聊且名单管理权限开启时才能管理群设置；未修改。' }
      if (scopes && typeof args.action === 'string' && scopeActions.includes(args.action)) {
        try {
          if (!login || bot.selfId !== login || target.type !== 'private' || String(target.id) !== String(chat.userId))
            return { ok: false, changed: false, message: '私聊或登录账号已变化，请重新发起请求。' }
          return await scopeOperation(env, { args, scope, chat, bot, permitted })
        } catch {
          return { ok: false, message: '当前分组不可用，请刷新后重试。' }
        }
      }
      if (args.action === 'list') {
        const offset = Object.hasOwn(args, 'offset') ? args.offset : 0
        const badOffset = typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0
        if (Object.keys(args).some((k) => !['action', 'offset'].includes(k)) || badOffset)
          return {
            ok: false,
            message: '全群总览只用于查询，不能同时指定群号或修改开关。请重新查询。',
          }
        let rows
        try {
          rows = (await bot.getGuildList()).map((g) => ({ group_id: g.id, group_name: g.name }))
        } catch (error) {
          env.logger.warn('读取全群列表失败：', error.message)
          return {
            ok: false,
            message: '暂时读取不到所在群列表，本次未完成全群查询。可稍后重试，或指定群号单独查看。',
          }
        }
        const current = env.root.config
        if (!permitted(current))
          return { ok: false, message: '查询期间管理权限已改变，未返回群列表。' }
        if (!Array.isArray(rows) || rows.some((row) => !isGroupSettingsId(row?.group_id)))
          return { ok: false, message: '收到的群列表不完整，本次未完成全群查询，请稍后重试。' }
        const joined = [...new Map(rows.map((row) => [String(row.group_id), row])).values()].sort(
          (a, b) =>
            a.group_id.localeCompare(b.group_id, 'en', { numeric: true }) ||
            a.group_id.localeCompare(b.group_id, 'en'),
        )
        if (offset > 0 && offset >= joined.length)
          return { ok: false, message: '群列表已变化，请从头重新查询。' }
        const groups = joined.slice(offset, offset + 20).map((row): any => {
          const state = report(current, String(row.group_id)).state
          return {
            ...state,
            name: String(row.group_name || '群')
              .replace(/\s+/g, ' ')
              .slice(0, 40),
          }
        })
        const next = offset + groups.length < joined.length ? offset + groups.length : null
        const heading = joined.length
          ? `共 ${joined.length} 个群，本次列出第 ${offset + 1}～${offset + groups.length} 个。${next === null ? '已到末页。' : `还有未列出的群；继续查询时 offset 填 ${next}。`}`
          : '机器人当前没有加入任何群。'
        const lines = groups.map(
          (g) =>
            `${g.name}（${g.group_id}）：白名单${g.chat_whitelisted ? '在' : '不在'}；被叫到${g.can_reply_by_settings ? '按规则回' : '暂不发'}；主动${g.proactive ? '开' : '关'}（基础 ${Math.round(g.interject_chance * 100)}%）；窗口${g.engaged ? '开' : '关'}；记忆开关${g.memory_enabled ? '开' : '关'}${g.reply_paused ? '；已暂停聊天' : ''}${g.in_quiet_hours ? '；当前静默时段' : ''}${g.proactive && g.proactive_max_per_hour === 0 ? '；主动次数上限为零' : ''}${g.engaged && g.engaged_max === 0 ? '；窗口次数上限为零' : ''}`,
        )
        const notes = [
          '接话设置仅对已通过会话限制的群生效。',
        ]
        if (!current.enabled) notes.push('总开关已关闭，不发消息。')
        else if (current.debug) notes.push('调试模式：不发消息。')
        return {
          ok: true,
          changed: false,
          total: joined.length,
          offset,
          next_offset: next,
          complete: next === null,
          groups,
          message: [heading, ...lines, ...(joined.length ? notes : [])].join('\n'),
        }
      }
      let plan = planGroupSettings(cfg, args, scope.platform)
      if (!plan.ok) return plan
      if (args.action === 'get') return { ok: true, changed: false, ...report(cfg, plan.id) }
      if (cfg.debug)
        return {
          ok: true,
          changed: false,
          preview: true,
          state: report(cfg, plan.id).state,
          message: '调试模式：未保存。预计结果：' + report(plan.next, plan.id).message,
        }
      if (!plan.changed) {
        const result = report(cfg, plan.id)
        return { ok: true, changed: false, ...result, message: '设置没变。\n' + result.message }
      }
      try {
        env.root.update((cur) => {
          if (!permitted(cur) || cur.debug) throw new Error('群设置权限或运行模式已变化')
          plan = planGroupSettings(cur, args, scope.platform)
          if (!plan.ok) throw new Error('群设置参数无效')
          return plan.next
        })
      } catch (error) {
        env.logger.warn('群设置保存未确认：', error.message)
        return { ok: false, message: '群设置保存未确认，请先查看当前设置后再决定是否重试。' }
      }
      const result = report(env.root.config, plan.id)
      return {
        ok: true,
        changed: plan.changed,
        ...result,
        message:
          (args.action === 'reset' ? '已恢复跟随全局。' : '已保存。') +
          '\n' +
          result.message,
      }
    },
  })
}
