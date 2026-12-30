import { fileURLToPath } from 'node:url'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { archiveAudio, pcmAudio } from '../../../src/core/message/media/audio-input.ts'
import { asrSettings, transcribeAudio } from './cloud.ts'

export interface VoiceInput {
  read(): Promise<Buffer>
  platformText?(): Promise<string>
}

export interface Recognition {
  text: string
  url?: string
}

export function createRecognizer(ctx: PluginContext, media: string) {
  const speech = () => ctx.harness.get('speechToText')
  const active = () =>
    ctx.scope.isActive && ctx.config.enabled !== false && ctx.root.config.voice.asr !== false
  async function recognize(
    input: VoiceInput,
    localOnly = false,
    current = active,
    preparedWav?: Buffer,
  ): Promise<Recognition> {
    if (!current()) throw Error('语音识别已关闭')
    const voice = ctx.root.config.voice
    let url: string | undefined, bytes: Buffer | undefined
    if (!preparedWav) try {
      bytes = await input.read()
      if (!current()) return { text: '' }
      url = await archiveAudio(bytes, media)
    } catch (error) {
      ctx.logger.debug('未取得语音文件', error.message)
    }
    let converted: Promise<Buffer> | undefined
    const wav = () => preparedWav ? Promise.resolve(preparedWav) :
      (converted ??=
        bytes && url
          ? ctx.scope.run((signal) => pcmAudio(bytes, ctx.root.config.local.ffmpegPath, signal))
          : Promise.reject(Error('没有音频')))
    const local = ctx.get<any>('local-scripts')
    const cloud =
      asrSettings(voice) &&
      (() =>
        wav().then((audio) =>
          ctx.scope.run((signal) => transcribeAudio(audio, voice, ctx.logger, { signal })),
        ))
    const platform = input.platformText
    const providers = [
      local?.active('asr') &&
        (async () => {
          if (preparedWav) {
            const dir = await mkdtemp(join(tmpdir(), 'aurabot-transcribe-'))
            try {
              const file = join(dir, 'speech.wav')
              await writeFile(file, preparedWav, { mode: 0o600 })
              const r = await local.call('asr', { file })
              return typeof r === 'string' ? r : r?.text
            } finally {
              await rm(dir, { recursive: true, force: true, maxRetries: 3 })
            }
          }
          const file = fileURLToPath(await archiveAudio(await wav(), media))
          const r = await local.call('asr', { file })
          return typeof r === 'string' ? r : r?.text
        }),
      ...(voice.asrApi?.prefer === 'cloud' ? [cloud, platform] : [platform, cloud]),
      async () => {
        const stt = speech()
        if (!stt?.resolve || !stt.transcribe) return ''
        const snap = stt.snapshot?.()
        const provider = snap?.providers?.find((p) => p.id === snap.selection?.providerId)
        if (provider?.preparation && !['ready', 'standby'].includes(provider.preparation.phase)) {
          Promise.resolve(stt.prepare?.(provider.id)).catch((error) =>
            ctx.logger.debug('准备语音模型失败', error.message),
          )
          return ''
        }
        const audio = new Uint8Array(await wav())
        const value = await ctx.scope.run(
          (signal) => stt.transcribe(stt.resolve({ audio }), signal),
          AbortSignal.timeout(60000),
        )
        return typeof value === 'string' ? value : value?.text || value?.transcript
      },
    ]
    for (const run of local?.active('asr')
      ? providers.slice(0, 1)
      : localOnly
        ? providers.slice(-1)
        : providers) {
      if (!current()) break
      if (!run) continue
      try {
        const text = String((await run()) || '').trim()
        if (text && current()) return { url, text }
      } catch (error) {
        ctx.logger.debug('本次语音识别未成功', error.message)
      }
    }
    return { url, text: '' }
  }
  // Video snippets are already 16 kHz mono WAV. Do not archive them as chat messages.
  const transcribeWav = async (wav: Buffer, current: () => boolean = active) => {
    if (!active() || !current() || wav.length > 1_000_000 || wav.toString('ascii', 0, 4) !== 'RIFF') return ''
    const result = await recognize({ read: async () => wav }, false, () => active() && current(), wav)
    return result.text
  }
  return { recognize, active, transcribeWav }
}
