import { transcribeLastVoice } from './history.ts'

import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import {
  textToSpeech,
  edgeInstalled as checkEdge,
  installEdge,
  volcanoResourceFor,
  volcanoSynth,
  systemVoiceEngine,
} from './tts/index.ts'
import { fishBalances, fishPrimary } from './tts/fish.ts'
import { runCloud } from './tts/index.ts'
import { createKeyRouter } from '../../../src/core/config/state/key-pool.ts'
import { configForBot, type BotRef } from '../../../src/core/config/bot-overrides.ts'
import { VOLCANO_VOICES } from './tts/volcano-voices.ts'
import {
  breezeBalance,
  breezeClaim,
  breezeSession,
  breezeVoices,
} from './asr/breeze.ts'
import { toMono16k } from '../../../src/core/message/media/wav.ts'
import { fileOf } from '../../../src/local/index.ts'
import { resolveVoxcpmReferencePath } from './tts/voxcpm.ts'
import { pcmAudio, maxBytes } from '../../../src/core/message/media/audio-input.ts'
import { readFile, stat } from 'node:fs/promises'

export function asPcmWav(
  file,
  buf,
  ffmpegPath = '',
  {
    platform = process.platform,
    findFfmpegFn = findFfmpeg,
    runFn = spawnSync,
  }: AsPcmWavOptions = {},
) {
  if (
    buf.length > 44 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.readUInt16LE(20) === 1 &&
    buf.readUInt16LE(34) === 16
  )
    return buf
  const ff = findFfmpegFn(ffmpegPath)
  if (!ff) {
    const hint =
      platform === 'linux'
        ? '这台机器没有系统语音兜底，装好 ffmpeg 再试，或在「语音」页改用本地 TTS 服务'
        : '装好 ffmpeg 再试，或在「语音」页改用系统语音 / 本地 TTS 服务'
    throw new Error('自检拿到的音频不是 PCM16 WAV，这台机器也没找到 ffmpeg，转不了：' + hint)
  }
  const out = file.replace(/\.[a-z0-9]+$/i, '') + '.16k.wav'
  const r = runFn(ff, ['-y', '-i', file, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out], {
    timeout: 60000,
    windowsHide: true,
  })
  let converted = null
  try {
    if (!r.error && r.status === 0 && existsSync(out)) converted = readFileSync(out)
  } finally {
    try {
      if (existsSync(out)) unlinkSync(out)
    } catch {}
  }
  if (!converted)
    throw new Error('音频转 WAV 失败：' + String(r.error?.message || r.stderr || '').slice(-200))
  return converted
}

import { mergeFromPanel, normalize } from '../../../src/core/config/index.ts'
import { findFfmpeg } from '../../../src/core/message/media/img.ts'

type AsPcmWavOptions = Partial<Record<'platform' | 'findFfmpegFn' | 'runFn', any>>
type SpeakOptions = { useLocal?: boolean; bot?: BotRef }

export const filter = true
export const name = '语音'
export const usage =
  '选择语音合成服务和音色，测试试听效果。关闭语音后，原本要朗读的回复会以文字发送。'

export const version = '1.0.0'

export const description = '发语音条：把她的话念出来（关掉后想发语音时改发文字）'

export const tab = 'voice'

export function apply(ctx, config) {
  const edgeInstalled = () => checkEdge(ctx.python)
  const { server: http } = ctx
  const local = ctx.get('local-scripts')

  const isSpeakOptionsBag = (value: unknown): value is SpeakOptions =>
    Boolean(
      value &&
        typeof value === 'object' &&
        !('engine' in value) &&
        ('bot' in value || 'useLocal' in value),
    )

  const readVoiceConfig = (bot?: BotRef) =>
    typeof ctx.configForBot === 'function'
      ? ctx.configForBot(bot)
      : configForBot(ctx.root.config, 'voice', bot)

  async function speak(text: string, voiceOrOpts?: any, opts: SpeakOptions = {}) {
    const options: SpeakOptions = isSpeakOptionsBag(voiceOrOpts)
      ? { ...voiceOrOpts, ...opts }
      : opts
    const explicitVoice = voiceOrOpts && !isSpeakOptionsBag(voiceOrOpts) ? voiceOrOpts : undefined
    const useLocal = options.useLocal !== false
    const botRef = options.bot
    const runTask = async (runtime?: {
      outDir?: string
      runCloud?: ReturnType<typeof createKeyRouter>
    }) => {
      const voice = explicitVoice ?? readVoiceConfig(botRef)
      if (useLocal && local?.active?.('tts')) {
        const file = fileOf(await local.call('tts', { text, bot: botRef }))
        if (!file || !existsSync(file)) throw Error('本地语音脚本没有返回音频文件')
        return { file, engine: 'local' }
      }
      if (voice.engine === 'fish-free' && !voice.fishApiKey) {
        const fishApiKey = await fishPrimary(voice, () => ctx.harness?.get?.('credentials'))
        return textToSpeech(text, { ...voice, fishApiKey }, ctx.logger, ctx.python, runtime)
      }
      return textToSpeech(text, voice, ctx.logger, ctx.python, runtime)
    }
    if (typeof ctx.botScope === 'function') {
      const scope = ctx.botScope(botRef)
      const scopedCloud = scope.state('cloud-router', () => createKeyRouter())
      return scope.enqueue(() => runTask({ outDir: scope.tempDir('tts'), runCloud: scopedCloud }), {
        queue: 'tts',
      })
    }
    return runTask()
  }

  function voiceFromBody(body) {
    const saved = ctx.root.config
    const baseVoice = body?.bot ? readVoiceConfig(body.bot) : saved.voice
    if (!body || !body.voice || typeof body.voice !== 'object') return baseVoice
    try {
      return normalize(mergeFromPanel({ ...saved, voice: baseVoice }, { voice: body.voice })).voice
    } catch (error) {
      return baseVoice
    }
  }

  ctx.server.get('/voice/fish-balances', () =>
    fishBalances(ctx.root.config.voice, () => ctx.harness?.get?.('credentials')),
  )

  ctx.server.post('/voice/test', async (req) => {
    const b = await http.body(req)
    const voice = voiceFromBody(b)
    const { file, engine } = await speak(String(b.text || '你好呀，我是大肥鱼'), voice, {
      useLocal: false,
      bot: b.bot,
    })
    const buf = readFileSync(file)
    return {
      ok: true,
      engine,
      mime: file.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg',
      data: buf.toString('base64'),
    }
  })
  ctx.server.post('/voice/install', async () => installEdge(ctx.logger, ctx.python))
  ctx.server.post(
    '/voice/transcribe-file',
    async (req) => {
      const b = await http.body(req)
      const rawPath = String(b?.path || '').trim()
      if (!rawPath) return { ok: false, message: '缺少参考音频路径' }
      const resolved = resolveVoxcpmReferencePath(rawPath)
      if (!/\.(wav|mp3|ogg|m4a|aac|flac|opus|webm)$/i.test(resolved))
        return { ok: false, message: '请选择支持的音频格式' }
      try {
        const info = await stat(resolved)
        if (!info.isFile() || info.size > maxBytes)
          return { ok: false, message: '请选择 30 MB 以内的音频文件' }
        const asr = ctx.get('asr')
        if (!asr?.cloud) return { ok: false, message: '请先启用语音识别插件' }
        const wav = await pcmAudio(
          await readFile(resolved),
          ctx.root.config.local.ffmpegPath,
          AbortSignal.timeout(60000),
        )
        const text = await asr.cloud(wav, {
          asrApi: { provider: 'huggingface', language: ctx.root.config.voice.asrApi?.language },
        })
        if (!text) return { ok: false, message: '未能从参考音频中识别出字幕文本' }
        return { ok: true, text }
      } catch (error) {
        return {
          ok: false,
          message: '自动识别参考音频失败：' + String(error?.message || error),
        }
      }
    },
    { access: 'panel' },
  )
  ctx.server.post('/voice/asr-provider-test', async (req) => {
    const b = await http.body(req)
    const voice = voiceFromBody(b)
    const asr = ctx.get('asr')
    if (!asr?.active()) return { ok: false, message: '请先启用语音识别插件' }
    if (!asr.configured?.(voice))
      return { ok: false, message: '没配置云端识别（面板「语音 → 听语音」里选一个）' }
    const text = String(b.text || '今天想吃白米饭')
    let file
    try {
      const r = await textToSpeech(
        text,
        { engine: process.platform === 'win32' ? 'windows' : 'edge' },
        ctx.logger,
        ctx.python,
      )
      file = r.file
    } catch (error) {
      return { ok: false, message: '生成测试语音失败：' + error.message }
    }
    try {
      const t = Date.now()
      const wav = toMono16k(asPcmWav(file, readFileSync(file), ctx.root.config.local.ffmpegPath))
      const heard = await asr.cloud(wav, voice)
      return {
        ok: Boolean(heard),
        said: text,
        heard,
        provider: voice.asrApi?.provider || '',
        ms: Date.now() - t,
      }
    } catch (error) {
      return { ok: false, message: '识别失败：' + error.message }
    }
  })

  ctx.server.post('/voice/volcano-preview', async (req) => {
    const b = await http.body(req)
    const saved = ctx.root.config.voice.volcano || {}
    const c = {
      apiKey: String(b.apiKey || '').trim() || String(saved.apiKey || ''),
      voiceType: String(b.voiceType || saved.voiceType || '').trim(),
      resourceId: String(b.resourceId || saved.resourceId || '').trim(),
      speedRatio: Number(b.speedRatio) || Number(saved.speedRatio) || 1,
    }
    const pool = b.keyPool
      ? mergeFromPanel(ctx.root.config, { voice: { keyPools: { volcano: b.keyPool } } }).voice
          .keyPools.volcano
      : ctx.root.config.voice.keyPools?.volcano
    if (!c.apiKey && !pool?.accounts?.some((a) => a.apiKey))
      return { ok: false, message: '先在上面把 API Key 填上，再试听' }
    try {
      const file = await runCloud('volcano', c.apiKey, pool, (key) =>
        volcanoSynth(String(b.text || '你好呀，我是大肥鱼。这个声音你听着怎么样？'), {
          ...c,
          apiKey: key,
        }),
      )
      const buf = readFileSync(file)
      return { ok: true, engine: 'volcano', mime: 'audio/mpeg', data: buf.toString('base64') }
    } catch (error) {
      return { ok: false, message: String((error && error.message) || error) }
    }
  })

  ctx.server.get('/voice/volcano-voices', async () => ({
    ok: true,
    voices: VOLCANO_VOICES.map((v) => ({
      id: v.id,
      name: v.name,
      group: v.group,
      ver: v.ver,
      scene: v.scene || '',
      resourceId: volcanoResourceFor(v.id),
    })),
  }))

  const stt = () => ctx.harness.get('speechToText')
  ctx.server.get('/voice/asr-status', async () => {
    const s0 = stt()
    if (!s0 || typeof s0.snapshot !== 'function')
      return { ok: false, enabled: false, message: 'DSH 里没有开启「语音输入」插件' }
    const s = s0.snapshot()
    const p = s.providers.find((x) => x.id === s.selection.providerId) || s.providers[0]
    return {
      ok: true,
      enabled: true,
      provider: p?.id,
      phase: p?.preparation?.phase || 'ready',
      detail: p?.preparation,
    }
  })
  ctx.server.post('/voice/asr-prepare', async () => {
    const s0 = stt()
    if (!s0 || typeof s0.snapshot !== 'function')
      return { ok: false, message: 'DSH 里没有开启「语音输入」插件' }
    s0.prepare(s0.snapshot().selection.providerId)
    return { ok: true, message: '开始下载识别模型（约 200MB，下好后常驻本机）' }
  })
  ctx.server.post('/voice/asr-last', async (req) => transcribeLastVoice(ctx, await http.body(req)))
  ctx.server.post('/voice/asr-test', async (req) => {
    const b = await http.body(req)
    const s0 = stt()
    if (!s0 || typeof s0.resolve !== 'function')
      return { ok: false, message: 'DSH 里没有开启语音识别（设置 → 插件 → 语音输入）' }
    const text = String(b.text || '今天想吃白米饭')
    const system = systemVoiceEngine()
    const { file } = await textToSpeech(
      text,
      system ? { engine: system } : {},
      ctx.logger,
      ctx.python,
    )
    const t = Date.now()
    const spec = s0.resolve({
      audio: new Uint8Array(
        toMono16k(asPcmWav(file, readFileSync(file), ctx.root.config.local?.ffmpegPath || '')),
      ),
    })
    const r = await s0.transcribe(spec, AbortSignal.timeout(120000))
    const heard = typeof r === 'string' ? r : r?.text || r?.transcript || JSON.stringify(r)
    return { ok: Boolean(heard), said: text, heard, ms: Date.now() - t }
  })

  ctx.server.get('/voice/breeze-status', async () => {
    const b = ctx.root.config.voice?.breeze || {}
    const local = b.mode === 'local'
    const bal = local
      ? { ok: true, hasKey: false, balance: null, note: '本地自建不用额度' }
      : await breezeBalance(b)
    const s = breezeSession()
    return {
      ok: true,
      mode: local ? 'local' : 'cloud',
      hasKey: Boolean(String(b.key || '').trim()),
      online: bal.ok,
      balance: bal.balance,
      note: bal.note,
      emailSet: Boolean(String(b.email || '').trim()),
      passwordSet: Boolean(b.password),
      autoClaim: Boolean(b.autoClaim),
      lastClaimAt: Number(s?.lastClaimAt) || 0,
      lastTier: s?.lastTier || '',
    }
  })
  ctx.server.get('/voice/breeze-voices', async () => {
    const b = ctx.root.config.voice?.breeze || {}
    if (b.mode === 'local') return { ok: false, message: '本地自建模式不用选云端音色' }
    return breezeVoices(b)
  })
  ctx.server.post('/voice/breeze-claim', async () => {
    const b = ctx.root.config.voice?.breeze || {}
    const r = await breezeClaim(b, { log: ctx.logger })
    const bal = await breezeBalance(b)
    return { ok: true, message: r.message, reward: r.reward, tier: r.tier, balance: bal.balance }
  })

  const configured = (bot?: BotRef) => {
    const voice = readVoiceConfig(bot)
    if (local?.active?.('tts') || systemVoiceEngine()) return true
    if (voice.engine && !['auto', 'windows', 'edge', 'say'].includes(voice.engine)) return true
    return !['windows', 'say'].includes(voice.engine) && edgeInstalled()
  }
  ctx.provide('voice', { speak, edgeInstalled, configured })
  ctx.provide('tts', {
    speak: async (text: string, opts?: SpeakOptions) =>
      String((await speak(text, opts))?.file ?? ''),
  })
  return {
    speak,
    edgeInstalled,
    checkService: () => configured(),
    async testService() {
      const { file } = await speak('你好，今天晴天。')
      if (!readFileSync(file).length) throw Error('没有收到合成的语音')
    },
  }
}
