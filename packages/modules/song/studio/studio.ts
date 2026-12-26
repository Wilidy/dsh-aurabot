import type { PythonRuntime } from '../../../../src/core/runtime/python/index.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'
import { medianF0, pcm16ToFloat } from '../audio/pitch.ts'
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync } from 'node:fs'
import { join, basename } from 'node:path'
import { searchSongs, account } from '../source/netease.ts'
import { validateSongClip, clipLabel } from '../audio/segment.ts'
import {
  separatorReady,
  defaultRoot,
  separatorLinks,
  importSeparator,
  checkRoot,
  pathsOf,
} from './env/install.ts'
import { listVoices, importModels, deleteVoice } from './vocal/voice.ts'
import { explainSongError, SongDeliveryError } from './vocal/audio.ts'
import { standaloneTimers } from '../../../../src/core/module/kernel/scheduler.ts'
import type { PluginContext } from '../../../../src/types/plugin/ctx.ts'
import { run as runProcess } from './env/run.ts'
import { createFailureNotices } from './failure-notices.ts'
import { createInstaller } from './installer.ts'
import { createSongRenderer } from './renderer.ts'

type CreateSongStudioOptions = Partial<
  Record<
    | 'getConfig'
    | 'log'
    | 'sendVoiceFile'
    | 'sendText'
    | 'say'
    | 'onSung'
    | 'local'
    | 'readPcm'
    | 'platform'
    | 'runInstallCommand'
    | 'renderer'
    | 'workDir',
    any
  >
> & {
  timers?: Pick<PluginContext, 'setInterval'>
  python?: () => PythonRuntime | null
  ffmpeg?: () => PluginContext['ffmpeg']
}

export function createSongStudio({
  timers: ctx = standaloneTimers,
  getConfig,
  log,
  sendVoiceFile,
  sendText,
  say,
  onSung,
  local,
  readPcm: readPcmInjected,
  platform = process.platform,
  runInstallCommand: installCommand = runProcess,
  renderer = () => null,
  python = () => null,
  ffmpeg = () => null,
  workDir,
}: CreateSongStudioOptions = {}) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  const run = (cmd, args, opts = {}) => runProcess(cmd, args, { ...opts, signal })
  const runInstallCommand = (cmd, args, opts = {}) => installCommand(cmd, args, { ...opts, signal })
  const cfg = () => getConfig().song
  const linux = platform === 'linux'
  const P = (allowLegacy = true) => ({
    ...pathsOf(cfg().root || defaultRoot(platform), { platform, allowLegacy }),
    ffmpeg: ffmpeg()?.path() || '',
  })
  const work = () => workDir || join(P().root, 'songs')

  const noVocalFile = () => join(work(), 'no-vocals.json')
  function noVocals(): string[] {
    try {
      const ids = JSON.parse(readFileSync(noVocalFile(), 'utf8'))
      return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []
    } catch {
      return []
    }
  }
  function markNoVocals(id) {
    const ids = noVocals()
    if (!id || ids.includes(String(id))) return
    mkdirSync(work(), { recursive: true })
    const file = noVocalFile()
    writeFileSync(file + '.tmp', JSON.stringify([...ids, String(id)].slice(-500)))
    renameSync(file + '.tmp', file)
  }
  const queue = []
  let current = null
  let history = []

  const { noticeFail, clearFailures } = createFailureNotices({ sendText, say, log })

  function probeEnv(p, force = false) {
    const info = python()?.detect({ executable: p.python, modules: ['audio_separator'], force })
    const ready = !!info?.version.startsWith('3.12.')
    return {
      python: ready,
      separator: ready && info.modules.audio_separator && existsSync(p.separatorExe),
    }
  }

  const installer = createInstaller({
    P, signal, log, cfg, python, linux, probeEnv, platform, runInstallCommand, run, ctx,
  })
  const { renderSong, convertSpeech } = createSongRenderer({
    cfg, noVocals, signal, P, run, log, local, work, probeEnv, readPcmInjected,
    readPcm, ffprobeDuration, status, meanVolume, markNoVocals, probeF0,
  })

  function status() {
    const install = installer.status()
    const p = P()
    const env = probeEnv(p)
    const voices = listVoices(p.models)
    const parts = {
      venv: env.python,
      applio: existsSync(join(p.applio, 'core.py')),
      separator: env.separator,
      ffmpeg: !!p.ffmpeg,
      weights: existsSync(p.rmvpe) && existsSync(p.contentvec),
      separatorModel: separatorReady(p.separatorModels, cfg().separatorModel),
    }

    const localSong = Boolean(local?.active('song'))
    const external = Boolean(renderer()?.render)
    const localReady = localSong || (Object.values(parts).every(Boolean) && voices.length > 0)
    return {
      enabled: cfg().enabled,
      ready: external || localReady,
      root: p.root,
      defaultRoot: defaultRoot(platform),
      rootCheck: checkRoot(p.root, platform),
      pypiMirror: cfg().pypiMirror || 'auto',
      parts: { ...parts, python: !!python()?.detect() },
      voices: voices.map((v) => ({ id: v.id, hasIndex: Boolean(v.index) })),
      separatorLinks: parts.separatorModel ? [] : separatorLinks(cfg().separatorModel),
      voice: cfg().voice,
      install: { ...install, log: install.log.slice(-30) },
      current: current ? { ...current } : null,
      queue: queue.map((q) => ({
        query: q.query,
        chatId: q.chatId,
        ...(q.clip ? { clip: q.clip } : {}),
      })),
      history: history.slice(0, 10),
      message: localSong
        ? '本地脚本已接管翻唱'
        : external
          ? '制作服务已就绪'
          : !voices.length
            ? '还没有音色：在下面「音色模型」里导入你有权使用的 RVC 模型（.pth 或 zip）'
            : localReady
              ? cfg().enabled
                ? '可以点歌了'
                : '准备好了，打开开关就能用'
              : '还差一些组件，点「一键安装」',
    }
  }

  async function ffprobeDuration(file) {
    return new Promise((resolve) => {
      const c = spawn(P().ffmpeg, ['-hide_banner', '-i', file], { windowsHide: true, signal })
      let s = ''
      c.stderr.on('data', (b) => {
        s += b
      })
      c.on('exit', () => {
        const m = s.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
        resolve(m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0)
      })
      c.on('error', () => resolve(0))
    })
  }

  async function readPcm(file, sampleRate = 8000) {
    return new Promise((resolve) => {
      const chunks = []
      let total = 0
      let stderr = ''
      const c = spawn(
        P().ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          file,
          '-vn',
          '-ac',
          '1',
          '-ar',
          String(sampleRate),
          '-f',
          's16le',
          '-',
        ],
        { windowsHide: true, signal },
      )

      const timer = setTimeout(() => {
        try {
          c.kill()
        } catch (error) {}
        resolve(null)
      }, 30_000)
      c.stdout.on('data', (buf) => {
        if (total < 64 * 1024 * 1024) {
          chunks.push(buf)
          total += buf.length
        }
      })

      c.stderr.on('data', (buf) => {
        stderr = (stderr + buf.toString()).slice(-2000)
      })
      c.on('error', () => {
        clearTimeout(timer)
        resolve(null)
      })
      c.on('exit', (code) => {
        clearTimeout(timer)
        if (code !== 0 && stderr)
          log?.debug?.(
            '副歌定位读 PCM 失败：',
            stderr.split(/\r?\n/).filter(Boolean).slice(-2).join(' | '),
          )
        resolve(code === 0 && total ? Buffer.concat(chunks) : null)
      })
    })
  }

  async function probeF0(file) {
    return new Promise<number | null>((resolve) => {
      const c = spawn(
        P().ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          file,
          '-t',
          '90',
          '-ac',
          '1',
          '-ar',
          '8000',
          '-f',
          's16le',
          '-',
        ],
        { windowsHide: true, signal },
      )
      const chunks = []
      c.stdout.on('data', (b) => chunks.push(b))
      c.on('exit', (code) => {
        if (code !== 0) return resolve(null)
        try {
          resolve(medianF0(pcm16ToFloat(Buffer.concat(chunks)), 8000))
        } catch (error) {
          resolve(null)
        }
      })
      c.on('error', () => resolve(null))
    })
  }

  async function meanVolume(file) {
    return new Promise<number>((resolve) => {
      const c = spawn(
        P().ffmpeg,
        ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'],
        { windowsHide: true, signal },
      )
      let s = ''
      c.stderr.on('data', (b) => {
        s += b
      })
      c.on('exit', () => {
        const m = s.match(/mean_volume:\s*(-?[\d.]+|-inf)/)
        resolve(m ? (m[1] === '-inf' ? -200 : Number(m[1])) : 0)
      })
      c.on('error', () => resolve(0))
    })
  }

  async function pump() {
    if (signal.aborted || current || !queue.length) return
    const job = queue.shift()
    return job.run(() => produce(job))
  }

  async function produce(job) {
    current = {
      query: job.query,
      title: job.query,
      chatId: job.chatId,
      stage: '排队',
      startedAt: Date.now(),
      ...(job.clip ? { clip: job.clip } : {}),
    }
    log.info(`翻唱开始：「${job.query}」→ ${job.chatId}`)
    try {
      const check = () => {
        signal.throwIfAborted()
        if (job.destination && !job.destination.current())
          throw new SongDeliveryError('接收账号或点歌权限已变更')
      }
      check()
      const provider = local?.active('song') ? null : renderer()
      const r = provider?.render
        ? await provider.render(
            {
              song: job.query,
              songId: job.songId,
              file: job.file,
              pitch: job.pitch,
              voice: job.voice,
              clip: job.clip,
              acapella: job.acapella,
            },
            { signal },
          )
        : await renderSong(job, current)
      check()
      if (provider?.render && provider !== renderer())
        throw new SongDeliveryError('制作服务已重新加载')
      const send = job.destination?.voice || ((file, note) => sendVoiceFile(job.chatId, file, note))
      current.stage = '发送'
      const delivery = await send(
        r.file,
        `[${job.acapella ? '清唱' : '翻唱'}] ${job.title || job.query}`,
      )

      if (delivery === null || delivery === false)
        throw new SongDeliveryError(
          '翻唱已制作，但语音发送未确认，请先查看目标聊天，避免重复点歌。',
        )
      const queued = delivery?.queued === true
      history.unshift({
        at: Date.now(),
        title: job.title || job.query,
        voice: r.voice,
        pitch: r.pitch,
        ...(job.clip ? { clip: job.clip } : {}),
        ok: true,
        ...(queued ? { queued: true } : {}),
        message: queued
          ? '已制作并交给补发队列；请在目标聊天确认送达'
          : `用时 ${Math.round((Date.now() - current.startedAt) / 1000)} 秒`,
      })
      log.info(`翻唱${queued ? '等待补发' : '完成'}：「${job.title || job.query}」`)
      if (!queued && !signal.aborted && (!job.destination || job.destination.current())) {
        try {
          await onSung?.(job.title || job.query, job.chatId, job.destination)
        } catch (error) {
          log.warn('翻唱已送达，记录经历失败：', error.message)
        }
      }
    } catch (error) {
      const why = explainSongError(error.message)
      history.unshift({
        at: Date.now(),
        title: job.title || job.query,
        ...(job.clip ? { clip: job.clip } : {}),
        ok: false,
        message: why,
      })
      log.warn(`翻唱失败：「${job.query}」：`, error.message)

      if (!signal.aborted && (!job.destination || job.destination.current()))
        noticeFail(job, error, why)
    } finally {
      try {
        if (job.workDir && !cfg().keepWork) rmSync(job.workDir, { recursive: true, force: true })
      } catch (error) {
        log.warn('翻唱临时文件未清理：', error.message)
      }
      history = history.slice(0, 20)
      current = null
      pump()
    }
  }

  function request(options) {
    try {
      return enqueue(options)
    } catch (error) {
      log.warn('翻唱点歌未完成：', error?.message || error)
      return {
        ok: false,
        message: '点歌未完成，请先查看翻唱面板的任务状态再重试；详细原因已记录在本机日志。',
      }
    }
  }

  function enqueue({
    song,
    songId,
    file,
    pitch,
    voice,
    chatId,
    destination,
    acapella,
    startSec,
    durationSec,
  }) {
    if (signal.aborted) return { ok: false, message: '翻唱模块已卸载' }
    const c = cfg()
    if (!c.enabled) return { ok: false, message: '翻唱还没打开（面板「翻唱」标签里开）' }
    const selection = validateSongClip({ startSec, durationSec }, c.maxVoiceSec)
    if (!selection.ok) return selection
    const st = status()
    if (!st.ready) return { ok: false, message: '翻唱环境还没装好：' + st.message }
    if (!song && !songId && !file) return { ok: false, message: '要说唱哪首歌' }
    if (queue.length >= 5) return { ok: false, message: '排队的歌太多了，等会儿再点' }
    queue.push({
      run: AsyncLocalStorage.snapshot(),
      query: song || basename(file || ''),
      songId,
      file,
      pitch,
      voice,
      chatId,
      destination,
      acapella: Boolean(acapella),
      clip: selection.clip,
    })
    const ahead = queue.length - 1 + (current ? 1 : 0)
    pump()
    return {
      ok: true,
      message: `已接下「${song || basename(file || '')}」${selection.clip ? `（${clipLabel(selection.clip)}）` : ''}${ahead ? `，前面还有 ${ahead} 首` : ''}。制作时间取决于片段长度和电脑性能，做好会发语音。`,
    }
  }

  return {
    status,
    configured() {
      if (local?.active('song') || renderer()?.render) return true
      const p = P()
      const env = probeEnv(p)
      return (
        env.python &&
        env.separator &&
        !!p.ffmpeg &&
        [p.rmvpe, p.contentvec, join(p.applio, 'core.py')].every((file) => existsSync(file)) &&
        separatorReady(p.separatorModels, cfg().separatorModel) &&
        listVoices(p.models).length > 0
      )
    },
    dispose() {
      lifetime.abort()
      queue.length = 0
      clearFailures()
    },
    convertSpeech,
    install() {
      if (installer.status().running) return { ok: false, message: '已经在装了' }
      if (!python()) return { ok: false, message: '未找到可用的 Python 环境' }
      if (!ffmpeg()?.path())
        return { ok: false, message: '请先在 FFmpeg 服务中安装或指定可执行文件' }
      void installer.runInstall()
      return { ok: true, message: '开始安装，要下载好几个 GB，可能要十几分钟' }
    },
    request,
    search: (q) => searchSongs(q, { cookie: cfg().neteaseCookie, limit: 8 }),
    account: () => account(cfg().neteaseCookie),
    voices: () => listVoices(P().models).map((v) => v.id),

    importModels: (filename, buf) =>
      /\.ckpt$/i.test(filename)
        ? importSeparator(P().separatorModels, filename, buf)
        : importModels(P().models, filename, buf),
    separatorLinks: () => separatorLinks(cfg().separatorModel),
    deleteVoice: (id) => deleteVoice(P().models, id),
  }
}
