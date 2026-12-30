import { isRoutineDeparture } from '../engine/plan/materials.ts'
import { readJson, writeJson } from '../../../../../src/core/store/index.ts'
import { isSessionBackoff } from '../../../../../src/chat/session-backoff.ts'
import { currentTimeLine } from '../../../../../src/chat/reply/context/time-context.ts'
import { inQuietHours } from '../engine/index.ts'
import { MINUTE, MOOD_PREFIX, SILENCE, purposeConfig, cleanPurposeMessages } from './config.ts'

export function createNudge(deps: Record<string, any>) {
  const {
    channel,
    chatIdOf,
    nudgeFile,
    recentInbound,
    getConfig,
    hub,
    log,
  } = deps

  async function maybeNudge(cfg, config, state, now = Date.now()) {
    const su = cfg.speakUp || {}
    if (!cfg.enabled || !su.enabled || !config.nudge) return false
    const recentMessages = channel?.recent() || []
    const lb = channel
      ? recentMessages.findLast((row) => row.role === 'assistant')
      : hub.lastBotToOwner
    if (!lb || channel?.busy() || lb.text?.startsWith('提醒你：')) return false
    const userAt = channel
      ? recentMessages.findLast((row) => row.role === 'user')?.at || 0
      : hub.lastOwnerChatAt
    if (state.waitForInboundAt && userAt <= state.waitForInboundAt) return false
    const quietMs = now - (lb.at || 0)
    if (!lb.at || lb.at <= userAt) return false
    if (state.lastSentAt && Math.max(userAt, state.lastInboundAt || 0) < state.lastSentAt)
      return false

    if (!/[？?]|(?:吗|呢|嘛|没)$/.test(String(lb.text || '').trim())) return false
    if (!(quietMs > 15 * MINUTE && quietMs < 40 * MINUTE)) return false

    if (inQuietHours(now, config)) return false
    if (config.dailyMax > 0 && state.countToday >= config.dailyMax) return false
    if (!channel && hub.systemSessionCooldown?.('purpose-nudge')) return false

    const flag = readJson(nudgeFile(), {})
    if (flag.nudgedFor === lb.at) return false
    const owner = cfg.ownerName || '主人'
    const idle = Math.round(quietMs / MINUTE)
    const recent = recentInbound(cfg, '', 2)
    if (isRoutineDeparture(String(recent.at(-1)?.text ?? ''))) return false
    const recentBlock = recent.length
      ? `\n【${owner}最近真的对你说过的话（真实聊天记录，越靠后越新）】\n${recent
          .map((e) => `${owner}：${e.text.slice(0, 80)}`)
          .join('\n')}\n`
      : ''
    const prompt = [
      currentTimeLine(new Date(now)),
      `【系统提醒，不是${owner}说的话】你刚才跟${owner}说「${String(lb.text || '').slice(-60)}」，到现在 ${idle} 分钟没有回你。`,
      recentBlock,
      `先想一想，现在值得打扰${owner}吗？这一轮不能用工具，把要发的话放在 <message> 和 </message> 内。有值得接续且仍未解答的话可以轻轻追一句；看过后文再决定，别猜对方此刻在做什么。觉得${owner}在忙就只回 ${SILENCE}。`,

      `注意：${idle} 分钟就是${owner}没回你的真实时长。不要用任何其它来源的「过了多久」来替代或叠加它，也不要把它说成更大的数。`,
    ]
      .filter(Boolean)
      .join('\n')

    writeJson(nudgeFile(), { ...flag, nudgedFor: lb.at })
    try {
      const stillWaiting = () => {
        const live = getConfig()
        if (
          !live.enabled ||
          !live.speakUp?.enabled ||
          !purposeConfig(live).nudge ||
          inQuietHours(Date.now(), purposeConfig(live))
        )
          return false
        if (!channel)
          return (
            hub.lastBotToOwner?.at === lb.at &&
            (hub.lastOwnerChatAt || 0) < lb.at &&
            chatIdOf(cfg) === chatIdOf(live)
          )
        const last = channel.recent().at(-1)
        return channel.available() && last?.role === 'assistant' && last.at === lb.at
      }
      const outcome = await runNudgeTurn(cfg, prompt, stillWaiting)
      if (outcome === 'busy') {
        writeJson(nudgeFile(), flag)
        return false
      }

      state.nextFireAt = Math.max(state.nextFireAt || 0, Date.now() + config.gapMinMs)
      if (outcome === 'sent') {
        state.lastSentAt = Date.now()
        state.countToday++
        const after = channel
          ? channel.recent().findLast((row) => row.role === 'assistant')?.at
          : hub.lastBotToOwner.at
        if (after && after !== lb.at) writeJson(nudgeFile(), { ...flag, nudgedFor: after })
      }
      return true
    } catch (error) {
      writeJson(nudgeFile(), flag)
      if (isSessionBackoff(error)) return false
      log.warn?.('目的：追问出错：', error?.message)
      return false
    }
  }

  async function runNudgeTurn(cfg, prompt, stillWaiting) {
    if (channel) {
      if (channel.busy()) return 'busy'
      const draftTurn = {}
      const text = cleanPurposeMessages(await channel.generate(prompt, draftTurn), {}, getConfig())
      if (!text || !stillWaiting()) return 'silent'
      return (await channel.send(text, 'purpose-nudge', draftTurn)) ? 'sent' : 'unknown'
    }
    const chatId = chatIdOf(cfg)
    if (typeof hub.runTurnInChat !== 'function') {
      const raw = await hub.runSystemTurn('purpose-nudge', 'QQ · 主动搭话（追问）', prompt, {
        timeoutMs: 120000,
        noTools: true,
      })
      const text = cleanPurposeMessages(
        raw,
        { warn: (message) => log.warn?.(`目的：${message}`) },
        getConfig(),
      )
      if (!stillWaiting()) return 'silent'
      if (text) await hub.deliver(chatId, text, { userText: MOOD_PREFIX, modelReply: true })
      return text ? 'sent' : 'silent'
    }

    const r = await hub.runTurnInChat(chatId, prompt, {
      noTools: true,
      timeoutMs: 120000,
      userText: MOOD_PREFIX,
      kind: 'purpose-nudge',
      suppressDelivery: true,
    })
    if (r?.ok && 'raw' in r) {
      const text = cleanPurposeMessages(r.raw, {}, getConfig())
      if (!text || !stillWaiting()) return 'silent'
      const sent = await hub.deliver(chatId, text, { userText: MOOD_PREFIX, modelReply: true })
      return sent?.sent ? 'sent' : 'unknown'
    }
    if (r && r.ok === true) return r.sent ? 'sent' : 'silent'

    if (
      r &&
      (r.reason === 'busy' || r.reason === 'submit-failed' || r.reason === 'unsupported-chat')
    )
      return 'busy'
    return 'unknown'
  }
  return { maybeNudge }
}
