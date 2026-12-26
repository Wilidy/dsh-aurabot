import { normalizeVolcanoCloneModel } from '../../../../src/core/config/shape/volcano.ts'
import { claimForSpeech } from '../asr/breeze.ts'
import { providerFetch } from '../../../../src/core/llm/usage/proxy.ts'
import { createKeyRouter, rateMeta } from '../../../../src/core/config/state/key-pool.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdirSync } from 'node:fs'
export const runCloud = createKeyRouter()
const ttsRuntimeContext = new AsyncLocalStorage<{
  outDir?: string
  runCloud?: ReturnType<typeof createKeyRouter>
  transport?: typeof fetch
  preview?: boolean
}>()
function activeRunCloud() {
  return ttsRuntimeContext.getStore()?.runCloud ?? runCloud
}

import type { PythonRuntime } from '../../../../src/core/runtime/python/index.ts'
import { fishSpeech } from './fish.ts'
import { voxcpmSynth } from './voxcpm.ts'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, statSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { buildWav } from '../../../../src/core/message/media/wav.ts'
import { join, dirname, delimiter, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { cacheDirectory } from '../../../../src/core/store/temp.ts'

type RunOptions = Partial<Record<'timeoutMs' | 'input' | 'env', any>>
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
type TextToSpeechOptions = Partial<
  Record<
    'engine' | 'fishApiKey' | 'keyPools' | 'fishReferenceId' | 'http' | 'voice' | 'rate' | 'pitch',
    any
  >
>

const LEGACY_PYENV = 'C:\\Aurabot\\pyenv'
export const PYENV_DIR =
  process.env.AURABOT_PYENV ||
  (existsSync(LEGACY_PYENV) ? LEGACY_PYENV : join(homedir(), 'Aurabot', 'pyenv'))
const WIN = process.platform === 'win32'

const pyExe = () =>
  WIN ? join(PYENV_DIR, 'Scripts', 'python.exe') : join(PYENV_DIR, 'bin', 'python')

function run(
  cmd,
  args,
  { timeoutMs = 60000, input, env }: RunOptions = {},
): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let child
    try {
      child = spawn(cmd, args, {
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', ...(env || {}) },
      })
    } catch (error) {
      resolve({ code: -1, out, err: error.message })
      return
    }
    const t = setTimeout(() => {
      try {
        child.kill()
      } catch (e) {}
      err += '\n超时'
    }, timeoutMs)
    child.stdout.on('data', (d) => {
      out += d
    })
    child.stderr.on('data', (d) => {
      err += d
    })
    child.on('error', (e) => {
      err += e.message
    })
    child.on('close', (code) => {
      clearTimeout(t)
      resolve({ code, out, err })
    })
    if (input !== undefined) {
      child.stdin.end(input, 'utf8')
    }
  })
}

let nextSweep = 0
function outDir() {
  const scopedDir = ttsRuntimeContext.getStore()?.outDir
  if (scopedDir) {
    mkdirSync(scopedDir, { recursive: true })
    return scopedDir
  }
  const d = cacheDirectory('voice')
  if (Date.now() < nextSweep) return d
  nextSweep = Date.now() + 3600_000

  try {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (Date.now() - statSync(p).mtimeMs > 86400_000) unlinkSync(p)
    }
  } catch (error) {}
  return d
}

let cliProbe = { path: '', expiresAt: 0, executable: '' }
function edgeCommand(python: PythonRuntime | null) {
  const path = process.env.PATH || ''
  if (cliProbe.path !== path || Date.now() >= cliProbe.expiresAt) {
    const executable = path
      .split(delimiter)
      .filter(isAbsolute)
      .map((dir) => join(dir, WIN ? 'edge-tts.exe' : 'edge-tts'))
      .find(
        (file) =>
          existsSync(file) &&
          spawnSync(file, ['--version'], { windowsHide: true, timeout: 3000 }).status === 0,
      )
    cliProbe = { path, expiresAt: Date.now() + 30000, executable: executable || '' }
  }
  if (cliProbe.executable) return { file: cliProbe.executable, args: [] }

  const modules = ['edge_tts']
  const host = python?.detect({ modules, userSite: true })
  if (host?.modules.edge_tts)
    return {
      file: host.path,
      args: [
        '-I',
        '-c',
        "import sys,site,runpy; sys.path.append(site.getusersitepackages()); runpy.run_module('edge_tts',run_name='__main__',alter_sys=True)",
      ],
    }
  const local = python?.detect({ executable: pyExe(), modules })
  return local?.modules.edge_tts ? { file: local.path, args: ['-I', '-m', 'edge_tts'] } : undefined
}

export function edgeInstalled(python: PythonRuntime | null) {
  return Boolean(edgeCommand(python))
}

export async function installEdge(log, python: PythonRuntime | null) {
  if (edgeInstalled(python)) return { ok: true, message: '已检测到可用的 edge-tts' }
  if (!python) return { ok: false, message: '未找到可用的 Python 环境' }
  try {
    const bin = await python.prepare(PYENV_DIR, {
      env: {
        UV_PYTHON_INSTALL_DIR: join(dirname(PYENV_DIR), 'python'),
        UV_PYTHON_INSTALL_MIRROR: 'https://registry.npmmirror.com/-/binary/python-build-standalone',
      },
    })
    log?.info('正在安装 edge-tts …')
    const pip = python.detect({ executable: bin, modules: ['pip'] })?.modules.pip
    const cmd = pip ? bin : await python.ensureUv()
    const args = pip ? ['-m', 'pip', 'install'] : ['pip', 'install', '--python', bin]
    let result = await run(cmd, [...args, '-q', 'edge-tts'], { timeoutMs: 300000 })
    if (result.code !== 0)
      result = await run(
        cmd,
        [...args, '-q', '-i', 'https://mirrors.aliyun.com/pypi/simple', 'edge-tts'],
        { timeoutMs: 300000 },
      )
    if (result.code !== 0) throw Error(result.err.slice(-300))
    const installed = python.detect({ executable: bin, modules: ['edge_tts'], force: true })
    if (!installed?.modules.edge_tts) throw Error('虚拟环境里未找到 edge_tts')
    return { ok: true, message: '语音组件装好了' }
  } catch (error) {
    return { ok: false, message: '安装 Edge TTS 失败：' + error.message }
  }
}

async function edgeSynth(python, text, voice, rate, pitch) {
  const command = edgeCommand(python)
  if (!command) throw Error('未找到 edge-tts')
  const file = join(outDir(), `${randomUUID()}.mp3`)

  const txt = join(outDir(), `${randomUUID()}.txt`)
  const { writeFileSync } = await import('node:fs')
  writeFileSync(txt, text, 'utf8')
  const args = [...command.args, '--voice', voice, '--file', txt, '--write-media', file]
  if (rate && rate !== '+0%') args.push(`--rate=${rate}`)
  if (pitch && pitch !== '+0Hz') args.push(`--pitch=${pitch}`)
  const r = await run(command.file, args, { timeoutMs: 60000 })
  try {
    unlinkSync(txt)
  } catch (error) {}
  if (r.code !== 0 || !existsSync(file) || statSync(file).size < 500) {
    throw new Error('edge-tts 失败：' + (r.err || r.out).slice(-200))
  }
  return file
}

function systemSpeechFile(file: string, result: Awaited<ReturnType<typeof run>>, label: string) {
  if (result.code === 0 && existsSync(file) && statSync(file).size >= 1000) return file
  rmSync(file, { force: true })
  const reason =
    result.err.trim().slice(-200) ||
    (result.code === 0 ? '输出音频不完整' : '退出码 ' + result.code)
  throw new Error(label + '失败：' + reason)
}

async function windowsSynth(text) {
  const file = join(outDir(), `${randomUUID()}.wav`)
  const script =
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Speech;" +
    '$t=[Console]::In.ReadToEnd();' +
    '$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;' +
    "$zh=$s.GetInstalledVoices()|Where-Object{$_.VoiceInfo.Culture.Name -eq 'zh-CN'}|Select-Object -First 1;" +
    'if($zh){$s.SelectVoice($zh.VoiceInfo.Name)};' +
    '$fmt=New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(24000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono);' +
    `try{$s.SetOutputToWaveFile('${file.replace(/'/g, "''")}',$fmt);$s.Speak($t)}finally{$s.Dispose()}`
  const r = await run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `[Console]::InputEncoding=[Text.Encoding]::UTF8;${script}`,
    ],
    { timeoutMs: 60000, input: text },
  )
  return systemSpeechFile(file, r, 'Windows 语音')
}

export function edgeAllowed(engine) {
  return !['windows', 'say'].includes(String(engine || ''))
}

export function systemVoiceEngine(platform = process.platform) {
  if (platform === 'win32') return 'windows'
  if (platform === 'darwin') return 'say'
  return ''
}

async function saySynth(text) {
  const file = join(outDir(), `say-${randomUUID()}.wav`)
  const voice = String(process.env.AURABOT_SAY_VOICE || '').trim()

  const args = [
    '-o',
    file,
    '--data-format=LEI16@16000',
    ...(voice ? ['-v', voice] : []),
    '--',
    text,
  ]
  const r = await run('say', args, { timeoutMs: 60000 })
  return systemSpeechFile(file, r, '系统语音（say）')
}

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

function saveAudio(buf, sampleRate?) {
  const isWav = buf.toString('ascii', 0, 4) === 'RIFF'
  const isMp3 =
    buf.toString('ascii', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
  const isOgg = buf.toString('ascii', 0, 4) === 'OggS'
  let out = buf
  let ext = isWav ? 'wav' : isMp3 ? 'mp3' : isOgg ? 'ogg' : 'wav'

  if (!isWav && !isMp3 && !isOgg)
    out = buildWav(
      new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2)),
      sampleRate,
    )
  const file = join(outDir(), `${randomUUID()}.${ext}`)
  writeFileSync(file, out)
  return file
}

async function cosyvoiceSynth(text, c) {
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

async function gptsovitsSynth(text, c) {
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

function parseHeaderText(raw) {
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
