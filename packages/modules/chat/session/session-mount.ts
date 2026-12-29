import { join } from 'node:path'
import { TOOL_FOLDER, workspaceLayout } from '../../../../src/core/config/workspace.ts'
import { runInToolWorkspace } from '../../../../src/core/runtime/workspace-scope.ts'
import { captureTarget } from '../../../../src/core/bot/target-scope.ts'
import { createPromptSnapshot } from '../../../../src/core/module/kernel/prompts.ts'
import { readFileSync } from 'node:fs'
import { defineTool } from '../../../../src/tools/index.ts'
import { withToolRequest } from '../subagent/plugin-turn.ts'
import { runTaskBound } from '../subagent/round.ts'
import { directHost, mainTool } from '../subagent/policy.ts'
import { permits } from '../../../../src/core/config/permissions.ts'
import { deferredChatTools } from '../../../../src/core/module/kernel/chat-tools.ts'
import { sessionKey } from '../context/context.ts'
import { markerApplies, markerInstruction } from '../../../../src/chat/reply/context/reply-marker.ts'
import { codeFenceInstruction } from '../../../../src/chat/inbound/hooks/guard.ts'
import { TIME_CONTEXT_GUIDE } from '../../../../src/chat/reply/context/time-context.ts'
import { cleanText } from '../../../../src/core/support/util/text.ts'
import { currentPromptSources } from '../../../../src/security/leak-guard.ts'

const groupReadingGuide = readFileSync(
  new URL('../context/group-reading.md', import.meta.url),
  'utf8',
).trim()


export function createSessionMount({
  assertActive, turnState, buildTools, sessionFor, getConfig, hooks, knownGlobalNames,
  toolsGeneration, botSelfId, mounted, unmount, log, isDisposed, running, groupChatAllowed,
  slowTimers, slowNoticeSent, sendSlowNotice, outputScope, toolDisposers, checkChatTool,
  canDelegate, snapshots, promptBlocks, sourcesFor, outputSources, timeContextOn,
  replyDifferencesFor, contextProviders, groupGates, applyGroupGate, mounts,
}) {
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
        const ids = session?.participantIds
        const web = ids?.length
          ? session.participantRanks.every((r,i) => permits(getConfig(), r, 'web', session.permissionTarget, ids[i]))
          : permits(getConfig(), rank, 'web', session?.permissionTarget, session?.userId)
        if (level === 'chat' || !web) {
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
      platformChat, direct, review, desktopShell: session?.desktopShell, separateTasks: session?.separateTasks,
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
            reg = {
              ...base,
              async execute(args, exec) {
                const fixedNotice = typeof slow === 'function' ? slow(args) : typeof slow === 'string' ? slow : ''
                if (typeof slow === 'function' && !fixedNotice) return tool.execute(args, exec)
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
              if (!platformChat) return scope(() => runInToolWorkspace(() => reg.execute(args, exec)))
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
        if (!platformChat && level !== 'chat') {
          const { root, tools } = workspaceLayout(getConfig())
          const target = tools === join(root, TOOL_FOLDER)
            ? TOOL_FOLDER + '/' : JSON.stringify(tools)
          parts.push('这是后台工具会话。需要读写工作文件时请使用 ' + target + '，不要混用聊天文件。')
        }
        if (available.has('aura-tool-chat_history') && !denied.includes('aura-tool-chat_history'))
          parts.push('想翻这个聊天更早的记录，用 chat_records 的 actions=chat_history。')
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
    const canGrant = names.has('aura-tool-grant_user_authority') || names.has('aura-tool-chat_authority')
    const taskMode = tools.find(t => t.name === 'aura-tool-task')?.taskMode
    const rec = { agent, chat, level, chatId: chat.chatId, offs, toolsKey, toolRound, canGrant, taskMode }
    mounted.set(sid, rec)
    mounts.add(rec)
  }

  return { mount }
}
