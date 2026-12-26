import { claimForSpeech } from '../asr/breeze.ts'
import type { PythonRuntime } from '../../../../src/core/runtime/python/index.ts'
import { fishSpeech } from './fish.ts'
import { voxcpmSynth } from './voxcpm.ts'
import { ttsRuntimeContext, activeRunCloud, outDir, saveAudio } from './runtime.ts'
import {
  edgeInstalled,
  edgeSynth,
  windowsSynth,
  edgeAllowed,
  systemVoiceEngine,
  saySynth,
} from './system.ts'
import { cosyvoiceSynth, gptsovitsSynth, breezeSynth, parseHeaderText, httpSynth } from './http.ts'
import { volcanoSynth, minimaxSynth } from './cloud.ts'

export { runCloud } from './runtime.ts'
export { PYENV_DIR, edgeInstalled, installEdge, edgeAllowed, systemVoiceEngine } from './system.ts'
export { breezeSynth, httpSynth } from './http.ts'
export { volcanoResourceFor, volcanoSynth, minimaxSynth } from './cloud.ts'

type TextToSpeechOptions = Partial<
  Record<
    'engine' | 'fishApiKey' | 'keyPools' | 'fishReferenceId' | 'http' | 'voice' | 'rate' | 'pitch',
    any
  >
>

export async function textToSpeech(
  text,
  opt: TextToSpeechOptions = {},
  log?,
  python: PythonRuntime | null = null,
  runtime?: ReturnType<typeof ttsRuntimeContext.getStore>,
) {
  if (runtime) {
    return ttsRuntimeContext.run(runtime, () => textToSpeech(text, opt, log, python))
  }
  const clean = String(text || '').trim()
  if (!clean) throw new Error('没有要念的文字')
  let file = ''
  let engine = ''
  const local = {
    voxcpm: (text: string, c: any) => voxcpmSynth(text, c, outDir),
    cosyvoice: cosyvoiceSynth,
    gptsovits: gptsovitsSynth,
    http: httpSynth,
    volcano: volcanoSynth,
    breeze: breezeSynth,
    minimax: minimaxSynth,
  }[opt.engine]
  if (opt.engine === 'fish-free') {
    file = saveAudio(
      await activeRunCloud()('fish-free', opt.fishApiKey, opt.keyPools?.['fish-free'], (key) =>
        fishSpeech(clean, key, undefined, opt.fishReferenceId),
      ),
    )
    engine = 'fish-free'
  } else if (local) {
    try {
      const c = opt[opt.engine] || {}
      if (
        opt.engine === 'http' &&
        Object.values(parseHeaderText(c.headers)).some((v) => v.includes('{apiKey}'))
      ) {
        const origin = new URL(c.urlTemplate).origin
        const pool = opt.keyPools?.http
        const scoped = {
          ...pool,
          accounts: (pool?.accounts || []).filter((a) => a.origin === origin),
        }
        file = await activeRunCloud()('http:' + origin, '', scoped, (key) =>
          httpSynth(clean, { ...c, accountKey: key, keyOrigin: origin }),
        )
      } else if (
        ['breeze', 'volcano', 'minimax'].includes(opt.engine) &&
        !(opt.engine === 'breeze' && c.mode === 'local')
      ) {
        const field = opt.engine === 'breeze' ? 'key' : 'apiKey'
        file = await activeRunCloud()(opt.engine, c[field], opt.keyPools?.[opt.engine], async (key) => {
          if (opt.engine === 'breeze' && key && c.voiceId) await claimForSpeech(activeRunCloud(), opt, log)
          return local(clean, { ...c, [field]: key })
        })
      } else file = await local(clean, c)
      engine = opt.engine
    } catch (error) {
      if (ttsRuntimeContext.getStore()?.preview) throw error
      if (opt.engine === 'http' && opt.http?.fallback === 'edge') {
        log?.warn(`http 失败：${error.message} → 改用 Edge 语音`)
        if (!edgeInstalled(python))
          throw new Error('HTTP 语音失败，Edge 语音组件未安装；不使用 Windows 语音', {
            cause: error,
          })
        file = await edgeSynth(
          python,
          clean,
          opt.voice || 'zh-CN-XiaoyiNeural',
          opt.rate,
          opt.pitch,
        )
        engine = 'edge'
      } else if (opt.engine === 'http' && opt.http?.fallback === 'text') {
        throw error
      } else {
        log?.warn(`${opt.engine} 失败：${error.message} → 改用系统语音`)
      }
    }
  } else if (edgeAllowed(opt.engine) && edgeInstalled(python)) {
    try {
      file = await edgeSynth(python, clean, opt.voice || 'zh-CN-XiaoyiNeural', opt.rate, opt.pitch)
      engine = 'edge'
    } catch (error) {
      log?.warn(error.message, '→ 改用系统语音')
    }
  }
  if (!file) {
    const system = systemVoiceEngine()
    if (system === 'windows') {
      file = await windowsSynth(clean)
      engine = 'windows'
    } else if (system === 'say') {
      file = await saySynth(clean)
      engine = 'say'
    } else {
      throw new Error(
        '语音没合成出来：这台机器没有系统自带语音可以兜底（Windows 用系统语音、macOS 用 say），先在「语音」页装好 edge-tts，或者用本地 TTS 服务',
      )
    }
  }
  return { file, engine }
}
