import { selfName } from '../../../../src/persona/personas.ts'
import { isFactTier, isPermanentTier } from './query/rules.ts'
import { isCurrent } from './query/query.ts'
import { type ConsolidationState } from './consolidation-writes.ts'

export function createProfileMaintenance(deps: Record<string, any>, shared: ConsolidationState) {
  const { getConfig, load, rememberedItem, generate, log, save, profileKey, styleOf, setStyle } = deps
  async function mergeGroups() {
    const version = shared.forgetVersion()
    const cfg = getConfig()
    if (!cfg.memory?.mergeGroups) return { groups: 0, calls: 0, merged: 0 }
    const list = load().items.filter(
      (m) => rememberedItem(m) && isCurrent(m) && m.kind !== 'seen' && m.source !== 'abstract',
    )
    const by = new Map()
    for (const m of list) {
      const k =
        m.scope === 'group'
          ? `group:${m.chatId}:${m.status || 'fact'}`
          : `${m.chatId || '(无来源)'}:${m.about || '(通用)'}:${m.status || 'fact'}`
      if (!by.has(k)) by.set(k, [])
      by.get(k).push(m)
    }
    let groups = 0,
      calls = 0,
      merged = 0
    for (const [who, items] of by) {
      const soft = items.filter(
        (m) =>
          !m.manualLock &&
          !isFactTier(m.tier) &&
          !isPermanentTier(m.tier) &&
          (Number(m.importance) || 0) < 0.85,
      )
      if (soft.length < 4) continue
      groups++
      try {
        const out = await generate({
          module: 'memory',
          usageTask: '合并相似记忆',
          cfg,
          system: `你是「${selfName(getConfig())}」。下面是同一个人名下的一些记忆条目，看有没有说的是同一件事、可以并成一条的。只并「确实是同一件事」的，拿不准就不要并；合并后的说法要保留原意，别添加没写过的东西。只输出 JSON：{"merges":[{"ids":[编号...],"text":"合并后的一句话"}]}，没有可并的就输出 {"merges":[]}。`,
          text: soft.map((m) => `#${m.id} ${m.text}`).join('\n'),
          maxTokens: 1200,
          temperature: 0.2,
        })
        calls++
        if (version !== shared.forgetVersion()) return { groups, calls, merged }
        const hit = String(out || '').match(/\{[\s\S]*\}/)
        let plan = { merges: [] }
        try {
          plan = hit ? JSON.parse(hit[0]) : { merges: [] }
        } catch (error) {
          log.debug?.(`合并 ${who}：模型输出不是合法 JSON，跳过`)
          continue
        }
        const arr = Array.isArray(plan.merges) ? plan.merges : []
        if (!arr.length) continue
        const s = load()
        for (const g of arr) {
          const ids = (g.ids || []).map(String)
          const text = String(g.text || '').trim()
          if (ids.length < 2 || !text) continue

          const allowed = new Set(soft.map((x) => String(x.id)))
          const members = s.items.filter(
            (m) => !m.manualLock && ids.includes(String(m.id)) && allowed.has(String(m.id)) && isCurrent(m),
          )
          if (members.length < 2) continue
          const keep = members.reduce((a, b) =>
            (Number(a.importance) || 0) >= (Number(b.importance) || 0) ? a : b,
          )
          keep.text = text
          keep.mergedAt = Date.now()
          keep.mergedFrom = (keep.mergedFrom || 0) + members.length
          for (const m of members) {
            if (m !== keep) {
              m.invalidAt = Date.now()
              m.validUntil = m.invalidAt
              merged++
            }
          }
        }
        save(s)
      } catch (error) {
        log.warn(`合并 ${who} 的记忆失败：`, error.message)
      }
    }
    if (groups) log.info(`记忆合并：看了 ${groups} 组、调了 ${calls} 次模型，并掉 ${merged} 条`)
    return { groups, calls, merged }
  }

  async function learnSelfStyle() {
    const version = shared.forgetVersion()
    const s = load()
    const pool = Object.entries(s.styles || {})
      .filter(([k]) => k !== 'self' && profileKey(k))
      .flatMap(([, v]) => v)
    if (pool.length < 3) return
    try {
      const out = await generate({
        module: 'memory',
        usageTask: '整理说话习惯',
        cfg: getConfig(),
        system: `你是「${selfName(getConfig())}」。下面是你和不同的人聊天时注意到的说话习惯，以及你自己已经养成的说法。挑出你和大家聊久了、自然会被带上的说话方式（口头禅、语气词、发消息的节奏），保持你原本的性格，不超过 6 条，每条不超过 20 字。只输出 JSON 数组。`,
        text: `已经养成的：\n${
          styleOf('self')
            .map((x) => '- ' + x)
            .join('\n') || '（还没有）'
        }\n\n大家的说话习惯：\n${pool.map((x) => '- ' + x).join('\n')}`,
        maxTokens: 800,
        temperature: 0.3,
      })
      if (version !== shared.forgetVersion()) return
      const m = out.match(/\[[\s\S]*\]/)
      const arr = m
        ? JSON.parse(m[0]).map((t) => String(typeof t === 'string' ? t : t?.text || ''))
        : []
      if (arr.length) setStyle('self', arr)
    } catch (error) {
      log.warn('沉淀说话方式失败：', error.message)
    }
  }

  return { mergeGroups, learnSelfStyle }
}
