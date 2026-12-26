import { providerFetch } from '../../../../src/core/llm/usage/proxy.ts'
import { rateMeta } from '../../../../src/core/config/state/key-pool.ts'
import { randomUUID } from 'node:crypto'
import { saveAudio } from './runtime.ts'

type BreezeSynthOptions = Partial<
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

async function fetchAudio(url, init, timeoutMs = 120000) {
  const r = await providerFetch({ module: '语音合成' })(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!r.ok) throw new Error(`HTTP ${r.status}：${(await r.text().catch(() => '')).slice(0, 120)}`)
  const buf = Buffer.from(await r.arrayBuffer())
  if (buf.length < 400) throw new Error('返回的音频太短：' + buf.toString('utf8').slice(0, 120))
  return buf
}

export async function cosyvoiceSynth(text, c) {
  const base = String(c.url || '').replace(/\/+$/, '')
  if (!base) throw new Error('没填 CosyVoice 地址')
  const instruct = c.mode === 'instruct' && c.instruct
  const form = new URLSearchParams({ tts_text: text, spk_id: c.spkId || '中文女' })
  if (instruct) form.set('instruct_text', c.instruct)
  const buf = await fetchAudio(`${base}/${instruct ? 'inference_instruct' : 'inference_sft'}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form,
  })
  return saveAudio(buf, c.sampleRate || 22050)
}

export async function gptsovitsSynth(text, c) {
  const base = String(c.url || '').replace(/\/+$/, '')
  if (!base) throw new Error('没填 GPT-SoVITS 地址')
  const q = new URLSearchParams({
    text,
    text_lang: c.textLang || 'zh',
    ref_audio_path: c.refAudio || '',
    prompt_text: c.promptText || '',
    prompt_lang: c.promptLang || 'zh',
    media_type: 'wav',
  })
  return saveAudio(await fetchAudio(`${base}/tts?${q}`, { method: 'GET' }), 32000)
}

export async function breezeSynth(text, c: BreezeSynthOptions = {}) {
  const base = String(c.url || 'https://api.breeze.blue').replace(/\/+$/, '')
  if (c.mode === 'local') return breezeLocal(text, c, base)
  const key = String(c.key || '').trim()
  const voiceId = String(c.voiceId || '').trim()
  if (!key) throw new Error('Breeze 没填 API Key（brz_ 开头）')
  if (!voiceId) throw new Error('Breeze 没填音色 id（voc_ 开头）')
  const format = String(c.outputFormat || 'mp3_24000_128')
  const url =
    `${base}/v1/text-to-speech/${encodeURIComponent(voiceId)}` +
    `?output_format=${encodeURIComponent(format)}&delivery=sync`

  const body: Record<string, any> = { text, model_id: String(c.model || 'breeze-tts-2') }
  if (c.languageCode) body.language_code = String(c.languageCode)
  const timeout = Number(c.timeoutMs) || 60000
  let r
  try {
    r = await providerFetch({ module: '语音合成' })(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'xi-api-key': key,
        accept: 'application/json, audio/*',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    })
  } catch (error) {
    throw new Error(`Breeze 连不上（${base}）：${error.message}`)
  }
  if (!r.ok) {
    await r.body?.cancel().catch(() => {})
    const hint =
      r.status === 401
        ? '：Key 不对或已撤销'
        : r.status === 402
          ? '：额度不够'
          : r.status === 429
            ? '：撞频率限制了'
            : ''
    throw Object.assign(new Error(`Breeze HTTP ${r.status}${hint}`), rateMeta(r))
  }
  const type = r.headers.get('content-type') || ''
  if (!/^audio\//i.test(type)) {
    const detail = (await r.text().catch(() => '')).slice(0, 160)
    throw new Error(`Breeze 没返回音频（content-type=${type || '空'}）：${detail}`)
  }
  const buf = Buffer.from(await r.arrayBuffer())
  if (buf.length < 400) throw new Error('Breeze 返回的音频太短：' + buf.length + ' 字节')

  const rate = Number((/mp3_(\d+)/.exec(format) || [])[1]) || 24000
  return saveAudio(buf, rate)
}

async function breezeLocal(text, c, base) {
  if (!base) throw new Error('没填 Breeze 本地服务地址')
  const form = new FormData()
  form.set('text', text)
  if (c.instructions) form.set('instruction', String(c.instructions))
  const cfgScale = Number(c.guidanceScale)
  if (Number.isFinite(cfgScale) && cfgScale > 0) form.set('cfg_scale', String(cfgScale))
  const timeout = Number(c.timeoutMs) || 60000
  let r
  try {
    r = await providerFetch({ module: '语音合成' })(`${base}/v1/audio/speech`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(timeout),
    })
  } catch (error) {
    throw new Error(`Breeze 本地服务连不上（${base}）：${error.message}`)
  }
  if (!r.ok) {
    const detail = (await r.text().catch(() => '')).slice(0, 160)

    const hint = r.status === 409 ? '：本地正在合成上一句，等它说完再试' : ''
    throw new Error(`Breeze 本地 HTTP ${r.status}${hint}：${detail}`)
  }
  const type = r.headers.get('content-type') || ''
  if (type && !/^(audio\/|application\/octet-stream)/i.test(type)) {
    const detail = (await r.text().catch(() => '')).slice(0, 160)
    throw new Error(`Breeze 本地没返回音频（content-type=${type}）：${detail}`)
  }
  const buf = Buffer.from(await r.arrayBuffer())
  if (buf.length < 400) throw new Error('Breeze 本地返回的音频太短：' + buf.length + ' 字节')
  const rate = Number(c.sampleRate) || 24000
  return saveAudio(buf, rate)
}

export function parseHeaderText(raw) {
  const out: Record<string, any> = {}
  for (const line of String(raw || '').split(/\r?\n/)) {
    const s = line.trim()
    if (!s || s.startsWith('#')) continue
    const i = s.indexOf(':')
    if (i <= 0) continue
    const k = s.slice(0, i).trim()
    const v = s.slice(i + 1).trim()
    if (k && v) out[k] = v
  }
  return out
}

function pickAudioFromJson(obj) {
  if (!obj || typeof obj !== 'object') return ''
  const keys = ['data', 'audio', 'audio_base64', 'audioBase64', 'base64', 'voice', 'result']
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && v.length > 200) return v
    if (v && typeof v === 'object') {
      const inner = pickAudioFromJson(v)
      if (inner) return inner
    }
  }
  return ''
}

export async function httpSynth(text, c) {
  const url = String(c.urlTemplate || '').trim()
  if (!url) throw new Error('通用 TTS 没填地址')
  const method = String(c.method || 'GET')
    .trim()
    .toUpperCase()
  const headers = parseHeaderText(c.headers)
  const hasHeader = (name) => Object.keys(headers).some((k) => k.toLowerCase() === name)

  let target = url
  let body
  if (method === 'GET' || method === 'HEAD') {
    if (!url.includes('{text}')) throw new Error('GET 方式的地址里要有 {text}')
    target = url.split('{text}').join(encodeURIComponent(text))
  } else {
    const raw = String(c.body || '').trim()
    if (!raw) throw new Error(`${method} 方式要填请求体`)
    const escaped = JSON.stringify(text).slice(1, -1)
    body = raw
      .split('{text}')
      .join(escaped)
      .split('{text_raw}')
      .join(text)
      .split('{reqid}')
      .join(randomUUID())
    if (!hasHeader('content-type')) headers['content-type'] = 'application/json'
  }

  const keyed = Object.values(headers).some((v) => v.includes('{apiKey}'))
  if (
    keyed &&
    (!c.accountKey ||
      new URL(target).protocol !== 'https:' ||
      new URL(target).origin !== c.keyOrigin)
  )
    throw new Error('请在此 HTTPS 服务的「多账号设置」中添加密钥')
  if (keyed)
    for (const h of Object.keys(headers))
      headers[h] = headers[h].split('{apiKey}').join(c.accountKey)
  const r = await providerFetch({ module: '语音合成' })(target, {
    method,
    headers,
    body,
    ...(keyed && { redirect: 'error' }),
    signal: AbortSignal.timeout(120000),
  })
  if (!r.ok && keyed) {
    await r.body?.cancel().catch(() => {})
    throw Object.assign(new Error(`HTTP ${r.status}`), rateMeta(r))
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}：${(await r.text().catch(() => '')).slice(0, 160)}`)

  let buf = Buffer.from(await r.arrayBuffer())
  const ctype = String(r.headers.get('content-type') || '')
  const looksJson = ctype.includes('json') || buf[0] === 0x7b
  if (looksJson) {
    let parsed = null
    try {
      parsed = JSON.parse(buf.toString('utf8'))
    } catch (error) {}
    if (!parsed) throw new Error('返回的是 JSON 但解析失败：' + buf.toString('utf8').slice(0, 160))
    const code = parsed.code ?? parsed.status ?? parsed.retcode
    const b64 = pickAudioFromJson(parsed)
    if (!b64) {
      throw new Error(
        `返回里没找到音频数据（code=${code}，message=${parsed.message || parsed.msg || parsed.err_msg || '-'}）`,
      )
    }
    buf = Buffer.from(b64, 'base64')
  }
  if (buf.length < 400) throw new Error('返回的音频太短：' + buf.toString('utf8').slice(0, 160))
  return saveAudio(buf, c.sampleRate || 24000)
}
