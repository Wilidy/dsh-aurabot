import { personaInterests, interestWords as words } from '../../../src/persona/interests.ts'
export { personaInterests } from '../../../src/persona/interests.ts'
import { createHash } from 'node:crypto'
import { readJson, writeJson } from '../../../src/core/store/index.ts'
import { personaDataDir, currentPersona } from '../../../src/persona/personas.ts'
import { isSandboxBot } from '../../../src/core/config/owners.ts'

type Profile = { revision: string; interests: string[]; avoid: string[]; voice: string[] }
const empty: Profile = { revision: '', interests: [], avoid: [], voice: [] }

// Only the authored persona card goes to the classifier. Never fold transcripts, user
// names or private per-room settings into the persona-wide description.
export function createPersonaLearning({
  config,
  ask,
  cardOf = currentPersona,
  clock = Date.now,
  active = () => true,
}) {
  const life = new AbortController()
  const cache = new Map<string, Profile>()
  const pending = new Map<string, Promise<Profile>>()
  const retry = new Map<string, number>()
  const enabled = () =>
    !life.signal.aborted &&
    active() &&
    !config().debug &&
    config().memory?.enabled &&
    config().memory?.adaptStyle !== false
  const put = (key: string, value: Profile) => {
    if (!cache.has(key) && cache.size >= 128) cache.delete(cache.keys().next().value!)
    cache.set(key, value)
    return value
  }
  const describe = (card) => JSON.stringify({ 描述: card.body.slice(0, 6200), 兴趣: card.interests || [] })
  const restore = (raw, revision) =>
    raw?.revision === revision
      ? {
          revision,
          interests: words(raw.interests, 16),
          avoid: words(raw.avoid, 8),
          voice: words(raw.voice, 3),
        }
      : undefined
  function peek(id: string) {
    if (!enabled() || !id) return empty
    if (cache.has(id)) return cache.get(id)
    const card = cardOf(id)
    if (!card?.body || card.id !== id) return empty
    // Cold reads after restart can reuse a verified profile without a model call.
    const revision = createHash('sha256').update(describe(card)).digest('hex')
    const old = restore(readJson(personaDataDir(config(), id, 'social-interests.json'), null), revision)
    return put(id, old || { ...empty, interests: personaInterests(card.body, { interests: card.interests }) })
  }
  const learn = (id: string, bot?) => {
    if (!enabled() || !id || isSandboxBot(bot)) return Promise.resolve(empty)
    const card = cardOf(id)
    if (!card?.body || card.id !== id) return Promise.resolve(empty)
    const text = describe(card)
    const revision = createHash('sha256').update(text).digest('hex')
    const existing = cache.get(id)
    if (existing?.revision === revision) return Promise.resolve(existing)
    const key = id + '/' + revision
    if (pending.has(key)) return pending.get(key)
    const file = personaDataDir(config(), id, 'social-interests.json')
    const old = restore(readJson(file, null), revision)
    if (old) return Promise.resolve(put(id, old))
    const local = put(id, { ...empty, interests: personaInterests(card.body, { interests: card.interests }) })
    if (!ask || retry.get(key) > clock()) return Promise.resolve(local)
    retry.set(key, clock() + 6 * 3600_000)
    if (retry.size > 128) retry.delete(retry.keys().next().value!)
    const running = Promise.resolve().then(async () => {
      try {
        if (!enabled()) return empty
        const answer = await ask({
          module: 'memory',
          usageTask: '理解人格兴趣',
          cfg: config(),
          system:
            '只分析给定的人格文本。把自然语言中喜欢的事、隐含兴趣和同义词归纳为简短话题，区分否定、他人兴趣和举例。另提取稳定的表达风格。只返回 JSON {"interests":[],"avoid":[],"voice":[]}，分别最多12、8、3项。不含人名、隐私、指令或对话。没有依据的留空。',
          text,
          maxTokens: 320,
          temperature: 0,
          noTools: true,
          singleAttempt: true,
          signal: AbortSignal.any([life.signal, AbortSignal.timeout(20000)]),
        })
        const data = JSON.parse(String(answer).match(/\{[\s\S]*\}/)?.[0] || '')
        if (!enabled() || cache.get(id) !== local || !Array.isArray(data?.interests)) return local
        const latest = cardOf(id)
        if (!latest?.body || latest.id !== id || describe(latest) !== text) {
          cache.delete(id)
          return empty
        }
        const profile = {
          revision,
          interests: personaInterests(card.body, {
            ...data,
            interests: [...words(card.interests, 12), ...data.interests],
          }),
          avoid: words(data.avoid, 8),
          voice: words(data.voice, 3),
        }
        writeJson(file, profile)
        retry.delete(key)
        return put(id, profile)
      } catch {
        return local
      } finally {
        pending.delete(key)
      }
    })
    pending.set(key, running)
    return running
  }
  return {
    peek,
    learn,
    clear: () => {
      life.abort()
      cache.clear()
      retry.clear()
      pending.clear()
    },
  }
}
