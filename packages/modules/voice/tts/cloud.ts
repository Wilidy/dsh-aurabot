import { normalizeVolcanoCloneModel } from '../../../../src/core/config/shape/volcano.ts'
import { providerFetch } from '../../../../src/core/llm/usage/proxy.ts'
import { rateMeta } from '../../../../src/core/config/state/key-pool.ts'
import { randomUUID } from 'node:crypto'
import { ttsRuntimeContext, saveAudio } from './runtime.ts'

type MinimaxSynthOptions = Partial<
  Record<
    | 'url'
    | 'mode'
    | 'instruct'
    | 'spkId'
    | 'sampleRate'
    | 'textLang'
    | 'refAudio'
    | 'promptText'
    | 'promptLang'
    | 'key'
    | 'voiceId'
    | 'outputFormat'
    | 'model'
    | 'languageCode'
    | 'timeoutMs'
    | 'instructions'
    | 'guidanceScale'
    | 'urlTemplate'
    | 'method'
    | 'headers'
    | 'body'
    | 'accountKey'
    | 'keyOrigin'
    | 'apiKey'
    | 'voiceType'
    | 'resourceId'
    | 'speedRatio'
    | 'baseUrl'
    | 'speed'
    | 'pitch'
    | 'emotion',
    any
  >
>

const VOLCANO_URL =
  process.env.AURABOT_VOLCANO_URL || 'https://openspeech.bytedance.com/api/v3/tts/unidirectional'

function splitJsonObjects(raw) {
  const out = []
  let depth = 0
  let start = -1
  let inStr = false
  let esc = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') {
      inStr = true
      continue
    }
    if (ch === '{') {
      if (depth === 0) start = i
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0 && start >= 0) {
        out.push(raw.slice(start, i + 1))
        start = -1
      }
    }
  }
  return out
}

export function volcanoResourceFor(voiceType) {
  return /uranus/i.test(String(voiceType || '')) ? 'seed-tts-2.0' : 'seed-tts-1.0'
}

function volcanoHint(code, message, clone) {
  const m = String(message || '')
  const n = Number(code) || 0

  if (n === 45000010 || /Invalid X-Api-Key/i.test(m))
    return 'API Key 没被认出来：先确认是「语音技术 → 设置 → API Key」页复制的（方舟/大模型的 Key 不通用）、没被禁用；刚开通服务或刚建 Key 的话，等几分钟再试一次'

  if (/concurrency|quota/i.test(m))
    return '火山语音额度不足或并发已满，请检查剩余额度或稍后重试'
  if (clone && (n === 45000030 || /resource not granted/i.test(m)))
    return '未开通或无权使用所选的声音复刻版本：请检查声音复刻服务和 API Key 权限'
  if (
    clone &&
    (n === 55000000 || /mismatched with speaker|speaker.*(?:permission denied|not found)/i.test(m))
  )
    return '无法使用该复刻音色：请检查音色 ID、训练状态、复刻版本，以及 API Key 权限'

  if (n === 45000030 || /resource not granted/i.test(m))
    return '这个音色要的模型没开通（45000030）：id 带 uranus 的是 2.0，带 moon / mars 的是 1.0，两种要在「开通管理」里分别开通。账号只开了一个的话，换回另一种音色，或者去控制台把另一个也开了（开通后等几分钟生效）'
  if (n === 55000000 || /mismatched with speaker/i.test(m))
    return '音色和模型版本对不上：id 里带 uranus / vv 的要配 seed-tts-2.0，带 moon / mars 的配 seed-tts-1.0'
  if (n === 40402003 || /TTSExceededTextLimit/i.test(m))
    return '这段文字太长，火山一次念不完，拆成几段发'
  return ''
}

export async function volcanoSynth(text, c) {
  const apiKey = String(c.apiKey || '').trim()
  if (!apiKey) throw new Error('豆包语音：还没填 API Key')
  const clone = c.voiceSource === 'preset' ? '' : String(c.customVoiceType ?? '').trim()
  const speaker = clone || String(c.voiceType || 'zh_female_vv_uranus_bigtts')
  const resourceId = clone
    ? normalizeVolcanoCloneModel(c.customResourceId)
    : String(c.resourceId || '').trim() || volcanoResourceFor(speaker)
  const speed = Number(c.speedRatio) || 1

  const audioParams: Record<string, any> = { format: 'mp3', sample_rate: 24000 }

  if (Math.abs(speed - 1) > 0.001) audioParams.speech_rate = Math.round((speed - 1) * 100)

  const request = providerFetch(
    { module: '语音合成', provider: 'volcano' },
    ttsRuntimeContext.getStore()?.transport,
  )
  const r = await request(VOLCANO_URL, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      'X-Api-Key': apiKey,
      'X-Api-Resource-Id': resourceId,
      'X-Api-Request-Id': randomUUID(),
    },
    body: JSON.stringify({
      user: { uid: 'aurabot' },
      req_params: { text, speaker, audio_params: audioParams },
    }),
    signal: AbortSignal.timeout(120000),
  })

  const raw = await r.text()
  if (!r.ok) {
    let j = null
    try {
      j = JSON.parse(raw)
    } catch (e) {}
    const code = (j && j.header && j.header.code) || (j && j.code)
    const msg = (j && j.header && j.header.message) || (j && j.message) || raw
    throw Object.assign(
      new Error(volcanoHint(code, msg, Boolean(clone)) || `豆包语音 HTTP ${r.status}`),
      rateMeta(r, r.status >= 500 ? r.status : Number(code) === 45000010 ? 401 : r.status),
    )
  }

  const parts = []
  let firstError = ''
  for (const seg of splitJsonObjects(raw)) {
    let j = null
    try {
      j = JSON.parse(seg)
    } catch (e) {
      continue
    }
    const h = j.header && typeof j.header === 'object' ? j.header : j
    const code = h.code

    if (code && code !== 0 && code !== 20000000 && !firstError)
      firstError = `${code} ${h.message || ''}`
    if (typeof j.data === 'string' && j.data.length > 20) parts.push(Buffer.from(j.data, 'base64'))
  }

  if (!parts.length) {
    const sp = firstError.indexOf(' ')
    const code = sp > 0 ? firstError.slice(0, sp) : '0'
    const msg = sp > 0 ? firstError.slice(sp + 1) : firstError
    throw Object.assign(
      new Error(volcanoHint(code, msg, Boolean(clone)) || '豆包语音没返回音频'),
      rateMeta(r, Number(code) === 45000010 ? 401 : r.status),
    )
  }

  const buf = Buffer.concat(parts)
  if (buf.length < 400) throw new Error('豆包语音返回的音频太短：' + raw.slice(0, 160))
  return saveAudio(buf, 24000)
}

function minimaxHint(code, message) {
  const n = Number(code) || 0
  const m = String(message || '')
  if (n === 1004 || /login fail|authorization/i.test(m))
    return 'MiniMax API Key 没被认出来：去开放平台「接口密钥」重新复制（sk-api- 开头），注意别带多余空格'
  if (n === 1008 || /insufficient|balance/i.test(m))
    return 'MiniMax 余额不足：去开放平台充值，或者先换回 edge-tts'
  if (n === 1002 || n === 1039) return '撞到 MiniMax 的频率限制了：过几秒再试'
  if (n === 2013)
    return 'MiniMax 参数不对：多半是 Voice ID 写错了（音色库右侧「复制 Voice ID」），也可能是这个音色不支持选中的情绪'
  if (n === 1042)
    return '这段文字里不可见字符 / 非法字符太多，MiniMax 念不了：把表情或乱七八糟的符号去掉再发'
  if (n === 1000 || n === 1001 || n === 1013 || n === 1024)
    return 'MiniMax 服务端出错了：过一会儿再试'
  return ''
}

export async function minimaxSynth(text, c: MinimaxSynthOptions = {}) {
  const apiKey = String(c.apiKey || '').trim()
  if (!apiKey) throw new Error('MiniMax：还没填 API Key')
  const base = String(c.baseUrl || 'https://api.minimax.cn').replace(/\/+$/, '')

  const voiceSetting: Record<string, any> = {
    voice_id: String(c.voiceId || '').trim() || 'Chinese (Mandarin)_Soft_Girl',
    speed: Number(c.speed) || 1,
    vol: 1,
    pitch: Number.isFinite(Number(c.pitch)) ? Number(c.pitch) : 0,
  }

  const emotion = String(c.emotion || 'auto').trim()
  if (emotion && emotion !== 'auto') voiceSetting.emotion = emotion

  const r = await providerFetch({ module: '语音合成', provider: 'minimax' })(`${base}/v1/t2a_v2`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + apiKey,
    },
    body: JSON.stringify({
      model: String(c.model || 'speech-2.8-turbo'),
      text,
      stream: false,
      voice_setting: voiceSetting,
      audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
      output_format: 'hex',

      language_boost: 'Chinese',
    }),
    signal: AbortSignal.timeout(120000),
  })

  const raw = await r.text()
  let j = null
  try {
    j = JSON.parse(raw)
  } catch (e) {}
  const code = j && j.base_resp ? j.base_resp.status_code : undefined
  if (!r.ok || code === undefined)
    throw Object.assign(
      new Error(minimaxHint(code, j?.base_resp?.status_msg) || `MiniMax HTTP ${r.status}`),
      rateMeta(r),
    )
  if (Number(code) !== 0)
    throw Object.assign(
      new Error(minimaxHint(code, j.base_resp.status_msg) || `MiniMax ${code}`),
      rateMeta(r, { 1002: 429, 1039: 429, 1004: 401, 1008: 402 }[Number(code)] || r.status),
    )

  const hex = String((j.data && j.data.audio) || '')

  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length < 800)
    throw new Error('MiniMax 没返回音频：' + raw.slice(0, 160))
  const buf = Buffer.from(hex, 'hex')
  if (buf.length < 400) throw new Error('MiniMax 返回的音频太短：' + buf.length + ' 字节')
  return saveAudio(buf, 32000)
}
