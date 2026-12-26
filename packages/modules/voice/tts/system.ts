import type { PythonRuntime } from '../../../../src/core/runtime/python/index.ts'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, statSync, rmSync, unlinkSync } from 'node:fs'
import { join, dirname, delimiter, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { outDir } from './runtime.ts'

type RunOptions = Partial<Record<'timeoutMs' | 'input' | 'env', any>>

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

export async function edgeSynth(python, text, voice, rate, pitch) {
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

export async function windowsSynth(text) {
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

export async function saySynth(text) {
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
