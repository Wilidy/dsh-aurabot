import { roomId, roomKey } from '../../../../../src/core/bot/room.ts'
type BrokerReviewOptions = Partial<Record<'to' | 'text' | 'moduleId' | 'itemId', any>>

import { pendingSocialText } from './follow-up.ts'
import { SILENCE, purposeConfig } from './config.ts'

export function createBroker(deps: Record<string, any>) {
  const { moodOf, memoryOf, chatIdOf, getConfig, hub, log, mood, memory, personaText, channel } =
    deps

  async function brokerReview({ to, text, moduleId = '', itemId = '' }: BrokerReviewOptions = {}) {
    const cfg = getConfig()
    const config = purposeConfig(cfg)

    if (!config.enabled) return { ok: true, send: true, text, reviewed: false }
    const target = String(to || '')
    const ownerKey = channel ? roomKey(channel.target) : chatIdOf(cfg)

    if (target !== ownerKey) return { ok: true, send: true, text, reviewed: false }
    const pending = () =>
      pendingSocialText(
        channel?.recent() || [],
        text,
        0,
        Date.now(),
        channel ? 0 : hub.lastOwnerChatAt,
      )
    text = pending()
    if (!text) return { ok: true, send: false, reviewed: false }
    const srcModule = String(moduleId || '模块')
    const ownerName = cfg.ownerName || '主人'

    const persona = (() => {
      try {
        const t = typeof personaText === 'function' ? String(personaText() || '').trim() : ''

        return t.slice(0, 5000)
      } catch {
        return ''
      }
    })()
    const moodLine = (() => {
      try {
        const m = moodOf()
        if (!m) return ''

        if (typeof m.contextLine === 'function') {
          return String(m.contextLine({ chatId: target }) || '').trim()
        }
        if (typeof m.state === 'function') {
          const st = m.state()
          if (st) return `（你现在心情 ${Number(st.value ?? 60)}/100（${st.label || ''}）。）`
        }
      } catch {}
      return ''
    })()

    const memLine = await (async () => {
      if (channel)
        return (await channel.facts())
          .slice(0, 8)
          .map((fact) => '· ' + fact.text.slice(0, 90))
          .join('\n')
      try {
        const mem = memoryOf()
        if (!mem) return ''
        const probe = String(text || '').slice(0, 200)
        const nowMs = Date.now()

        const queries = [probe]
        if (ownerName) queries.push(ownerName)
        const seen = new Set()
        const rows = []
        const push = (t, at, source) => {
          const s = String(t || '').trim()
          if (!s || seen.has(s)) return
          seen.add(s)
          rows.push({ text: s, at: Number(at) || 0, source: String(source || '') })
        }
        for (const q of queries) {
          try {
            if (typeof mem.recall !== 'function') break
            const hits =
              mem.recall(q, {
                limit: 8,
                about: '',
                where: '代发决断',
                shown: false,
                excludeAbout: '',
              }) || []
            for (const h of hits) {
              const it = h?.it || h || {}
              push(it.text, it.at, it.source)
            }
          } catch {}
        }
        if (rows.length < 6) {
          const more = (mem.list?.('') || [])
            .filter((x) => x && x.text && !x.invalidAt && !['hearsay', 'guess'].includes(x.status))
            .sort((a, b) => (Number(b.importance) || 0) - (Number(a.importance) || 0))
          for (const x of more) {
            if (rows.length >= 8) break
            push(x.text, x.at, x.source)
          }
        }
        const lines = rows.slice(0, 8).map((r) => {
          const fresh = r.at > 0 && nowMs - r.at < 10 * 60 * 1000
          const when = fresh ? '（刚刚记下的，可能正是这条消息自己写的）' : ''
          return `· ${r.text.slice(0, 90)}${when}`
        })
        return lines.length ? `【她记得的事】\n${lines.join('\n')}` : ''
      } catch {
        return ''
      }
    })()

    const profileLine = (() => {
      if (channel) return ''
      try {
        const mem = memoryOf()
        const p = mem?.personaPerson?.(roomId(ownerKey))
        if (!p) return ''
        const parts = []
        if (p.alias) parts.push(`你平时叫 TA「${p.alias}」`)
        if (p.persona) parts.push(`TA 是${String(p.persona).slice(0, 60)}`)
        if (p.handle) parts.push(`你们的相处：${String(p.handle).slice(0, 60)}`)
        return parts.length ? `关于${ownerName}：${parts.join('；')}` : ''
      } catch {
        return ''
      }
    })()
    const recentLine = (() => {
      if (channel) return ''
      try {
        const days = hub.chatLogDays?.() || []
        const rows = []

        for (const day of days.slice(-2)) {
          for (const e of hub.chatLogOf?.(day) || []) {
            if (!e || e.forgottenAt) continue
            if (String(e.chatId) !== ownerKey) continue
            rows.push(e)
          }
        }

        const tail = rows.slice(-20)
        if (!tail.length) return ''

        const norm = (s) =>
          String(s || '')
            .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '')
            .slice(0, 120)
        const probe = norm(text)
        let repeated = null
        if (probe && probe.length >= 8) {
          const recentBot = rows.filter((e) => e.who === 'bot').slice(-30)
          for (const e of recentBot) {
            const t = norm(e.text)
            if (!t) continue

            const head = probe.slice(0, 12)
            if ((head.length >= 8 && t.includes(head)) || t.slice(0, 12) === probe.slice(0, 12)) {
              repeated = e
              break
            }
          }
        }
        const lines = tail.map(
          (e) =>
            `${e.who === 'bot' ? '你' : ownerName}：${String(e.text || '')
              .replace(/\n/g, ' ')
              .slice(0, 50)}`,
        )
        const dupNote = repeated
          ? `\n（注意：你最近已经发过很像的话：「${String(repeated.text || '')
              .replace(/\n/g, ' ')
              .slice(0, 60)}」——这条如果再发就是重复打扰。）`
          : '\n（你在私聊里最近没发过几乎一样的内容。）'
        return `你们最近聊过（越靠后越新）：\n${lines.join('\n')}${dupNote}`
      } catch {
        return ''
      }
    })()
    const prompt = [
      `【系统提醒，不是${ownerName}说的话】模块「${srcModule}」想以你的名义私聊${ownerName}一条消息，原文如下：`,
      '━━━━━━━━━━━━',
      String(text || '').slice(0, 800),
      '━━━━━━━━━━━━',
      persona ? `【你是谁】\n${persona}\n` : '',
      moodLine ? `【你现在的心情】\n${moodLine}\n` : '',
      profileLine ? `【${ownerName}在你眼里】\n${profileLine}\n` : '',
      memLine ? `${memLine}\n` : '',
      recentLine ? `【${recentLine}】\n` : '',
      `你要决定的是：这条消息要不要以你的名义发给${ownerName}。`,
      '- 判断依据：像不像你说话、值不值得说、会不会让 TA 觉得烦或者误会（结合上面提供的背景与最近聊天）。',
      '- 觉得没必要、时机不对、口吻不像你、容易引起误会，就不发。',
      '',
      '【重要：关于「是不是已经说过了」】',
      '- 「她记得的事」只说明你**知道**这件事，不等于你已经**讲过**给TA听。',
      '- 浏览模块的习惯是**先把看到的东西记进记忆，再推送消息**。',
      '  所以你看到「刚刚记下的」那条，很可能就是本条消息自己刚写进去的草稿，不是旧话重提。',
      '- 判断「这条已经讲过了」，只以【你们最近聊过】里**实际发出去的消息**为准：',
      '  那段里如果已经有几乎一样的话发给了TA，才算重复，才不发；记在记忆里但没出现在聊天里的，照发。',
      '',
      `（另：这与你自己的主动搭话计划无关，不影响你下次什么时候找${ownerName}，也不占你的说话次数。）`,
      '输出规则（只输出下面两种之一，不要解释）：',
      '· 原样发：只输出 原样',
      `· 不发：只输出 ${SILENCE}`,
    ]
      .filter(Boolean)
      .join('\n')
    try {
      log.info?.(
        `目的（代发决断）：模块「${srcModule}」提交了「${String(text || '').slice(0, 30)}」`,
      )
      const raw = channel
        ? await channel.review(prompt)
        : await hub.runSystemTurn('purpose-broker', '目的引擎（代发决断）', prompt, {
            timeoutMs: 120000,
            noTools: true,
          })
      const verdict = String(raw ?? '').trim()
      text = pending()
      if (verdict !== '原样' || !text) return { ok: true, send: false, reviewed: true }
      return { ok: true, send: true, text: String(text || ''), reviewed: true }
    } catch (error) {
      text = pending()
      if ((channel && !channel.available()) || !text)
        return { ok: true, send: false, reviewed: false }
      log.warn?.('目的（代发决断）出错，按原文放行：', error?.message)
      return { ok: true, send: true, text: String(text || ''), reviewed: false }
    }
  }

  return { brokerReview }
}
