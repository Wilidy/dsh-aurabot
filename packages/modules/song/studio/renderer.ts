import { autoShift, voiceKind } from '../audio/pitch.ts'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  copyFileSync,
} from 'node:fs'
import { join, dirname, delimiter } from 'node:path'
import { createHash } from 'node:crypto'
import { searchSongs, songUrl } from '../source/netease.ts'
import { SongClipError, clipCacheParts, clipFade } from '../audio/segment.ts'
import { ensureReadable, SEPARATOR_FILES } from './env/install.ts'
import { listVoices, pruneCache } from './vocal/voice.ts'
import { VOCAL_MIN_DB, mixArgs, rankCandidates, cutFirstWith } from './vocal/audio.ts'

type ConvertSpeechOptions = Partial<Record<'voice' | 'pitch' | 'outDir', any>>

export function createSongRenderer({
  cfg, noVocals, signal, P, run, log, local, work, probeEnv, readPcmInjected,
  readPcm, ffprobeDuration, status, meanVolume, markNoVocals, probeF0,
}) {
  const pyEnv = () => {
    const p = P()
    return {
      PATH: [p.ffmpeg && dirname(p.ffmpeg), process.env.PATH].filter(Boolean).join(delimiter),
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
    }
  }

  async function download(job, dir) {
    const c = cfg()
    if (job.songId && noVocals().includes(String(job.songId)))
      throw new Error('这首没有人声（像是纯音乐或伴奏版），换一首吧')
    let pick: Record<string, any> | null = job.songId
      ? { id: job.songId, name: job.query, artists: '' }
      : null
    if (!pick) {
      const found = await searchSongs(job.query, { cookie: c.neteaseCookie, limit: 10 })
      if (!found.length) throw new Error(`网易云上没搜到「${job.query}」`)

      const known = noVocals()
      const list = rankCandidates(found, job.query).filter(
        (s) => !(job.skip || []).includes(String(s.id)) && !known.includes(String(s.id)),
      )
      if (!list.length) throw new Error(`搜到的「${job.query}」都是没有人声的版本`)

      for (const s of list) {
        const u = await songUrl(s.id, { cookie: c.neteaseCookie })
        if (u.url && !u.trial) {
          pick = { ...s, url: u.url }
          break
        }
      }
      if (!pick)
        throw new Error(
          `「${job.query}」要会员或者有版权限制，下载不了${c.neteaseCookie ? '' : '（在面板里填网易云 Cookie 后可以下会员歌）'}`,
        )
    } else {
      const u = await songUrl(pick.id, { cookie: c.neteaseCookie })
      if (!u.url || u.trial) throw new Error('这首歌下载不了（要会员或者有版权限制）')
      pick.url = u.url
    }
    job.title = pick.artists ? `${pick.name} - ${pick.artists}` : pick.name
    job.songKey = String(pick.id)
    const r = await fetch(pick.url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
    })
    if (!r.ok) throw new Error(`下载失败（HTTP ${r.status}）`)
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length > 60 * 1024 * 1024) throw new Error('歌太大了')
    const file = join(dir, 'song.mp3')
    writeFileSync(file, buf)
    return file
  }

  async function separate(input, dir) {
    const p = P()
    mkdirSync(p.separatorModels, { recursive: true })
    const model = cfg().separatorModel
    await ensureReadable(
      (SEPARATOR_FILES[model] || ([[model, [], '']] as Array<[string, string[], string?]>)).map(
        ([n]) => join(p.separatorModels, n),
      ),
    )
    await run(
      p.separatorExe,
      [
        input,
        '--model_filename',
        model,
        '--model_file_dir',
        p.separatorModels,
        '--output_dir',
        dir,
        '--output_format',
        'WAV',
      ],
      { log, env: pyEnv(), timeoutMs: 20 * 60_000 },
    )
    const files = readdirSync(dir)
    const vocals = files.find((f) => /\(vocals\)/i.test(f))
    const inst = files.find((f) => /\(instrumental\)/i.test(f) || /\(other\)/i.test(f))
    if (!vocals || !inst) throw new Error('人声分离没产出文件')
    return { vocals: join(dir, vocals), inst: join(dir, inst) }
  }

  async function convert(vocals, dir, voice, pitch, jobOptions = {}) {
    const p = P()
    const out = join(dir, 'vocals_rvc.wav')
    if (local?.active('song')) {
      const r = await local.call('song', {
        input: vocals,
        output: out,
        pitch,
        ...jobOptions,
        voice: voice?.id || '',
        voiceFile: voice?.pth || '',
        indexFile: voice?.index || '',
      })
      const file = (typeof r === 'string' ? r : r?.file || r?.output) || out
      if (!existsSync(file)) throw new Error('本地换声脚本没写出文件：' + file)
      return file
    }
    await run(
      p.python,
      [
        'core.py',
        'infer',
        '--input-path',
        vocals,
        '--output-path',
        out,
        '--pth-path',
        voice.pth,
        '--index-path',
        voice.index || '',
        '--pitch',
        String(pitch),
        '--index-rate',
        voice.index ? '0.5' : '0',
        '--protect',
        '0.33',
        '--f0-method',
        'rmvpe',
        '--export-format',
        'WAV',
      ],
      { cwd: p.applio, log, env: pyEnv(), timeoutMs: 20 * 60_000 },
    )
    if (!existsSync(out)) throw new Error('变声没产出文件')
    return out
  }

  async function convertSpeech(
    input,
    { voice = '', pitch = 0, outDir = '' }: ConvertSpeechOptions = {},
  ) {
    if (!existsSync(input)) throw new Error('要变声的音频不存在')
    const p = P()
    const voices = listVoices(p.models)
    if (!voices.length && !local?.active('song'))
      throw new Error('翻唱里还没有导入音色模型：面板「翻唱」页导入 .pth / zip')
    const v =
      (voice ? voices.find((x) => x.id === voice) : voices.find((x) => x.id === cfg().voice)) ||
      voices[0]
    const dir = outDir || join(work(), 'speech-rvc')
    mkdirSync(dir, { recursive: true })
    let source = input
    if (!local?.active('song')) {
      if (
        !probeEnv(p).python ||
        !existsSync(join(p.applio, 'core.py')) ||
        !existsSync(p.rmvpe) ||
        !existsSync(p.contentvec)
      ) {
        throw new Error('翻唱环境还没装好：面板「翻唱」页点「一键安装」，装好后再处理音频')
      }
      if (p.ffmpeg) {
        const wav = join(dir, 'speech-in.wav')
        await run(
          p.ffmpeg,
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            input,
            '-ar',
            '44100',
            '-ac',
            '1',
            wav,
          ],
          { log },
        )
        if (existsSync(wav)) source = wav
      }
    }
    const n = Math.max(-24, Math.min(24, Math.round(Number(pitch) || 0)))
    return convert(source, dir, v, n)
  }

  async function mix(vocals, inst, dir) {
    const c = cfg()
    const full = join(dir, 'cover.mp3')
    const vol = Math.max(0.2, Math.min(2, Number(c.vocalVolume) || 1))
    const iv = Math.max(0.1, Math.min(2, Number(c.instVolume) || 0.8))
    await run(P().ffmpeg, mixArgs({ vocals, inst, vol, iv, out: full }), { log })
    return full
  }

  async function cutFirst(song, dir, clip) {
    const c = cfg()
    const readPcmForAnalysis = typeof readPcmInjected === 'function' ? readPcmInjected : readPcm
    return cutFirstWith({
      song,
      dir,
      clip,
      maxSec: Number(c.maxVoiceSec) || 120,
      clipStart: c.clipStart,
      probeDuration: ffprobeDuration,
      readPcm: readPcmForAnalysis,
      run,
      ffmpegPath: P().ffmpeg,
      log,
    })
  }

  async function fade(mixed, dir, length) {
    const out = join(dir, 'voice.mp3')
    await run(
      P().ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        mixed,
        '-af',
        clipFade(length),
        '-b:a',
        '128k',
        out,
      ],
      { log },
    )
    return out
  }

  async function renderSong(job, current) {
    const c = cfg()
    const voice =
      listVoices(P().models).find((v) => v.id === (job.voice || c.voice)) ||
      listVoices(P().models)[0]
    if (!voice && !local?.active('song')) throw new Error('还没有可用的音色模型')

    const manual = Number.isFinite(Number(job.pitch))
    const auto = !manual && c.autoPitch !== false
    let pitch = manual
      ? Math.max(-24, Math.min(24, Math.round(Number(job.pitch))))
      : Number(c.pitch) || 0
    const dir = join(work(), Date.now().toString(36))
    mkdirSync(dir, { recursive: true })
    job.workDir = dir
    current.stage = '下载歌曲'
    const song = job.file || (await download(job, dir))
    current.title = job.title || job.query
    const parts = local?.active('song') ? status().parts : null
    if (parts && !(parts.venv && parts.separator && parts.ffmpeg && parts.separatorModel)) {
      current.stage = '使用本地脚本翻唱'
      const file = await convert(song, dir, voice, pitch, {
        inputKind: 'song',
        clip: job.clip,
        maxDurationSec: Number(c.maxVoiceSec) || 120,
        acapella: job.acapella,
        autoPitch: auto,
      })
      return { file, dir, pitch, voice: voice?.id }
    }

    const key = createHash('md5')
      .update(
        [
          'v3',
          job.songKey || song,
          local?.active('song') ? 'local:' + (voice?.id || '') : voice.id,
          auto ? `auto:${c.selfVoice === 'male' ? 'male' : 'female'}` : pitch,
          ...clipCacheParts(job.clip, c),
          ...(job.acapella ? ['acapella'] : []),
        ].join('|'),
      )
      .digest('hex')
      .slice(0, 16)
    const cached = join(work(), 'cache', key + '.mp3')
    if (existsSync(cached)) {
      log.info(`翻唱：「${job.title}」做过了，直接用缓存`)

      try {
        const meta = JSON.parse(readFileSync(cached + '.json', 'utf8'))
        if (Number.isFinite(meta.pitch)) pitch = meta.pitch
      } catch (error) {}
      return { file: cached, voice: voice?.id, pitch, dir }
    }
    current.stage = '截取要唱的那一段'
    const part = await cutFirst(song, dir, job.clip)
    current.stage = '分离人声和伴奏'
    const { vocals, inst } = await separate(part.file, dir)

    const vol = await meanVolume(vocals)
    if (vol < VOCAL_MIN_DB) {
      log.info(`翻唱：「${job.title}」几乎没有人声（${vol.toFixed(0)} dB），像是纯音乐`)
      if (!c.keepWork)
        try {
          rmSync(dir, { recursive: true, force: true })
        } catch (error) {}
      if (job.clip)
        throw new SongClipError('这段没有检测到人声，可能是前奏或间奏；请换个开始位置或增加时长。')

      if (!job.file && !part.cut) markNoVocals(job.songKey)
      if (job.file || job.songId) throw new Error('这首没有人声（像是纯音乐或伴奏版），换一首吧')
      job.skip = [...(job.skip || []), job.songKey]
      if (job.skip.length >= 3)
        throw new Error(`搜到的几版「${job.query}」都没有人声，换个说法试试（比如带上歌手名）`)
      current.stage = '换一版重下'
      return renderSong(job, current)
    }
    if (auto) {
      current.stage = '听原唱定变调'
      const f0 = await probeF0(vocals)
      const shift = autoShift(f0, c.selfVoice === 'male' ? 'male' : 'female')
      if (shift !== null) pitch = shift
      log.info(
        `翻唱：原唱人声中位音高 ${f0 ? Math.round(f0) + ' Hz（' + (voiceKind(f0) === 'male' ? '男声' : '女声') + '）' : '测不出来'}，变调 ${pitch > 0 ? '+' : ''}${pitch}`,
      )
    }
    current.stage = '换成她的声音'
    const converted = await convert(vocals, dir, voice, pitch)
    current.stage = '混音'
    const mixed = await mix(converted, job.acapella ? null : inst, dir)
    const out = part.cut ? await fade(mixed, dir, part.length) : mixed
    mkdirSync(join(work(), 'cache'), { recursive: true })
    copyFileSync(out, cached)
    try {
      writeFileSync(cached + '.json', JSON.stringify({ pitch, auto }))
    } catch (error) {}
    pruneCache(join(work(), 'cache'), 40)
    return { file: cached, voice: voice?.id, pitch, dir }
  }

  return { renderSong, convertSpeech }
}
