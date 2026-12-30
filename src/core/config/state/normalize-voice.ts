import { normalizeStickerNaming } from '../sticker-naming.ts'
import { normalizeVolcanoCloneModel } from '../shape/volcano.ts'
import { normalizePools } from './key-pool.ts'
import { DEFAULTS } from '../shape/defaults.ts'
import { isObj } from './shared.ts'
import type { AurabotConfig } from '../shape/defaults.ts'
import type { RawConfig } from './shared.ts'
import { BIG, num, bool, headerLines, bodyText } from './normalize-values.ts'

export function normalizeVoice(c: AurabotConfig) {
  c.voice.autoChance = num(c.voice.autoChance, 0, 0, 1)
  c.voice.autoMaxChars = num(c.voice.autoMaxChars, 80, 1, BIG)
  c.voice.emojiSeparate = c.voice.emojiSeparate !== false

  if (!isObj(c.voice.http)) c.voice.http = structuredClone(DEFAULTS.voice.http)
  c.voice.http.urlTemplate = String(c.voice.http.urlTemplate ?? '').trim()
  c.voice.http.method =
    String(c.voice.http.method ?? '')
      .trim()
      .toUpperCase() === 'POST'
      ? 'POST'
      : 'GET'
  c.voice.http.headers = headerLines(c.voice.http.headers)
  c.voice.http.body = bodyText(c.voice.http.body)
  c.voice.http.sampleRate = num(c.voice.http.sampleRate, 24000, 8000, 48000)

  if (!isObj(c.voice.volcano)) c.voice.volcano = structuredClone(DEFAULTS.voice.volcano)
  c.voice.volcano.apiKey = String(c.voice.volcano.apiKey ?? '')
    .trim()
    .slice(0, 400)
  c.voice.volcano.voiceType =
    String(c.voice.volcano.voiceType ?? '')
      .trim()
      .slice(0, 120) || DEFAULTS.voice.volcano.voiceType
  c.voice.volcano.resourceId = ['seed-tts-1.0', 'seed-tts-2.0'].includes(
    String(c.voice.volcano.resourceId),
  )
    ? String(c.voice.volcano.resourceId)
    : ''
  c.voice.volcano.customVoiceType = String(c.voice.volcano.customVoiceType ?? '').trim().slice(0, 120)
  c.voice.volcano.voiceSource =
    c.voice.volcano.voiceSource === 'preset' ? 'preset' : c.voice.volcano.customVoiceType ? 'clone' : ''
  c.voice.volcano.customResourceId = normalizeVolcanoCloneModel(c.voice.volcano.customResourceId)
  c.voice.volcano.speedRatio = num(c.voice.volcano.speedRatio, 1, 0.5, 2)

  if (!isObj(c.voice.breeze)) c.voice.breeze = structuredClone(DEFAULTS.voice.breeze)
  const bz = c.voice.breeze
  bz.mode = ['cloud', 'local'].includes(String(bz.mode)) ? String(bz.mode) : 'cloud'
  bz.url =
    String(bz.url ?? '')
      .trim()
      .slice(0, 400) || DEFAULTS.voice.breeze.url
  bz.key = String(bz.key ?? '')
    .trim()
    .slice(0, 400)
  bz.voiceId = String(bz.voiceId ?? '')
    .trim()
    .slice(0, 200)
  bz.siteUrl =
    String(bz.siteUrl ?? '')
      .trim()
      .slice(0, 400) || DEFAULTS.voice.breeze.siteUrl
  bz.email = String(bz.email ?? '')
    .trim()
    .slice(0, 200)
  bz.password = String(bz.password ?? '').slice(0, 400)
  bz.autoClaim = bz.autoClaim !== false
  bz.model =
    String(bz.model ?? '')
      .trim()
      .slice(0, 100) || DEFAULTS.voice.breeze.model
  bz.languageCode =
    String(bz.languageCode ?? '')
      .trim()
      .slice(0, 20) || DEFAULTS.voice.breeze.languageCode
  bz.instructions = String(bz.instructions ?? '')
    .trim()
    .slice(0, 500)
  bz.outputFormat =
    String(bz.outputFormat ?? '')
      .trim()
      .slice(0, 60) || DEFAULTS.voice.breeze.outputFormat
  bz.guidanceScale = num(bz.guidanceScale, 0, 0, 20)
  bz.timeoutMs = num(bz.timeoutMs, 60000, 5000, 600000)

  if (!isObj(c.voice.minimax)) c.voice.minimax = structuredClone(DEFAULTS.voice.minimax)
  c.voice.minimax.apiKey = String(c.voice.minimax.apiKey ?? '')
    .trim()
    .slice(0, 400)
  c.voice.minimax.baseUrl =
    String(c.voice.minimax.baseUrl ?? '')
      .trim()
      .slice(0, 400) || DEFAULTS.voice.minimax.baseUrl
  c.voice.minimax.voiceId =
    String(c.voice.minimax.voiceId ?? '')
      .trim()
      .slice(0, 200) || DEFAULTS.voice.minimax.voiceId
  c.voice.minimax.model = [
    'speech-2.8-turbo',
    'speech-2.8-hd',
    'speech-2.6-turbo',
    'speech-2.6-hd',
  ].includes(String(c.voice.minimax.model))
    ? String(c.voice.minimax.model)
    : DEFAULTS.voice.minimax.model
  c.voice.minimax.emotion = [
    'auto',
    'happy',
    'sad',
    'angry',
    'fearful',
    'disgusted',
    'surprised',
    'calm',
  ].includes(String(c.voice.minimax.emotion))
    ? String(c.voice.minimax.emotion)
    : 'auto'
  c.voice.minimax.speed = num(c.voice.minimax.speed, 1, 0.5, 2)
  c.voice.minimax.pitch = num(c.voice.minimax.pitch, 0, -12, 12)

  if (!isObj(c.voice.asrApi)) c.voice.asrApi = structuredClone(DEFAULTS.voice.asrApi)
  const asrApi = c.voice.asrApi
  asrApi.provider = ['', 'modelscope', 'huggingface', 'siliconflow', 'openai', 'custom'].includes(
    asrApi.provider,
  )
    ? asrApi.provider
    : ''
  for (const k of ['baseUrl', 'model', 'apiKey', 'modelscopeToken', 'language'])
    asrApi[k] = String(asrApi[k] ?? '').trim()
  asrApi.baseUrl = asrApi.baseUrl.replace(/\/+$/, '')
  asrApi.prefer = ['platform', 'cloud'].includes(asrApi.prefer) ? asrApi.prefer : 'platform'
  c.voice.http.fallback = ['edge', 'text'].includes(c.voice.http.fallback)
    ? c.voice.http.fallback
    : 'windows'
  c.stickers.autoChance = num(c.stickers.autoChance, 0, 0, 1)
  c.stickers.receiveMode = ['both', 'original'].includes(c.stickers.receiveMode)
    ? c.stickers.receiveMode
    : 'description'
  c.stickers.limitTagged = bool(c.stickers.limitTagged, false)
  c.stickers.keywordExemption = bool(c.stickers.keywordExemption, false)

  c.stickers.reactChance = num(c.stickers.reactChance ?? 0, 0, 0, 1)
  c.stickers.reactMaxPerHour = num(c.stickers.reactMaxPerHour, 10, 0, BIG)
  c.stickers.react = bool(c.stickers.react, true)
  Reflect.deleteProperty(c.stickers, 'faces')
  c.stickers.collectWho = ['trusted', 'owner', 'all', 'privateWhitelist'].includes(c.stickers.collectWho)
    ? c.stickers.collectWho
    : 'trusted'
  delete (c.stickers as RawConfig).collectMode
  c.stickers.autoPickImages = bool(c.stickers.autoPickImages, false)
  c.stickers.syncImages = bool(c.stickers.syncImages, false)
  c.stickers.maxPerHour = num(c.stickers.maxPerHour, 5, 0, BIG)
  c.stickers.maxLibrary = num(c.stickers.maxLibrary, 300, 1, BIG)
  c.stickers.maxSide = num(c.stickers.maxSide, 1024, 80, 4096)

  c.stickers.naming = normalizeStickerNaming(c.stickers.naming)
  c.stickers.captionModel = (() => {
    const m = isObj(c.stickers.captionModel) ? c.stickers.captionModel : ({} as RawConfig)
    const provider = String(m.provider || '').trim()
    const model = String(m.model || '').trim()
    return provider && model ? { provider, model } : { provider: '', model: '' }
  })()
  const lookModel = isObj(c.personaLook?.visionModel)
    ? c.personaLook.visionModel
    : ({} as RawConfig)
  const lookProvider = typeof lookModel.provider === 'string' ? lookModel.provider.trim() : ''
  const lookName = typeof lookModel.model === 'string' ? lookModel.model.trim() : ''
  c.personaLook = {
    visionModel:
      lookProvider && lookName
        ? { provider: lookProvider, model: lookName }
        : { provider: '', model: '' },
  }
}

export function normalizeSpeech(c: AurabotConfig) {
  if (c.voice.keyPools) c.voice.keyPools = normalizePools(c.voice.keyPools)
  c.voice.fishApiKey = String(c.voice.fishApiKey || '').trim()
  c.voice.fishReferenceId = String(c.voice.fishReferenceId || '').trim()
  if (
    ![
      'voxcpm',
      'auto',
      'edge',
      'windows',
      'cosyvoice',
      'gptsovits',
      'http',
      'volcano',
      'breeze',
      'minimax',
      'fish-free',
    ].includes(c.voice.engine)
  )
    c.voice.engine = DEFAULTS.voice.engine
  if (!isObj(c.voice.voxcpm)) c.voice.voxcpm = structuredClone(DEFAULTS.voice.voxcpm)
  c.voice.voxcpm.apiOrigin =
    String(c.voice.voxcpm.apiOrigin ?? DEFAULTS.voice.voxcpm.apiOrigin).trim() ||
    DEFAULTS.voice.voxcpm.apiOrigin
  c.voice.voxcpm.referenceAudio =
    String(c.voice.voxcpm.referenceAudio || '').trim() || DEFAULTS.voice.voxcpm.referenceAudio
  c.voice.voxcpm.transcript =
    typeof c.voice.voxcpm.transcript === 'string' && c.voice.voxcpm.transcript.trim()
      ? c.voice.voxcpm.transcript.trim()
      : DEFAULTS.voice.voxcpm.transcript
  Reflect.deleteProperty(c.voice, 'songVoice')
  Reflect.deleteProperty(c.voice, 'songPitch')
  c.voice.cosyvoice.sampleRate = num(c.voice.cosyvoice.sampleRate, 22050, 8000, 48000)
  if (!['sft', 'instruct'].includes(c.voice.cosyvoice.mode)) c.voice.cosyvoice.mode = 'sft'

  const signed = (n, unit) => (n < 0 ? '-' : '+') + Math.abs(n) + unit
  const pct = /^([+-]?\d{1,3})\s*%$/.exec(String(c.voice.rate || '').trim())
  c.voice.rate = signed(pct ? Math.max(-50, Math.min(50, Number(pct[1]))) : 0, '%')
  const hz = /^([+-]?\d{1,3})\s*Hz$/i.exec(String(c.voice.pitch || '').trim())
  c.voice.pitch = signed(hz ? Math.max(-80, Math.min(80, Number(hz[1]))) : 0, 'Hz')
}
