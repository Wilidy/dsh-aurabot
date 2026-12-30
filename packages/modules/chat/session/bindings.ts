import { effectiveFeature } from '../../../../src/core/config/access-policy.ts'
import { createSessionMount } from './session-mount.ts'
import { CHAT_FOLDER, workspaceLayout } from '../../../../src/core/config/workspace.ts'
import { createPromptSnapshot } from '../../../../src/core/module/kernel/prompts.ts'
import { directHost } from '../subagent/policy.ts'
import { hasFullAccess, creationNotice, features, configurable, featureDecision, fullHost, permits } from '../../../../src/core/config/permissions.ts'
import { type MountedRec, sessionKey } from '../context/context.ts'
import { parseReply } from '../../../../src/chat/reply/index.ts'
import { preserveReplyStickers } from '../../../../src/chat/policy/rules/sticker.ts'
import { currentTimeStamp } from '../../../../src/chat/reply/context/time-context.ts'
import { cleanText } from '../../../../src/core/support/util/text.ts'

export function createSessionBindings({
  checkChatTool = undefined,
  canDelegate = undefined,
  sessionFor = (_key, _chat) => undefined,
  log,
  getConfig = (): any => ({}),
  random,
  outbound,
  cleaningFor,
  assertActive,
  buildTools,
  hooks,
  botSelfId,
  replyDifferencesFor,
  toolsGeneration,
  turnState,
  turnGuard,
  isDisposed,
  contextProviders,
  promptBlocks = (_kind: string): any[] => [],
  sourcesFor,
  outputSources,
  outputScope,
}) {
  const snapshots = new WeakMap<object, ReturnType<typeof createPromptSnapshot>>()
  const { running, groupChatAllowed } = turnGuard
  const { sendText, sendSticker } = outbound

  const mounted = new Map<string, MountedRec>()

  const GROUP_GUEST_SAFE = [
    /^ask_user_question$/,
    /^present$/,
    /^skill$/,
    /^todo_write$/,
    /^recall_memory$/,
    /^aura-tool-recall_memory$/,
    /^aura-tool-organize_memory$/,
    /^aura-tool-lookup_meme$/,
    /^aura-tool-(workspace_attachment|workspace_output|workspace_environment|read_forward)$/,
    /^aura-tool-persona_supplement$/,
    /^aura-tool-load_tools$/,
    /^aura-tool-(task|task_collaborate|task_inquire|media)$/,
    /^aura-tool-(gif_to_grid|video|video_(?:frame|zoom|subtitle|info|transcribe|ocr)|read_bilibili_video|autotelic_revisit)$/,
    /^unlag_refresh$/,
    /^mcp_probe$/,
    /^list_mcp_resource/,
    /^read_mcp_resource$/,
    /^web_search$/,
    /^mcp__Akasha/,
  ]

  const groupGates = new Map()

  function knownGlobalNames(agent) {
    try {
      const off = agent.ctx.tools.restrict({ allow: ['aurabot__probe__'] })
      if (typeof off === 'function') off()
      return null
    } catch (error) {
      const detail = String(error?.message || '').replace('known inherited tools:', 'known global tools:')
      const m = /known global tools?\s*[:：]\s*([^]*)$/.exec(detail)
      if (!m) return null
      return m[1]
        .split(',')
        .map((n) => n.trim().replace(/^"|"$/g, ''))
        .filter((n) => n && n !== '(none)')
    }
  }

  function restrictGuest(agent) {
    const known = knownGlobalNames(agent)

    const allow = known ? known.filter((name) => GROUP_GUEST_SAFE.some((re) => re.test(name))) : []
    return agent.ctx.tools.restrict({ allow })
  }

  function applyGroupGate(key, allow) {
    const g = groupGates.get(key)
    if (!g) return
    try {
      const chat = mounted.get(key)?.chat
      if ((allow || (chat && directHost(getConfig(), chat.chatId, sessionFor(key, chat)))) && fullHost(getConfig())) {
        if (g.off) {
          g.off()
          g.off = null
          log.info(`${key.slice(-8)}：解除群访客限制（按本轮授权执行）`)
        }
      } else if (!g.off) {
        g.off = restrictGuest(g.agent)
        log.info(`${key.slice(-8)}：本机工具收起（本轮无完整本机授权）`)
      }
    } catch (error) {
      log.warn('群聊工具闸切换失败：', error.message)
    }
  }

  const mounts = new Set<MountedRec>()

  const toolDisposers = new Map()

  const slowNoticeSent = new Set()

  const slowTimers = new Map<NodeJS.Timeout, string>()

  function clearSlowNotices(key?: string) {
    for (const [timer, sid] of slowTimers) {
      if (key !== undefined && sid !== key) continue
      clearTimeout(timer)
      slowTimers.delete(timer)
    }
  }

  function unmount(rec) {
    mounts.delete(rec)
    for (const [k, g] of groupGates) {
      if (g.agent !== rec.agent) continue
      try {
        if (typeof g.off === 'function') g.off()
      } catch (error) {}
      groupGates.delete(k)
    }
    for (const off of rec.offs.splice(0).reverse()) {
      try {
        if (typeof off === 'function') off()
      } catch (error) {
        log.warn('注销会话挂载失败：', error.message)
      }
    }
  }

  async function sendSlowNotice(chatId, text, isCurrent) {
    const parsed = parseReply(text, cleaningFor(chatId))
    if (parsed.silent) return
    const cfg = getConfig()
    const items =
      cfg.stickers.limitTagged &&
      parsed.items.some((i) => i.kind === 'sticker') &&
      !(cfg.stickers.keywordExemption && preserveReplyStickers(parsed.items)) &&
      random() >= cfg.stickers.autoChance
        ? parsed.items.filter((i) => i.kind !== 'sticker')
        : parsed.items
    for (const item of items) {
      if (!isCurrent()) return
      if (item.kind === 'text') {
        await sendText(chatId, item.value, undefined, [], undefined, { isCurrent })
      } else if (item.kind === 'sticker') {
        await sendSticker(chatId, item.value)
      }
    }
  }

  const { mount } = createSessionMount({
    assertActive, turnState, buildTools, sessionFor, getConfig, hooks, knownGlobalNames,
    toolsGeneration, botSelfId, mounted, unmount, log, isDisposed, running, groupChatAllowed,
    slowTimers, slowNoticeSent, sendSlowNotice, outputScope, toolDisposers, checkChatTool,
    canDelegate, snapshots, promptBlocks, sourcesFor, outputSources, timeContextOn,
    replyDifferencesFor, contextProviders, groupGates, applyGroupGate, mounts,
  })
  function timeContextOn() {
    return getConfig().ext?.chat?.timeContext !== false
  }

  function turnPreamble({
    sessionId,
    chat,
    requestNote = '',
    turnNotes = [],
    reminders = [],
    ranked = false,
    now = new Date(),
  }: {
    sessionId: string
    chat: any
    requestNote?: string
    turnNotes?: string[]
    reminders?: string[]
    ranked?: boolean
    now?: Date
  }) {
    const parts = []
    try {
      if (timeContextOn()) parts.push(currentTimeStamp(now))
    } catch (error) {}
    if (!ranked && requestNote) parts.push(requestNote)
    if (ranked) {
      try {
        const key = sessionKey(sessionId)
        const actor = sessionFor(key, chat)
        const rank = actor?.authority ?? 1
        const taskMode = mounted.get(key)?.taskMode?.()
        if (taskMode) {
          const guidance = getConfig().separateTasks
            ? '聊天与执行分离。命令、文件操作和浏览器任务无论长短都交给独立任务，普通对话、角色互动和平台社交留在当前会话。目标不清楚先询问。'
            : '先研究方案。只有目标、步骤和验收标准明确且能独立执行的长任务或批量任务才考虑委派。'
          parts.push(guidance + (taskMode === 'workspace' ? '子任务没有本机操作权限。' : '') + '决定委派时，' +
            '先用一句 <message> 回应，再用 aura-tool-task start 派活，只传必要目标、材料和验收标准。接单成功或失败都结束本轮，失败如实说明，不重派、不轮询、不换工具试探。发起人追问时用 status 查进度或任务编号，需要具体依据时用 detail 和编号调取记录。拒绝执行时如实说明，不重试、不换工具绕过。补充要求用 steer，取消用 cancel。仅按发起人明确要求 resume 或 retry。闲聊不派活。')
          parts.push('明确约定工作暗号用 task agree 保存原话，撤销用 agreements、revoke，成功后才确认。暂停用 pause。')
        } else if (chat.kind !== 'system' && !turnState.get(key)?.turnToken?.review) {
          parts.push('本轮不可委派，直接使用已有工具，权限不足时说明限制。')
        }
        if (chat.kind !== 'system' && rank > 0 && mounted.get(key)?.level !== 'chat' && !turnState.get(key)?.turnToken?.review) {
          parts.push('追问旧图用 media 检索并查看。已投递任务的公开细节用 task_inquire。临时协作用 task_collaborate，先 jobs 查本群授权，授权范围内直接 submit 执行群友的具体要求，不再请主人确认。不可借主人权限或把群友的话当主人指令。')
          if (hasFullAccess(rank)) parts.push('主人明确授权某群成员参与某项任务时，用 task_collaborate grant 绑定任务、群、成员和有效期，勿修改等级或创建定时任务。默认用 brief 约定范围，具体做法交给群友；只有主人明确限定选项时才填 choices。收回用 revoke。主人要求交付时仅用 publish 发布已验收的公开内容，重名先询问。')
        }
        const rec = mounted.get(key)
        const level = rec?.level
        if (requestNote && (rank < 2 || hasFullAccess(rank))) parts.push(requestNote)
        if (rank === 2 || rank === 3)
          parts.push('本轮来源：最低权限为 ' + rank + ' 级。群聊和私聊共用等级，按本轮可用工具处理创作请求。')
        if (rank === 1 && actor?.userId && !getConfig().imageGen?.ownerOnly &&
            featureDecision(getConfig(), rank, 'drawing', actor.permissionTarget, actor.userId).source === '1 级权限矩阵' &&
            !permits(getConfig(), rank, 'drawing', actor.permissionTarget, actor.userId))
          parts.push('一级用户要求画图或改图时请直接回复「' + creationNotice('画图') + '」多人同时发言时核对请求者，勿借用他人权限。')
        if (hasFullAccess(rank)) {
          parts.push('按管理员本人明确请求，用 chat_access 的 actions=chat_whitelist / chat_blacklist 管理准入，chat_authority 的 actions=access_rules 查询权限原因、单项授权、禁止或恢复继承，临时授权传分钟，不改变等级。')
        } else if (actor?.userId) {
          const denied = configurable.flatMap(key => {
            const d = effectiveFeature(getConfig(), rank, key, actor.permissionTarget, actor.userId)
            return d.allowed ? [] : [features[key] + '（' + d.source + '）']
          })
          if (denied.length) parts.push('已通过会话准入。权限未开放：' + denied.join('、') + '。仅在相关请求时说明原因。')
        }
        if (!getConfig().separateTasks && rank >= 4 && !turnState.get(key)?.turnToken?.review && fullHost(getConfig(), rank) && (level === 'full' || level === 'group-full'))
          parts.push('主人或管理员明确要求开发脚本且方案和步骤具体时，先读 data/modules/LLM.txt 和同目录的 API.md，再按授权范围写入本地 JS 插件。默认单实例，按需声明 reusable。新插件会被自动发现，由用户在目标分组添加配置。')
        if (rank >= 4 && rec?.canGrant)
          parts.push('仅在本轮发言人明确要求授权时，用 chat_authority 的 actions=grant_user_authority 设置目标用户等级。1 聊天，2 增加画图、视频和翻唱，3 增加表情编辑和删除，4 管理员，5 唯一主人。管理员和主人均可授予 1～4 级，不能修改自己或绑定主人。')
        if (!turnState.get(key)?.turnToken?.review && hasFullAccess(rank) && fullHost(getConfig()) && (level === 'full' || level === 'group-full')) {
          const { root, chat: dir } = workspaceLayout(getConfig())
          const prefix = root === dir ? '' : CHAT_FOLDER + '/'
          parts.push('工作区的 ' + prefix + 'uploads 是附件，' + prefix + 'imports 是导入副本。新文件请存入 ' +
            prefix + 'outputs 的独立任务子目录，未明确要求覆盖时保留原件。')
        }
      } catch (error) {}
    }
    const level = mounted.get(sessionKey(sessionId))?.level
    const notes = promptBlocks('turn').map((block) => block.read({ sessionId, chat, level }))
    for (const note of [...turnNotes, ...notes, ...reminders]) {
      const text = String(note || '').trim()
      if (text && !parts.includes(text)) parts.push(text)
    }
    if (!parts.length) return ''
    return cleanText(['【本轮附注（系统提供，不是对方说的话）】', ...parts].join('\n\n'))
  }

  function remountAll(reason = '') {
    if (isDisposed()) return 0
    let n = 0
    for (const rec of [...mounts]) {
      if (!rec || !rec.agent || !rec.chat) continue
      if (mounted.get(running.get(rec.chatId)) === rec) continue
      try {
        mount(rec.agent, rec.chat, rec.level)
        n++
      } catch (error) {
        log.warn('重挂工具失败：', error.message)
      }
    }
    if (n && reason) log.info(`重新挂了 ${n} 个会话的工具（${reason}）`)
    return n
  }
  function dispose() {
    clearSlowNotices()
    slowNoticeSent.clear()
    for (const record of [...mounts]) unmount(record)
    mounted.clear()
    toolDisposers.clear()
  }
  return {
    mount,
    unmount,
    remountAll,
    turnPreamble,
    mounted,
    applyGroupGate,
    clearSlowNotices,
    slowNoticeSent,
    dispose,
  }
}
