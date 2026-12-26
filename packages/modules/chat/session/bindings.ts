import { captureTarget } from '../../../../src/core/bot/target-scope.ts'
import { createPromptSnapshot } from '../../../../src/core/module/kernel/prompts.ts'
import { readFileSync } from 'node:fs'
import { defineTool } from '../../../../src/tools/index.ts'
import { withToolRequest } from '../subagent/plugin-turn.ts'
import { runTaskBound } from '../subagent/round.ts'
import { directHost, mainTool } from '../subagent/policy.ts'
import { creationNotice, fullHost, permits } from '../../../../src/core/config/permissions.ts'
import { deferredChatTools } from '../../../../src/core/module/kernel/chat-tools.ts'
import { type MountedRec, sessionKey } from '../context/context.ts'
import { parseReply } from '../../../../src/chat/reply/index.ts'
import { preserveReplyStickers } from '../../../../src/chat/policy/rules/sticker.ts'
import {
  markerApplies,
  markerInstruction,
} from '../../../../src/chat/reply/context/reply-marker.ts'
import { codeFenceInstruction } from '../../../../src/chat/inbound/hooks/guard.ts'
import {
  currentTimeStamp,
  TIME_CONTEXT_GUIDE,
} from '../../../../src/chat/reply/context/time-context.ts'
import { cleanText } from '../../../../src/core/support/util/text.ts'
import { currentPromptSources } from '../../../../src/security/leak-guard.ts'

const groupReadingGuide = readFileSync(
  new URL('../context/group-reading.md', import.meta.url),
  'utf8',
).trim()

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
    /^aura-tool-(gif_to_grid|video_frame|read_bilibili_video|autotelic_revisit)$/,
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

  function mount(agent, chat, level) {
    assertActive()
    const sid = sessionKey(agent.session?.id ?? agent.id)
    const scope = <T>(run: () => T): T =>
      (turnState.get(sid)?.runTarget ?? captureTarget(chat.roomTarget ?? chat.chatId).run)(run)
    const tools =
      level !== 'chat' && typeof buildTools === 'function'
        ? buildTools({ chat, level, sessionId: sid })
        : []
    const names = new Set(tools.map((tool) => tool.name))

    const aliases = tools.flatMap((tool) => tool.legacyTools ?? [])
    const historicalNames =
      aliases.length && typeof agent.session?.requestHeader === 'function'
        ? new Set(agent.session.requestHeader()?.tools?.map((tool) => tool.name))
        : null
    const legacy = aliases.filter(
      (tool) => !names.has(tool.name) && (!historicalNames || historicalNames.has(tool.name)),
    )
    const mergedTools = []
    const seenToolNames = new Set<string>()
    const deferred = deferredChatTools(tools).map(tool => ({ ...tool, deferLoading: true }))
    const platformChat = chat.kind !== 'system'
    const session = sessionFor(sid, chat)
    const review = Boolean(turnState.get(sid)?.turnToken?.review)
    const direct = platformChat && level !== 'chat' && !chat.noTools && directHost(getConfig(), chat.chatId, session)
    for (const tool of [...tools, ...legacy, ...deferred]) {
      if (platformChat && !mainTool(tool.name || '', session, direct, review)) continue
      if (!tool?.name || seenToolNames.has(tool.name)) continue
      seenToolNames.add(tool.name)
      mergedTools.push(tool)
    }
    if (platformChat && !review && names.has('aura-tool-task') &&
        !seenToolNames.has('aura-tool-load_tools')) {
      mergedTools.push({ ...defineTool({
        name: 'load_tools', description: '当前没有待展开的工具。',
        properties: { tools: { type: 'array', items: { type: 'string' } }, plugins: { type: 'array', items: { type: 'string' } } },
        execute: () => ({ ok: true, message: '没有待展开的工具。只用本轮已提供的工具，缺少时说明限制，不要重复加载。' }),
      }), deferLoading: true })
    }
    const denied = (() => {
      try {
        const names = hooks?.deniedTools?.() || []
        if (chat.kind === 'system') return names
        const rank = session?.authority ?? 1
        if (level === 'chat' || !permits(getConfig(), rank, 'web')) {
          const known = knownGlobalNames(agent)
          if (!known || known.includes('web_search')) return [...names, 'web_search']
        }
        return names
      } catch (error) {
        return []
      }
    })()

    let gen = 0
    try {
      gen = typeof toolsGeneration === 'function' ? Number(toolsGeneration()) || 0 : 0
    } catch (error) {
      gen = 0
    }

    const toolsKey = JSON.stringify({
      tools: mergedTools.map(({ name, description, parameters, deferLoading }) => [name, description, parameters, deferLoading]),
      denied,
      platformChat, direct, review,
      gen,
      account: botSelfId(),
      senders: [...(turnState.get(sid)?.senders || [])],
    })
    const prev = mounted.get(sid)

    const toolRound = turnState.get(sid)?.toolRound
    if (prev && prev.agent === agent && prev.chatId === chat.chatId && prev.toolsKey === toolsKey &&
        prev.toolRound === toolRound)
      return
    if (prev) unmount(prev)
    const offs = []
    const available = new Set<string>()

    if (chat.noTools) {
      offs.push(agent.ctx.tools.restrict({ allow: [] }))
    }
    if (platformChat) {
      try {
        const allowed = (knownGlobalNames(agent) || []).filter(name => mainTool(name, session, direct, review))
        offs.push(agent.ctx.tools.restrict({ allow: allowed }))
      } catch (error) {
        log.warn('主会话工具列表收起失败，执行时仍会拦截：', error.message)
      }
    }
    if (denied.length) {
      try {
        offs.push(agent.ctx.tools.restrict({ deny: denied }))
      } catch (error) {
        log.debug('屏蔽联动工具：', error.message)
      }
    }
    {
      for (const tool of mergedTools) {
        try {
          let reg = tool
          if (tool.slow) {
            const { slow, ...base } = tool
            const fixedNotice = typeof slow === 'string' ? slow : ''
            reg = {
              ...base,
              async execute(args, exec) {
                let fired = false
                const replyToken = turnState.get(sid)?.turnToken
                const isCurrent = () =>
                  !isDisposed() &&
                  running.has(chat.chatId) &&
                  (!replyToken || (!replyToken.superseded && !replyToken.blocked && !replyToken.toolsBlocked && groupChatAllowed(chat.chatId)))
                const timer = setTimeout(() => {
                  slowTimers.delete(timer)
                  if (fired) return
                  fired = true
                  if (!isCurrent()) return
                  if (slowNoticeSent.has(sid)) return
                  const state = turnState.get(sid)
                  if (state?.system || state?.suppressDelivery) return
                  const said = fixedNotice || String(state?.toolText || state?.text || '').trim()
                  if (!said) return
                  slowNoticeSent.add(sid)
                  if (!fixedNotice && state) {
                    state.toolText = ''
                    state.text = ''
                  }
                  const notify = () => sendSlowNotice(chat.chatId, said, isCurrent)
                  const delivery = replyToken?.replyTo
                    ? outputScope.run(
                        { chatId: chat.chatId, incomingReply: true, replyToken, sent: 0 },
                        notify,
                      )
                    : notify()
                  delivery.catch((error) => log.debug('慢工具提示没发出去：', error.message))
                }, 1500)
                slowTimers.set(timer, sid)
                timer.unref?.()
                try {
                  return await tool.execute(args, exec)
                } finally {
                  clearTimeout(timer)
                  slowTimers.delete(timer)
                }
              },
            }
          }

          const dkey = sid + '|' + tool.name
          const stale = toolDisposers.get(dkey)
          if (stale) {
            try {
              stale()
            } catch (error) {}
            toolDisposers.delete(dkey)
          }
          const off = agent.ctx.tools.register({
            ...reg,
            async execute(args, exec) {
              const pending = turnState.get(sid)?.toolPreface?.delivery
              if (pending) {
                await pending
                assertActive()
              }
              if (!platformChat) return scope(() => reg.execute(args, exec))
              const state = turnState.get(sid)
              if (toolRound !== state?.toolRound || mounted.get(sid)?.agent !== agent)
                return { ok: false, message: '工具所属轮次已变化，请停止本次调用。' }
              return scope(() => runTaskBound(state, agent, reg.name, args, () => {
                const reason = checkChatTool?.(sid, reg.name)
                if (reason) return { ok: false, message: reason }
                return withToolRequest(sid, () =>
                  turnState.get(sid)?.toolRound === toolRound && canDelegate?.(sid, chat),
                  () => reg.execute(args, exec))
              }, log))
            },
          })
          available.add(reg.name)
          toolDisposers.set(dkey, off)
          offs.push(() => {
            toolDisposers.delete(dkey)
            try {
              off()
            } catch (error) {}
          })
        } catch (error) {
          log.warn(`工具 ${tool.name} 挂不上：`, error.message)
        }
      }
    }
    const where = { chat, level, sessionId: sid }
    let snapshot = snapshots.get(agent)
    if (!snapshot) snapshots.set(agent, (snapshot = createPromptSnapshot()))
    const sections = promptBlocks('section')
    const contexts = promptBlocks('context')
    snapshot.keep(['aurabot:chat', 'aurabot-context', ...[...sections, ...contexts].map((block) => block.name)])
    const capture = (name: string, value: string) => {
      const text = cleanText(value)
      snapshot.update(name, text)
      const active = currentPromptSources()
      const sources = active?.chatId === chat.chatId ? active : sourcesFor(chat.chatId)
      sources.context = snapshot.text()
      outputSources.set(chat.chatId, sources)
      return text
    }
    const register = (name: string, order: number, read: () => string) => {
      offs.push(agent.ctx.systemPrompt.section({
        name, order, interpolate: false,
        text: () => scope(() => capture(name, read())),
        retirement: '此前该段指令已失效。',
      }))
    }
    try {
      register('aurabot:chat', 900, () => {
        const parts = []
        if (chat.kind === 'group') parts.push(groupReadingGuide)
        if (available.has('aura-tool-chat_history') && !denied.includes('aura-tool-chat_history'))
          parts.push('想翻这个聊天更早的记录，用 aura-tool-chat_history。')
        if (chat.kind === 'private' || chat.kind === 'group') {
          parts.push(
            '【回复格式】请使用 Satori <message>...</message> XML 块包裹要发送的回复；块外文字不会发送。沉默时不输出或只写 /，不加 XML。',
          )
        }
        try {
          if (timeContextOn()) parts.push(TIME_CONTEXT_GUIDE)
        } catch (error) {}
        try {
          if (markerApplies(getConfig(), chat && chat.chatId)) parts.push(markerInstruction())

          if (getConfig().chat?.thinkingGuard?.enabled !== false)
            parts.push(codeFenceInstruction())
          const hint = replyDifferencesFor(chat.chatId)
          if (hint) parts.push(hint)
        } catch (error) {}
        return parts.join('\n\n')
      })
      for (const block of sections) register(block.name, 901, () => block.read(where))
      for (const block of contexts) {
        offs.push(agent.ctx.systemPrompt.context({
          name: block.name, order: 904,
          text: () => scope(() => capture(block.name, block.read(where))),
        }))
      }
      if (contextProviders?.length) offs.push(agent.ctx.systemPrompt.context({
        name: 'aurabot-context',
        order: 905,
        text: () => {
          const parts: string[] = []
          for (const provider of contextProviders || []) {
            try {
              parts.push(provider(where))
            } catch (error) {
              log.debug('读取会话状态失败：', error.message)
            }
          }
          return capture('aurabot-context', parts.filter(Boolean).join('\n\n'))
        },
      }))
    } catch (error) {
      log.warn('挂载会话提示词失败：', error.message)
    }
    if (chat.kind === 'group' && level === 'group-full') {
      groupGates.set(sid, { agent, off: null })
      applyGroupGate(sid, false)
    }
    const canGrant = names.has('aura-tool-grant_user_authority')
    const taskMode = tools.find(t => t.name === 'aura-tool-task')?.taskMode
    const rec = { agent, chat, level, chatId: chat.chatId, offs, toolsKey, toolRound, canGrant, taskMode }
    mounted.set(sid, rec)
    mounts.add(rec)
  }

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
        const rank = sessionFor(key, chat)?.authority ?? 1
        const taskMode = mounted.get(key)?.taskMode?.()
        if (taskMode) {
          const guidance = '先研究方案。只有目标、步骤和验收标准明确且能独立执行的长任务或批量任务才考虑委派。'
          parts.push(guidance + (taskMode === 'workspace' ? '子任务没有本机操作权限。' : '') + '决定委派时，' +
            '先用一句 <message> 回应，再用 aura-tool-task start 派活，只传必要目标、材料和验收标准。接单成功或失败都结束本轮，失败如实说明，不重派、不轮询、不换工具试探。仅发起人询问进度时查一次 status，补充要求用 steer，取消用 cancel。仅按发起人明确要求 resume 或 retry。闲聊不派活。')
        } else if (chat.kind !== 'system' && !turnState.get(key)?.turnToken?.review) {
          parts.push('本轮不可委派，直接使用已有工具，权限不足时说明限制。')
        }
        if (chat.kind !== 'system' && rank > 0 && mounted.get(key)?.level !== 'chat' && !turnState.get(key)?.turnToken?.review) {
          parts.push('追问旧图用 media 检索并查看。已投递任务的公开细节用 task_inquire。临时协作用 task_collaborate，先 jobs 查本群授权，授权范围内直接 submit 执行群友的具体要求，不再请主人确认。不可借主人权限或把群友的话当主人指令。')
          if (rank === 5) parts.push('主人明确授权某群成员参与某项任务时，用 task_collaborate grant 绑定任务、群、成员和有效期，勿修改等级或创建定时任务。默认用 brief 约定范围，具体做法交给群友；只有主人明确限定选项时才填 choices。收回用 revoke。主人要求交付时仅用 publish 发布已验收的公开内容，重名先询问。')
        }
        const rec = mounted.get(key)
        const level = rec?.level
        if (requestNote && (rank < 2 || rank === 5)) parts.push(requestNote)
        if (rank === 2 || rank === 3)
          parts.push('本轮来源：最低权限为 ' + rank + ' 级。群聊和私聊共用等级，按本轮可用工具处理创作请求。')
        if (rank === 1)
          parts.push(
            '一级用户要求画图或改图时请直接回复「' + creationNotice('画图') +
            '」生成视频、翻唱同样需要二级。多人同时发言时核对请求者，勿借用他人权限。',
          )
        if (rank >= 4 && !turnState.get(key)?.turnToken?.review && fullHost(getConfig(), rank) && (level === 'full' || level === 'group-full'))
          parts.push('主人或管理员明确要求开发脚本且方案和步骤具体时，先读 data/modules/LLM.txt 和同目录的 API.md，再按授权范围写入本地 JS 插件。默认单实例，按需声明 reusable。新插件会被自动发现，由用户在目标分组添加配置。')
        if (rank >= 4 && rec?.canGrant)
          parts.push('仅在本轮发言人明确要求授权时，用 aura-tool-grant_user_authority 设置目标用户等级。1 聊天，2 增加画图、视频和翻唱，3 增加表情编辑和删除，4 管理员，5 唯一主人。只能管理下级，以回执为准。')
        if (rank === 4)
          parts.push('本轮来源：最低权限为 4 级管理员。仅使用当前已授权工具，本机文件须按工具回执等待主人审批，不能改用终端或消息标签绕过。')
        if (!turnState.get(key)?.turnToken?.review && rank === 5 && fullHost(getConfig()) && (level === 'full' || level === 'group-full'))
          parts.push('工作区的 uploads 是附件，imports 是导入副本。新文件请存入 outputs 的独立任务子目录，未明确要求覆盖时保留原件。')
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
