import { registerClipsTests } from './song-clips.cases.js'
import { registerProvidersTests } from './song-providers.cases.js'
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'

let studio
let netease
let parseSingRequest
let normalize

before(async () => {
  process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'aurabot-song-'))
  studio = await import('../../packages/modules/song/studio/index.ts')
  netease = await import('../../packages/modules/song/source/netease.ts')
  ;({ parseSingRequest } = await import('../../packages/modules/song/audio/command.ts'))
  ;({ normalize } = await import('../../src/core/config/index.ts'))
})

function pcmOf(sections, sampleRate = 200) {
  const totalSec = sections.reduce((sum, s) => sum + s.sec, 0)
  const buf = Buffer.alloc(totalSec * sampleRate * 2)
  let index = 0
  for (const section of sections) {
    const n = Math.round(section.sec * sampleRate)
    for (let i = 0; i < n; i++) {
      const amp = typeof section.amp === 'function' ? section.amp(i / sampleRate) : section.amp
      const v = Math.round((i % 2 ? amp : -amp) * 32767)
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, v)), (index + i) * 2)
    }
    index += n
  }
  return buf
}

registerClipsTests({ pcmOf }, {
  get studio() { return studio },
  get netease() { return netease },
  get normalize() { return normalize }
})

function makeShim(root, body) {
  const dir = join(root, 'env', 'Scripts')
  mkdirSync(dir, { recursive: true })
  const shim = join(dir, 'python.exe')
  writeFileSync(shim, body)
  chmodSync(shim, 0o755)
  return shim
}

test('翻唱从服务分别读取宿主、虚拟环境、人声分离包和 FFmpeg 状态', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rvc-'))
  t.after(() => cleanupDir(root))
  const config = normalize({ song: { enabled: true, root } })
  const paths = studio.pathsOf(root)
  const host = { path: 'host-python', version: '3.13.0', modules: {} }
  let env = null
  const python = {
    detect(options) {
      if (!options?.executable) return host
      assert.equal(options.executable, paths.python)
      assert.deepEqual(options.modules, ['audio_separator'])
      return env
    },
  }
  let ffmpeg = null
  const s = studio.createSongStudio({
    getConfig: () => config,
    python: () => python,
    ffmpeg: () => ffmpeg,
  })
  assert.equal(s.status().parts.python, true)
  assert.equal(s.status().parts.venv, false)
  assert.match(s.install().message, /FFmpeg/)
  ffmpeg = { path: () => 'shared-ffmpeg' }
  env = { version: '3.12.8', modules: { audio_separator: true } }
  assert.equal(s.status().parts.ffmpeg, true)
  assert.equal(s.status().parts.venv, true)
  assert.equal(s.status().parts.separator, false)
  mkdirSync(dirname(paths.separatorExe), { recursive: true })
  writeFileSync(paths.separatorExe, 'fixture')
  assert.equal(s.status().parts.separator, true)
  env.version = '3.11.9'
  assert.equal(s.status().parts.venv, false)
})

test('安装翻唱环境时卸载，立即停止下载进度并可重新安装', { timeout: 5000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-song-progress-'))
  t.after(() => cleanupDir(root))
  const config = normalize({ song: { root, pypiMirror: 'off' } })
  const active = new Map()
  for (const abort of [true, false]) {
    const preparing = Promise.withResolvers()
    const finish = Promise.withResolvers()
    const failed = Promise.withResolvers()
    const service = studio.createSongStudio({
      getConfig: () => config,
      log: { info() {}, warn: () => failed.resolve() },
      timers: {
        setInterval(fn, ms) {
          active.set(fn, ms)
          return () => active.delete(fn)
        },
      },
      python: () => ({
        ensureUv: async () => 'uv',
        detect: () => null,
        async prepare() {
          preparing.resolve()
          await finish.promise
          throw Error('模拟下载中断')
        },
      }),
      ffmpeg: () => ({ path: () => 'ffmpeg' }),
    })
    t.after(() => service.dispose())
    assert.equal(service.install().ok, true)
    await preparing.promise
    assert.deepEqual([...active.values()], [4000])
    if (abort) {
      service.dispose()
      assert.equal(active.size, 0, '无需等下载返回')
    }
    finish.resolve()
    await failed.promise
    assert.equal(active.size, 0)
  }
})

test(
  'Linux 一键安装委托 Python 服务并复用共享 FFmpeg，保留旧环境文件',
  { timeout: 5000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'aurabot-song-linux-'))
    t.after(() => cleanupDir(root))
    const oldPython = makeShim(root, '#!/bin/sh\nexit 127\n')
    const p = studio.pathsOf(root, { platform: 'linux', allowLegacy: false })
    assert.equal(studio.pathsOf(root, { platform: 'linux' }).python, oldPython)
    assert.equal(p.python, join(root, 'env', 'bin', 'python'))
    assert.equal(p.separatorExe, join(root, 'env', 'bin', 'audio-separator'))
    assert.equal(studio.checkRoot('/srv/aurabot/rvc', 'linux').ok, true)
    assert.equal(studio.checkRoot('C:\\Aurabot\\rvc', 'linux').ok, false)

    const separatorModel = Object.keys(studio.SEPARATOR_FILES)[0]
    const config = normalize({ song: { root, pypiMirror: 'off', separatorModel } })
    const zip = join(root, 'downloads', 'applio.zip')
    const uv = join(root, 'bin', 'uv')
    const ffmpegSource = join(root, 'ffmpeg-source')
    const localFiles = [
      zip,
      uv,
      ffmpegSource,
      join(p.separatorModels, 'download_checks.json'),
      ...studio.SEPARATOR_FILES[separatorModel].map(([name]) => join(p.separatorModels, name)),
    ]
    for (const file of localFiles) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, file === zip ? 'PK' : 'fixture')
    }
    const commands = []
    let finish
    const finished = new Promise((resolve) => {
      finish = resolve
    })
    const s = studio.createSongStudio({
      platform: 'linux',
      python: () => ({
        detect: () => null,
        async ensureUv({ executable }) {
          assert.equal(executable, uv)
          return uv
        },
        async prepare(dir, options) {
          assert.equal(dir, join(root, 'env'))
          assert.equal(options.version, '3.12')
          assert.equal(options.uv, uv)
          mkdirSync(dirname(p.python), { recursive: true })
          writeFileSync(p.python, 'fixture')
          return p.python
        },
      }),
      ffmpeg: () => ({ path: () => ffmpegSource }),
      getConfig: () => config,
      log: {
        info: (message) => {
          if (message === '翻唱环境装好了') finish()
        },
        warn: (message, error) => finish(error || message),
      },
      runInstallCommand: async (command, args) => {
        commands.push([command, args])
        if (args[1] === 'zipfile') {
          const unpacked = join(args.at(-1), 'Applio-unpacked')
          for (const relative of [
            'core.py',
            'requirements-engine.txt',
            'rvc/models/predictors/rmvpe.pt',
            'rvc/models/embedders/contentvec/config.json',
            'rvc/models/embedders/contentvec/pytorch_model.bin',
          ]) {
            const file = join(unpacked, relative)
            mkdirSync(dirname(file), { recursive: true })
            writeFileSync(file, 'fixture')
          }
        }
        return ''
      },
    })
    s.install()
    assert.equal(await finished, undefined)
    assert.equal(s.status().install.ok, true)
    assert.deepEqual(
      commands.map(([command, args]) => [command, args[0]]),
      [
        [p.python, '-m'],
        [uv, 'pip'],
      ],
    )
    assert.ok(commands[1][1].includes('audio-separator[cpu]'))
    assert.ok(existsSync(oldPython))
    assert.equal(existsSync(join(root, 'bin', 'ffmpeg')), false)
  },
)

test('/sing：歌名和变调', () => {
  assert.deepEqual(parseSingRequest('小幸运 田馥甄 +12'), { song: '小幸运 田馥甄', pitch: 12 })
  assert.deepEqual(parseSingRequest('晴天'), { song: '晴天', pitch: undefined })
  assert.ok(!parseSingRequest('').song)
})

async function makeZip(entries) {
  const { deflateRawSync, crc32 } = await import('node:zlib')
  const locals = []
  const centrals = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.isBuffer(e.name) ? e.name : Buffer.from(e.name, 'utf8')
    const flags = Buffer.isBuffer(e.name) ? 0 : 0x800
    const data = deflateRawSync(e.data)
    const crc = crc32(e.data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(flags, 6)
    lh.writeUInt16LE(8, 8)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(data.length, 18)
    lh.writeUInt32LE(e.data.length, 22)
    lh.writeUInt16LE(name.length, 26)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(flags, 8)
    ch.writeUInt16LE(8, 10)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(data.length, 20)
    ch.writeUInt32LE(e.data.length, 24)
    ch.writeUInt16LE(name.length, 28)
    ch.writeUInt32LE(offset, 42)
    locals.push(lh, name, data)
    centrals.push(ch, name)
    offset += 30 + name.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}
const fakePth = (n = 2) => Buffer.concat([Buffer.from('PK'), Buffer.alloc(n * 1024 * 1024, 7)])

registerProvidersTests({ makeZip, fakePth }, {
  get studio() { return studio },
  get normalize() { return normalize }
})
