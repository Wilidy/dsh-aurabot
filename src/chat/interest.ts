import { tokenize } from './memory-text.ts'

export function interestWeight(profile, text: string, interests: string[], recent, now: number) {
  const body = String(text || '')
    .trim()
    .slice(0, 480)
    .toLowerCase()
  const terms = new Set(tokenize(body))
  const topics = tokenize(String(profile?.topics || '').slice(0, 600))
  const related =
    terms.size && topics.length
      ? topics.filter((t) => terms.has(t)).length / Math.sqrt(terms.size * topics.length)
      : 0
  const interest = [...(Array.isArray(interests) ? interests : []), ...(profile?.interests || [])].some(
    (word) => typeof word === 'string' && word && body.includes(word.toLowerCase()),
  )
  const active = recent.filter((row) => row.t > now - 20000)
  const people = new Set(active.map((row) => row.uid)).size
  const repeated = body && active.filter((row) => row.text?.trim().toLowerCase() === body).length > 1
  const favorite = Array.isArray(profile?.tags) && profile.tags.includes('特别关心')
  const relationship =
    ((profile?.user ?? 60) - 60) / 120 +
    (profile?.group || 0) / 200 +
    Math.min(0.18, Math.log1p(Math.max(0, profile?.familiarity || 0)) / 30)
  const heat = Math.min(0.4, Math.max(0, people - 2) / 10)
  const score = 1 + relationship + heat + related + (interest ? 0.5 : 0) + (favorite ? 0.6 : 0)
  return Math.min(3, Math.max(0.15, score * (repeated ? 0.3 : 1)))
}
