import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dataDir, readJson, writeJson } from '../../../src/core/store/index.ts'
import { cleanText } from '../../../src/core/support/util/text.ts'
import { parseMoodTag } from '../../../src/chat/reply/format/mood-tag.ts'
import { inHourWindow } from '../../../src/core/support/time/time-window.ts'
import { moodReason } from './context.ts'
import { affectEffects } from './affect.ts'
import {
  DEFAULT_EMOTIONS,
  FALLBACK_EMOTION_ICON,
  deriveEmotionVector,
  emotionKeys,
  normalizeEmotionVector,
  normalizeEmotions,
  resolveEmotion,
  topEmotion,
} from '../../../src/persona/emotions.ts'
import { personaDataDir, personaNow } from '../../../src/persona/personas.ts'

type FeelOptions = Partial<Record<'weight' | 'now' | 'silent', any>>
type ImportEmotionsOptions = Partial<Record<'at' | 'now', any>>

export function moodLabel(v) {
  if (v >= 85) return '超开心'
  if (v >= 70) return '心情不错'
  if (v >= 50) return '平平常常'
  if (v >= 35) return '有点低落'
  return '不太开心'
}

export const MOOD_STYLE = {
  超开心: '话多一点、语气活泼，爱用语气词和感叹，更愿意发表情包、发语音，会主动接话、开玩笑',
  心情不错: '语气轻快，爱开点小玩笑，回得积极一些',
  平平常常: '',
  有点低落: '话少一点、句子短，回得有点懒，少发表情；有人关心你会慢慢好起来',
  不太开心: '有点小脾气、带点委屈，回得简短，可能会怼一句（但别伤人）；被哄、被夸会消气',
}

export function moodEffects(v) {
  if (v >= 85) return { sticker: 1.6, voice: 1.5, delay: 0.85, chatty: 1.5 }
  if (v >= 70) return { sticker: 1.25, voice: 1.2, delay: 0.92, chatty: 1.2 }
  if (v >= 50) return { sticker: 1, voice: 1, delay: 1, chatty: 1 }
  if (v >= 35) return { sticker: 0.5, voice: 0.6, delay: 1.3, chatty: 0.6 }
  return { sticker: 0.3, voice: 0.4, delay: 1.5, chatty: 0.4 }
}

export const MOOD_BASE = 60

export function decayed(value, at, halfLifeHours, now = Date.now(), base = MOOD_BASE) {
  const h = Math.max(0, (now - at) / 3600_000)
  return base + (value - base) * Math.pow(0.5, h / halfLifeHours)
}

export function createMood({
  getConfig,
  getMoodConfig = () => getConfig().mood,
  shared = undefined,
  identity = undefined,
  filePath = undefined as (() => string) | undefined,
  legacyFilePath = undefined as (() => string) | undefined,
  dsh = undefined,
  log = undefined,
  active = () => true,
}: Record<string, any>) {
  const file = () =>
    filePath ? filePath() : personaDataDir(getConfig(), personaNow(getConfig()), 'mood.json')

  const base = () => {
    const v = Number(getMoodConfig()?.base)
    return Number.isFinite(v) ? Math.min(90, Math.max(10, v)) : MOOD_BASE
  }
  let migratedPath = ''
  const defaultState = () => ({
    value: base(),
    at: Date.now(),
    reason: '',
    history: [],
    emotions: {},
    emotionsAt: 0,
  })
  const load = () => {
    const target = file()
    if (filePath && legacyFilePath && migratedPath !== target) {
      migratedPath = target
      if (!existsSync(target)) {
        const legacy = legacyFilePath()
        if (legacy && legacy !== target && existsSync(legacy)) {
          const snapshot = readJson(legacy, null)
          if (snapshot && typeof snapshot === 'object') {
            try {
              writeJson(target, snapshot)
            } catch {}
            return { ...defaultState(), ...snapshot }
          }
        }
      }
    }
    return readJson(target, defaultState)
  }
  const save = (s) => writeJson(file(), s)
  const current = (s = load()) => {
    return Math.round(decayed(s.value, s.at, getMoodConfig().halfLifeHours, Date.now(), base()))
  }

  const emotions = () => normalizeEmotions(getMoodConfig()?.emotions)
  const common = (s = load()) => {
    const a = shared?.()?.current(s)
    return a && { ...a, label: moodLabel(a.value) }
  }
  function affect(s, event, now = Date.now()) {
    if (!active() || !getMoodConfig().enabled || getConfig().debug) return
    try {
      shared?.()?.change(s, event, now)
    } catch (e) {
      log?.warn?.('保存人格情绪失败', e.message)
    }
  }

  function emotionState(now = Date.now(), s = load()) {
    const list = emotions()
    const { vector, at } = deriveEmotionVector({
      vector: s.emotions,
      at: s.emotionsAt,
      halfLifeHours: getMoodConfig()?.halfLifeHours,
      now,
      emotions: list,
    })
    const top = topEmotion(vector, list)
    return { vector, at, list, top }
  }

  function nudge(d, reason, chatId = '') {
    if (getConfig().debug) return
    if (!active() || !getMoodConfig().enabled || !d) return
    const s = load()
    const before = current(s)
    affect(s, { delta: d })
    s.value = Math.max(5, Math.min(100, before + d))
    s.at = Date.now()
    reason = cleanText(reason)
    s.reason = reason
    s.reasonAt = s.at
    s.reasonChat = String(chatId || '')
    if (identity) s.reasonPersona = identity()

    s.history = [
      { at: Date.now(), from: before, to: Math.round(s.value), reason, chatId: s.reasonChat },
      ...(s.history || []),
    ].slice(0, 200)
    save(s)
    try {
      log?.debug?.(`心情 ${before} → ${Math.round(s.value)}（${d > 0 ? '+' : ''}${d}）：${reason}`)
    } catch (error) {}
  }

  function feel(emotion, { weight = 0.45, now = Date.now(), silent = false }: FeelOptions = {}) {
    const cfg = getConfig()
    const moodCfg = getMoodConfig()
    if (cfg.debug) return null
    if (!active() || !moodCfg?.enabled) return null
    const list = emotions()
    const s = load()
    const boost =
      typeof emotion === 'object' && emotion !== null && !Array.isArray(emotion)
        ? emotion
        : Array.isArray(emotion)
          ? { ...Object.fromEntries(emotion.map((key) => [key, weight])) }
          : { [String(emotion || '')]: weight }
    const { vector, at } = deriveEmotionVector({
      vector: s.emotions,
      at: s.emotionsAt,
      boost,
      halfLifeHours: moodCfg?.halfLifeHours,
      now,
      emotions: list,
    })
    if (!silent) {
      affect(s, { boost }, now)
      s.emotions = vector
      s.emotionsAt = at
      save(s)
    }
    const keys = Object.keys(boost)
      .map((key) => resolveEmotion(list, key))
      .filter(Boolean)
    if (keys.length) {
      try {
        log?.debug?.(`情绪 ${keys.join('、')} +${weight}`)
      } catch (error) {}
    }
    return vector
  }

  function importEmotions(raw, { at = 0, now = Date.now() }: ImportEmotionsOptions = {}) {
    const cfg = getConfig()
    if (!active() || !getMoodConfig()?.enabled || !raw || typeof raw !== 'object') return null
    const list = emotions()
    const known = emotionKeys(list)
    const s = load()
    const incoming = normalizeEmotionVector(raw, list)
    if (!Object.keys(incoming).length) return null
    const merged = { ...(s.emotions || {}) }
    for (const [key, value] of Object.entries(incoming)) {
      if (!known.has(key)) continue
      if (!(Number(merged[key]) >= value)) merged[key] = value
    }
    if (!cfg.debug) affect(s, { boost: incoming }, now)
    s.emotions = merged

    s.emotionsAt = Number(s.emotionsAt) || Number(at) || now
    if (!cfg.debug) save(s)
    return s.emotions
  }
  return {
    current,
    label: () => moodLabel(current()),
    state: () => {
      const s = load()
      const es = emotionState(Date.now(), s)
      return {
        ...s,
        value: current(s),
        ...(shared && { affect: common(s) }),
        label: moodLabel(current(s)),

        emotions: es.vector,
        emotionsAt: es.at,
        emotionsItems: es.list.map((item) => ({
          ...item,
          icon: item.icon || FALLBACK_EMOTION_ICON,
          value: es.vector[item.key] || 0,
        })),
        emotionTop: es.top,
      }
    },
    effects: () => {
      if (!active() || !getMoodConfig().enabled) return { sticker: 1, voice: 1, delay: 1, chatty: 1 }
      const persona = shared && common()
      return persona ? affectEffects(moodEffects(persona.value), persona) : moodEffects(current())
    },
    common,
    workOutcome: (outcome, duration) => affect(load(), { outcome, duration }),
    nudge,
    feel,
    importEmotions,
    emotions: () => emotions(),

    emotionProfile: (key) => {
      const list = emotions()
      const item = list.find((x) => x.key === String(key || ''))
      return item ? { valence: item.valence, arousal: item.arousal } : { valence: 0, arousal: 0.4 }
    },

    applyReplyTag(rawReply, { chatId = '' } = {}) {
      if (getConfig().debug) return null
      if (!active() || !getMoodConfig()?.enabled) return null
      const parsed = parseMoodTag(rawReply)
      if (!parsed) return null
      const key = parsed.mood ? resolveEmotion(emotions(), parsed.mood) : ''
      if (parsed.delta === 0 && !key) return null
      if (parsed.delta !== 0) {
        nudge(parsed.delta, parsed.reason || '聊天互动', chatId)
      }
      if (key) {
        const weight = Math.min(1, Math.max(0.35, Math.abs(parsed.delta) / 15 || 0.45))
        feel(key, { weight })
      }
      return parsed
    },

    contextLine(chat) {
      if (!active() || !getMoodConfig().enabled) return ''
      const s = load()
      const a = common(s)
      const v = a?.value ?? current()
      const label = moodLabel(v)
      const style = MOOD_STYLE[label]
      const chatId = typeof chat === 'string' ? chat : chat?.chatId
      const reason =
        (s.reasonPersona && identity && s.reasonPersona !== identity()) ||
        (chatId && s.reasonChat !== String(chatId))
          ? ''
          : moodReason(s, v, base())
      const es = emotionState(Date.now(), s)
      const moodKeys = es.list.map((item) => item.key).join('/')
      const statePart = style || a?.nuance
        ? '你现在心情 '+v+'/100（'+label+(a?.nuance ? '，'+a.nuance : !a && es.top ? '·偏'+es.top.label : '')+
          reason+'）。'+(style ? style+'。' : '')+'延续你自己的说话习惯，不用报分数或刻意解释情绪。'
        : ''
      const tagGuide = `仅当本轮对话让你心情真的有变化时，在全部 </message> 之后另附一行 <mood delta="+4" mood="${es.list[0]?.key || 'happy'}" reason="简短原因" />（delta 取 -15~+15 整数，mood 从 ${moodKeys} 中选一；没明显波动就别写此标签，该标签不会发给对方）。`
      return `（${statePart ? statePart + ' ' : ''}${tagGuide}）`
    },
  }
}
