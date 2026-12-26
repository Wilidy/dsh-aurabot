import { fileLimitBytes } from '../../../src/core/message/media/limits.ts'
import { importWorkspaceFile } from './import-file.ts'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { createFileReview, editText } from './local-review.ts'
import { outputTool } from './workspace.ts'
import { permits } from '../../../src/core/config/permissions.ts'
import { groupOwnerTools } from '../../../src/chat/policy/rules/access.ts'
import { canReadGroup, receivesGroupMemory, sharingPolicy } from '../../../src/chat/memory-sharing.ts'
import { acceptsInbound } from '../../../src/chat/inbound/filter/global-access.ts'
import { roomKey, roomOf as parseRoom, targetForAccount } from '../../../src/core/bot/room.ts'
import { defineTool, str, int, bool, stripAuraToolPrefix } from '../../../src/tools/index.ts'
import { attachmentTools } from './attachments.ts'
import { createEnvironmentReview } from './environment-review.ts'
import { readChatFile } from './file.ts'
import { groupSettingsTool } from './group-settings.ts'
import { chatListTools } from './whitelist.ts'
import { readHistory } from './history.ts'
import { hasInvalidVoiceMarkup } from '../../../src/chat/reply/index.ts'

async function resolveGroup(bot, allow, wanted, showNames) {
  const allowed = allow.map(String)
  const text = String(wanted).trim()
  if (allowed.includes(text)) return { id: text }
  let list = []
  try {
    list = await bot.getGuildList()
  } catch (error) {}
  const groups = (Array.isArray(list) ? list : []).filter((g) => allowed.includes(String(g.id)))
  const hits = groups.filter((g) => String(g.name || '').includes(text))
  if (hits.length === 1) return { id: String(hits[0].id) }
  if (!showNames) return { error: '这个群看不了' }
  const names = groups.map((g) => `${g.name}（${g.id}）`).join('、') || '白名单里没有群'
  return {
    error: `${hits.length ? '对上了好几个群，说具体点' : `白名单里没有「${text}」`}。能看的群：${names}`,
  }
}

export const name = '聊天工具'
export const usage =
  '四级管理员可以说「把 @某人 设为二级，允许画图」，五级主人还可以说「把 @某人 设为四级管理员」。授权默认作用于当前机器人，群聊和私聊共用等级，会话白名单另行管理。普通用户可处理本人的附件、生成文本并发回原聊天。4 级管理员可在受托目录内导入副本，超出授权范围时由主人私聊审批。发送本机文件只发给申请人本人。主人跨会话发送时，请先配置白名单。'

export const version = '1.0.0'

export const description =
  '翻聊天记录、跨天搜流水、读收到的文件；主人开口时给白名单里的人和群发消息或文件，由 5 级主人管理白名单和黑名单，调整群接话设置'

const chatSummaries: Record<string, string> = {
  group_settings: '查看或修改群白名单、触发方式和暂停状态',
  chat_whitelist: '管理聊天白名单',
  chat_blacklist: '管理聊天黑名单',
  read_forward: '读取合并转发的消息内容',
  search_chatlog: '按关键词搜索聊天记录',
  read_file: '读取授权文件',
  import_workspace_file: '将文件导入工作区',
  edit_local_text: '修改授权文本文件',
  workspace_attachment: '查看收到的附件',
  workspace_output: '查看工作区生成的文件',
  workspace_environment: '检查工作区环境',
  send_file: '发送文件',
  send_message: '向指定会话发送消息',
}

export function apply(ctx, config) {
  const environmentReview = createEnvironmentReview(ctx)
  const review = createFileReview(ctx)
  ctx.tool(
    ({ chat, level, sessionId, target, actors, session }) => {
      if (!target) return []
      const bot = ctx.bots.get(target.botId, target.platform)
      if (!bot || bot.status !== 'online') return []
      const hub = ctx.chat.available ? ctx.chat : undefined
      const maySend = () =>
        (session?.authority == null || session.authority === 5) &&
        (chat.kind === 'group'
          ? (!ctx.root.config.group || groupOwnerTools(ctx.root.config, chat) !== 'off') &&
            ctx.turnFromOwner?.(sessionId)
          : (level === 'full' || (session?.authority === 5 && ctx.turnFromOwner?.(sessionId))) &&
            (ctx.root.config.ownerLevel ?? 'full') === 'full')
      const delegated = () =>
        session?.platformTurn &&
        session.authority === 4 &&
        !!session.userId &&
        (chat.kind !== 'group' || groupOwnerTools(ctx.root.config, chat) !== 'off')
      const mayUseLocal = () =>
        session?.platformTurn && (delegated() || maySend()) && ctx.root.config.files?.enabled
      const reviewInput = { bot, target, session }
      const denied = { ok: false, message: '文件操作未获批准或权限已变更，不要重试或绕过审批。' }
      const mayReadFile = () =>
        level === 'full' ||
        ctx.turnFromOwner?.(sessionId) ||
        groupOwnerTools(ctx.root.config, chat) === 'members'
      const canRecall = () => Boolean(hub && receivesGroupMemory(ctx.root.config, chat.chatId))
      const self = bot.selfId
      const sharedRow = (row) => {
        const persona = hub?.personaOf?.(sessionId || '') || ctx.root.config.persona?.current
        if (
          !canRecall() ||
          !self ||
          row.selfId !== self ||
          row.personaId !== persona ||
          bot.selfId !== self ||
          row.forgottenAt ||
          row.kind === 'seen'
        )
          return false
        const source = parseRoom(row.chatId)
        return (
          source &&
          source.kind !== 'private' &&
          source.platform === target.platform &&
          source.botId === target.botId &&
          canReadGroup(sharingPolicy(ctx.root.config, ctx.chat), chat.chatId, row.chatId, self, persona)
        )
      }
      const roomOf = (kind, id) =>
        roomKey({ platform: target.platform, botId: target.botId, type: kind, id })
      const allowedRoom = (cfg, address: string) => {
        const parts = /^(private|group):(.+)$/u.exec(address)
        if (!parts) return ''
        const [, kind, raw] = parts
        const scoped = targetForAccount(address, bot)
        const id = scoped?.id ?? raw
        if (!scoped && /#([^/]+)\//.test(raw)) return ''
        return acceptsInbound(cfg.inboundAccess, bot, {
          type: kind,
          channelId: id,
          userId: kind === 'private' ? id : '',
        })
          ? roomOf(kind, id)
          : ''
      }
      const tools = [
        defineTool({
          name: 'chat_history',
          description: '读取当前聊天的历史消息（只读，最多 50 条），可用 before 向前翻页。',
          properties: {
            count: int('条数，默认 20，最多 50'),
            before: str('从此消息 ID 往前翻（不含本条）'),
            ...(!canRecall() ? {} : { group: str('可选：白名单内其他群的群名或群号') }),
          },
          execute: async ({ count, group, before }) => {
            const n = Math.max(1, Math.min(50, Number(count) || 20))
            const anchor = String(before ?? '').trim()
            if (
              anchor &&
              (!/^-?\d+$/.test(anchor) ||
                !Number.isSafeInteger(Number(anchor)) ||
                Number(anchor) === 0)
            )
              return { ok: false, message: 'before 要填有效的消息 ID' }
            const groupId = target.type === 'group' ? target.id : ''
            if (group && group !== groupId) {
              if (!canRecall()) return { ok: false, message: '当前会话没有跨群读取权限' }
              const cutoff = Date.now() - 86400000
              const rows = hub
                .chatLogDays()
                .slice(-2)
                .flatMap((day) => hub.chatLogOf(day))
                .filter((row) => row.t >= cutoff && sharedRow(row))
              const ids = [...new Set(rows.map((row) => parseRoom(row.chatId).id))]
              const hit = await resolveGroup(bot, ids, group, target.type === 'private')
              if (rows.some(row => !sharedRow(row))) return { ok: false, message: '群共享权限已变化' }
              if (hit.error) return { ok: false, message: hit.error }
              const records = rows.filter(
                (row) => parseRoom(row.chatId).id === hit.id && sharedRow(row),
              )
              const end = anchor ? records.findIndex((row) => row.mid === anchor) : records.length
              if (end < 0) return { ok: false, message: '未找到这条群消息' }
              return {
                ok: true,
                message:
                  records
                    .slice(Math.max(0, end - n), end)
                    .map((row) => (row.mid ? '[' + row.mid + '] ' : '') + row.who + '：' + row.text)
                    .join('\n') || '没有更早的记录',
              }
            }
            const destination = {
              ...target,
              type: groupId ? 'group' : target.type,
              id: groupId || chat.channelId || target.id,
            }
            const filter =
              hub && ((rows) => hub.filterHistory(roomOf(destination.type, destination.id), rows))
            const result = await readHistory(bot, destination, n, anchor, filter)
            return result
          },
        }),
      ]
      tools.push(...chatListTools(ctx, { chat, target, bot, actors, session }))
      const grantActor = () => {
        const ids = actors?.() || []
        if (
          session?.platformTurn === false ||
          !permits(ctx.root.config, session?.authority, 'grants') ||
          ids.length !== 1 ||
          !ids[0] ||
          session.participantRanks?.length > 1 ||
          (session.userId && ids[0] !== session.userId) ||
          (target.type === 'private' && target.id !== ids[0])
        ) return
        if (session.sourceMessage) {
          const source = session.sourceMessage(session.messageId)
          if (source?.userId !== ids[0] || source.authority !== session.authority) return
        }
        return { id: ids[0], rank: session.authority }
      }
      const grantor = grantActor()
      if (grantor)
        tools.push(
          defineTool({
            name: 'grant_user_authority',
            description:
              '仅按本轮管理员本人明确要求修改他人等级。1 普通聊天，2 绘图、视频、翻唱，3 编辑和删除表情，4 管理员。四级只能管理本机器人 1～3 级，五级主人可授予 1～4 级。按 @ 或明确账号确定目标，不明先问。默认当前机器人，群聊私聊共用，不改白名单。',
            properties: {
              platform: str('目标平台'),
              user_id: str('目标用户 ID'),
              bot_id: str('目标机器人实例 ID'),
              authority: { type: 'integer', minimum: 1, maximum: grantor.rank - 1, description: '新权限等级' },
            },
            required: ['user_id', 'authority'],
            execute: async ({ platform = target.platform, user_id, bot_id, authority }) => {
              if (!bot_id && platform === target.platform) bot_id = target.botId
              const current = grantActor()
              if (
                !current || current.id !== grantor.id || current.rank !== grantor.rank ||
                bot.status !== 'online' || bot.selfId !== self ||
                ctx.bots.get(target.botId, target.platform) !== bot
              ) return { ok: false, message: '需要一名明确的管理员本人发起授权' }
              if (typeof authority !== 'number' || !Number.isInteger(authority) || authority < 1 || authority >= current.rank)
                return { ok: false, message: '只能授予 1～' + (current.rank - 1) + ' 级，五级主人须单独绑定。' }
              if (typeof user_id !== 'string' || !user_id.trim())
                return { ok: false, message: '请指定目标用户 ID。' }
              user_id = user_id.trim()
              const source = { type: target.type, channelId: target.id, userId: current.id }
              if (!acceptsInbound(ctx.root.config.inboundAccess, bot, source))
                return { ok: false, message: '当前会话未放行' }
              const bots = ctx.bots
                .list()
                .filter((b) => b.platform === platform && (!bot_id || b.id === bot_id))
              if (bots.length !== 1)
                return { ok: false, message: '请指定目标机器人', bots: bots.map((b) => b.id) }
              if (user_id === bots[0].selfId) return { ok: false, message: '无法给机器人自己授权。' }
              const directory = ctx.require('identity-directory')
              const destination = { platform, botId: bots[0].id }
              try {
                await directory.authorize(
                  { platform: target.platform, botId: target.botId },
                  source,
                  user_id,
                  authority,
                  destination,
                )
              } catch (error) {
                ctx.logger?.warn('用户授权失败', error)
                return { ok: false, message: '授权未生效，请检查目标账号是否属于可管理的下级，以及当前机器人和权限设置。' }
              }
              const effective = directory.level({ ...destination, kind: 'user', id: user_id })
              return { ok: true, platform, bot_id: bots[0].id, user_id, authority, effective }
            },
          }),
        )
      if (!hub) return tools
      tools.push(...attachmentTools(ctx, { bot, hub, chat, target, session, environmentReview }))
      if (session?.platformTurn && session.userId && ctx.root.config.files?.enabled && bot.supports?.('file', target.type))
        tools.push(outputTool(ctx, { bot, hub, chat, target, session }))
      tools.push(
        defineTool({
          name: 'search_chatlog',
          description: '按关键词跨天搜索本地聊天流水（只读），查旧对话、约定与人名。',
          properties: {
            query: str('关键词，空格分隔需同时命中'),
            days: int('回溯天数，默认 30；0 为全部'),
            date: str('可选：指定日期 YYYY-MM-DD（优先于 days）'),
            chat: str('可选：group:群ID 或 private:用户ID'),
          },
          required: ['query'],
          execute: async ({ query, days, date, chat: wanted }) => {
            const only = wanted && /^(private|group|channel):([^#]+)$/.exec(String(wanted))
            const selectedRoom = only ? roomOf(only[1], only[2]) : wanted
            const words = String(query || '')
              .trim()
              .split(/\s+/)
              .filter(Boolean)
            if (!words.length) return { ok: false, message: '关键词是空的' }
            const wantedDay = String(date || '').trim()
            if (wantedDay && !/^\d{4}-\d{2}-\d{2}$/.test(wantedDay))
              return { ok: false, message: 'date 要填 YYYY-MM-DD 格式的日期' }
            const all = hub.chatLogDays() || []
            const n = Number(days)
            const from = wantedDay
              ? all.filter((d) => d === wantedDay)
              : Number.isFinite(n) && n > 0
                ? all.slice(-n)
                : all
            const hits = []
            for (const day of from) {
              for (const l of hub.chatLogOf(day) || []) {
                if (
                  l.forgottenAt || l.selfId !== self || !self || bot.selfId !== self ||
                  l.personaId !== (hub.personaOf?.(sessionId || '') || ctx.root.config.persona?.current) ||
                  (selectedRoom && l.chatId !== selectedRoom) ||
                  (l.chatId !== chat.chatId && !sharedRow(l))
                )
                  continue
                const t = String(l.text || '')
                if (!words.every((w) => t.includes(w))) continue
                const hhmm = new Date(l.t).toTimeString().slice(0, 5)
                hits.push(
                  `${day.slice(5)} ${hhmm} [${target.type !== 'private' && l.chatId !== chat.chatId ? '其他群' : l.chatId}] ${l.who}：${t.slice(0, 120)}`,
                )
              }
            }
            if (!hits.length)
              return {
                ok: true,
                message:
                  wantedDay && !from.length
                    ? `流水里没有 ${wantedDay} 这天。`
                    : `搜了 ${from.length} 天的流水，没找到「${words.join(' ')}」。`,
              }
            const tail = hits.slice(-40)
            return {
              ok: true,
              message: `找到 ${hits.length} 条，最近 ${tail.length} 条：\n${tail.join('\n')}`,
            }
          },
        }),
      )
      if (mayReadFile()) tools.push(
        defineTool({
          name: 'read_file',
          description: '读取当前聊天收到的文本文件或 JPG/PNG 图片文件；不填 name 读最新文件。',
          properties: { name: str('可选：文件名，不填就读最新的') },
          required: [],
          render: (_args, value) => {
            const v: any = value
            const text = { type: 'text', text: (v.ok ? '' : '✗ ') + v.message }
            return v.ok && v.image?.attachment ? [text, v.image] : [text]
          },
          execute: async ({ name }) => {
            if (!mayReadFile())
              return { ok: false, message: '当前会话没有读取附件的权限' }
            const list = hub.recentFiles(chat.chatId).filter((f) => !f.kind &&
              (maySend() || (session?.userId && f.userId === session.userId)))
            if (!list.length)
              return { ok: false, message: '这个聊天最近没收到文件（重启后记录会清空）' }
            const want = String(name || '').trim()
            const file = want
              ? list.findLast((f) => f.name === want) || list.findLast((f) => f.name.includes(want))
              : list.at(-1)
            if (!file)
              return {
                ok: false,
                message: `没找到「${want}」，最近的文件有：${list.map((f) => f.name).join('、')}`,
              }
            return readChatFile({
              bot,
              chat,
              file,
              dsh: ctx.harness,
              maxBytes: fileLimitBytes(ctx.root.config),
              canPreview: () => true,
            })
          },
        }),
      )
      if (mayUseLocal() && (!delegated() || target.type === 'private'))
        tools.push(
          defineTool({
            name: 'import_workspace_file',
            description:
              '把本机文件复制到工作区。管理员仅在私聊中可申请导入并查看小型文本，受托目录外须主人审批。仅需发送时直接用 send_file。',
            properties: { file: str('要导入的源文件绝对路径') },
            required: ['file'],
            execute: async ({ file }) => {
              if (!mayUseLocal()) return denied
              const valid = await review(reviewInput, 'localRead', file)
              if (!valid?.() || !mayUseLocal()) return denied
              const path = await importWorkspaceFile(
                ctx.root.config,
                file,
                { target, user: session.userId },
                delegated() ? valid : undefined,
              )
              if (!valid()) return denied
              if (delegated()) {
                const preview =
                  /\.(txt|md|csv)$/i.test(path) && (await stat(path)).size <= 32768
                    ? await readFile(path, 'utf8')
                    : undefined
                return valid() ? { ok: true, message: '已导入副本。', preview } : denied
              }
              return { ok: true, path, message: '工作区副本：' + path }
            },
          }),
        )

      if (mayUseLocal())
        tools.push(
          defineTool({
            name: 'edit_local_text',
            description:
              '仅在明确要求覆盖已有 txt 或 md 文本原件时使用。管理员须主人逐次核对完整内容。生成新文件用 workspace_output。',
            properties: {
              file: str('现有文本的绝对路径'),
              content: str('替换后的完整文本，最多 1500 字'),
            },
            required: ['file', 'content'],
            execute: async ({ file, content }) => {
              if (
                !mayUseLocal() ||
                typeof file !== 'string' ||
                !/\.(txt|md)$/i.test(file) ||
                typeof content !== 'string' ||
                !content.trim() ||
                content.length > 1500 ||
                /[\u202a-\u202e\u2066-\u2069]/.test(content)
              )
                return { ok: false, message: '仅支持已有 txt、md 文件和 1～1500 字文本' }
              const valid = await review(reviewInput, 'localWrite', file, content)
              if (!valid?.() || !mayUseLocal()) return denied
              await editText(file, content, valid)
              return { ok: true, message: '文本原件已更新。' }
            },
          }),
        )
      if (
        (maySend() || delegated()) &&
        ctx.root.config.files?.enabled &&
        [target.type, 'private', 'group'].some(
          (type) => bot.supports?.('file', type) || bot.supports?.('image', type),
        )
      )
        tools.push(
          defineTool({
            name: 'send_file',
            description:
              '主人可发送允许目录中的文件到当前聊天或白名单目标。管理员只能私发给本人，不能指定目标，未预授权时须主人审批。',
            properties: {
              file: str('允许目录内的文件绝对路径'),
              name: str('可选：展示文件名'),
              target: str('可选：private:用户ID 或 group:群ID，默认当前聊天'),
            },
            required: ['file'],
            execute: async ({ file, name, target: to }) => {
              const cfg = ctx.root.config
              if (!cfg.files?.enabled || (!maySend() && (to || !delegated())))
                return { ok: false, message: '当前请求无权发送该文件。' }
              if (delegated()) {
                if (!bot.supports?.('file', 'private'))
                  return { ok: false, message: '当前平台不支持私聊发文件' }
                const user = session.userId
                const valid = await review(reviewInput, 'localSend', file)
                if (!valid?.() || !delegated()) return denied
                const path = await importWorkspaceFile(
                  ctx.root.config,
                  file,
                  { target, user },
                  valid,
                )
                if (!valid() || !delegated()) return denied
                return (await hub.sendFile(roomOf('private', user), path, basename(String(file))))
                  ? { ok: true, message: '已私发给申请人。' }
                  : { ok: false, message: '未能私发文件。' }
              }
              if (!permits(cfg, 5, 'localSend')) return denied
              let chatId = chat.chatId
              const t = String(to || '').trim()
              if (t) {
                chatId = allowedRoom(cfg, t)
                if (!chatId) return { ok: false, message: '不在白名单里，不能发' }
              }
              const abs = String(file || '')
              const label = String(name || '').trim() || abs.split(/[\\/]/).pop()
              const image = /\.(png|jpe?g|gif|webp|bmp)$/i.test(abs)
              const type = parseRoom(chatId)?.kind ?? target.type
              const account = ctx.bots.get(target.botId, target.platform)
              if (!account || account.status !== 'online')
                return { ok: false, message: '接收账号未连接。' }
              if (!account.supports(image ? 'image' : 'file', type))
                return {
                  ok: false,
                  message: image ? '目标会话不支持发送图片。' : '目标会话不支持发送文件。',
                }
              if (image) {
                try {
                  hub.checkSendableFile(cfg, abs)
                } catch (error) {
                  return { ok: false, message: error.message }
                }
                try {
                  const img = await hub.sendImage(chatId, abs, undefined, undefined, {
                    strict: true,
                  })
                  if (img) return { ok: true, message: `图片发出去了：${label}` }
                } catch (error) {
                  return { ok: false, message: error.message }
                }
              }
              const r = await hub.sendFile(chatId, abs, name ? String(name) : '')
              if (!r) return { ok: false, message: !cfg.enabled ? '总开关关着，没发' : '没发出去' }
              return { ok: true, message: `文件发出去了：${label}` }
            },
          }),
        )

      if (maySend()) {
        const canSpeak = ctx.renderer?.has('voice') &&
          ['private', 'group'].some((type) => bot.supports?.('voice', type))
        tools.push(
          defineTool({
            name: 'send_message',
            description: '向同账号下白名单内的其他私聊或群主动发消息（不用于回复当前聊天）。群内提醒某人必须在 <message> 内写 <at id="用户ID"/>，禁止用纯文本 @数字 或 @昵称 代替。',
            properties: {
              target: str('private:用户ID 或 group:群ID'),
              text: str(canSpeak ? '普通消息用 <message>…</message>；voice=true 时只填纯正文' : '消息内容用 <message>…</message>'),
              ...(canSpeak ? { voice: bool('true 时发语音（仅影响本次）；以回执为准') } : {}),
            },
            required: ['target', 'text'],
            execute: async ({ target: to, text, voice }) => {
              if (chat.kind === 'group' && !ctx.turnFromOwner(sessionId))
                return { ok: false, message: '只有主人开口时才能往别的聊天发，这一轮不是。' }
              const cfg = ctx.root.config
              const chatId = allowedRoom(cfg, String(to || '').trim())
              if (!chatId) return { ok: false, message: '不在白名单里，不能发' }
              if (chatId === chat.chatId)
                return { ok: false, message: '这就是当前聊天，直接回话就行，别用这个工具' }
              if (voice !== undefined && typeof voice !== 'boolean')
                return { ok: false, message: 'voice 要填 true 或 false；还没有发送。' }
              const body = String(text || '')
              if (
                voice === true &&
                (/<\/?(?:message|voice|sticker|reply|at|poke|face)\b/i.test(body) ||
                  body.includes('|||'))
              )
                return {
                  ok: false,
                  message:
                    'voice=true 时 text 只填要念的正文，不写标签或分隔符；请修改后再试，还没有发送。',
                }
              if (hasInvalidVoiceMarkup(body))
                return {
                  ok: false,
                  message:
                    '语音标签没有正确配对，还没有发送。请改用 voice=true 并在 text 中只填正文，或修正为 <voice>正文</voice> 后再试。',
                }
              let r
              try {
                r = await hub.deliver(chatId, body, voice === true ? { voice: true } : {})
              } catch (error) {
                ctx.logger?.warn?.('跨聊天发送未确认：', error?.message || error)
                return {
                  ok: false,
                  message:
                    '发送结果未确认，请先查看目标聊天；不要自动重发整条消息。详细原因请主人查看本机日志。',
                }
              }
              if (!r) return { ok: false, message: '没发出去：这条被拦下了，或者内容是空的' }
              const sentTypes = r.sentTypes || [],
                queuedTypes = r.queuedTypes || []
              const labels = {
                voice: '语音',
                text: '文字',
                image: '图片',
                face: '表情',
                poke: '戳一戳',
              }
              const sent = sentTypes.length
                ? '已发送：' +
                  [...new Set(sentTypes.map((t) => labels[t] || '其他消息'))].join('、') +
                  '。'
                : ''
              if (r.failed)
                return {
                  ok: false,
                  sentTypes,
                  queuedTypes,
                  message:
                    sent +
                    (queuedTypes.length ? '还有消息在等待补发。' : '') +
                    '部分发送失败或结果未确认；不要宣称全部成功，也不要自动重发整条消息，以免重复。',
                }
              if (queuedTypes.length)
                return {
                  ok: true,
                  sentTypes,
                  queuedTypes,
                  message: sent + '还有消息已排队等待补发，尚未确认送达，请勿重复发送。',
                }
              if (!sentTypes.length)
                return {
                  ok: false,
                  message:
                    '没有确认发出的消息；可能被拦下、处于调试模式或总开关关闭，不能说已发送。',
                }
              const expectedVoice = voice === true || /<voice>/.test(body)
              const fallback =
                expectedVoice && !sentTypes.includes('voice')
                  ? '本次没有发出语音；若已发文字，不要称为语音成功。'
                  : ''
              const mentions = r.missedAt?.length
                ? `但 ${r.missedAt.map((n) => '@' + n).join('、')} 没对上群里的人，只是文字、对方收不到提醒；真 @ 需要 <at id="用户ID"/>。`
                : ''
              return { ok: true, sentTypes, queuedTypes, message: sent + fallback + mentions }
            },
          }),
        )
      }
      const groupSettings = groupSettingsTool(ctx, { chat, sessionId, bot, target })
      if (groupSettings) tools.push(groupSettings)
      return tools.map(tool => {
        const summary = chatSummaries[stripAuraToolPrefix(tool.name)]
        return summary ? { ...tool, summary } : tool
      })
    },
    [
      'chat_history',
      'grant_user_authority',
      'search_chatlog',
      'read_file',
      'workspace_attachment',
      'workspace_output',
      'edit_local_text',
      'workspace_environment',
      'read_forward',
      'import_workspace_file',
      'send_file',
      'send_message',
      'group_settings',
      'chat_whitelist',
      'chat_blacklist',
    ],
  )
}
