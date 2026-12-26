import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function registerClipsTests({ pcmOf }, fixture) {
  test('截一段：歌比上限长就从副歌附近截，短歌整首', () => {
    assert.deepEqual(fixture.studio.clipWindow(264, 120), { start: 79, length: 120 })
    assert.deepEqual(fixture.studio.clipWindow(264, 120, 'head'), { start: 0, length: 120 })
    assert.deepEqual(fixture.studio.clipWindow(90, 120), { start: 0, length: 90 })

    assert.deepEqual(fixture.studio.clipWindow(130, 120), { start: 10, length: 120 })
  })

  test('截一段：分析到的副歌入口优先，越界夹到歌尾，head 不受影响', () => {
    assert.deepEqual(fixture.studio.clipWindow(264, 120, 'auto', 60), { start: 60, length: 120 })
    assert.deepEqual(fixture.studio.clipWindow(264, 120, 'auto', 999), { start: 144, length: 120 })
    assert.deepEqual(
      fixture.studio.clipWindow(264, 120, 'auto', null),
      { start: 79, length: 120 },
      '分析失败回退 30%',
    )
    assert.deepEqual(fixture.studio.clipWindow(264, 120, 'head', 60), { start: 0, length: 120 })
  })

  test('副歌定位：能量找响段，重复段优先于更响的一次性桥段', () => {
    const plain = pcmOf([
      { sec: 40, amp: 0.08 },
      { sec: 20, amp: 0.12 },
      { sec: 30, amp: 0.65 },
      { sec: 20, amp: 0.12 },
      { sec: 30, amp: 0.65 },
      { sec: 20, amp: 0.08 },
    ])
    const start = fixture.studio.estimateChorusStart(plain, { sampleRate: 200, maxSec: 60 })
    assert.equal(start, 60, '应落在第一段副歌入口（前奏 40s + 主歌 20s）')

    const wave = (t) => 0.5 + 0.06 * Math.sin((t * 2 * Math.PI) / 3)
    const repeated = pcmOf([
      { sec: 30, amp: 0.08 },
      { sec: 20, amp: wave },
      { sec: 30, amp: 0.08 },
      { sec: 20, amp: wave },
      { sec: 20, amp: 0.7 },
      { sec: 30, amp: 0.08 },
    ])
    const chorus = fixture.studio.estimateChorusStart(repeated, { sampleRate: 200, maxSec: 40 })
    assert.ok(
      (chorus >= 28 && chorus <= 34) || (chorus >= 78 && chorus <= 84),
      `应落在某段副歌入口，实际 ${chorus}`,
    )

    assert.equal(
      fixture.studio.estimateChorusStart(Buffer.alloc(160 * 200 * 2), { sampleRate: 200, maxSec: 60 }),
      null,
    )
    assert.equal(fixture.studio.estimateChorusStart(plain, { sampleRate: 200, maxSec: 200 }), null)
    assert.equal(fixture.studio.estimateChorusStart(Buffer.alloc(0), { sampleRate: 200, maxSec: 60 }), null)
  })

  test('副歌定位：maxSec=120 时 15 秒副歌也能检出（minRun 上限 12 秒）', () => {
    const pcm = pcmOf([
      { sec: 40, amp: 0.08 },
      { sec: 20, amp: 0.12 },
      { sec: 15, amp: 0.65 },
      { sec: 20, amp: 0.12 },
      { sec: 15, amp: 0.65 },
      { sec: 90, amp: 0.08 },
    ])
    assert.equal(fixture.studio.estimateChorusStart(pcm, { sampleRate: 200, maxSec: 120 }), 60)
  })

  test('副歌定位：121~124 秒的歌也要进入分析，不再被 maxSec+4 挡掉', () => {
    const pcm = pcmOf([
      { sec: 1, amp: 0.08 },
      { sec: 15, amp: 0.65 },
      { sec: 106, amp: 0.08 },
    ])
    const start = fixture.studio.estimateChorusStart(pcm, { sampleRate: 200, maxSec: 120 })
    assert.ok(Number.isInteger(start), `122 秒歌应能分析，实际 ${start}`)
    assert.ok(start <= 2, `起点必须给 120 秒留够空间，实际 ${start}`)
  })

  test('cutFirst：注入假 readPcm，成功用副歌入口、失败回退 30%', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'song-cut-'))
    const song = join(dir, 'song.mp3')

    const pcm = pcmOf(
      [
        { sec: 40, amp: 0.08 },
        { sec: 20, amp: 0.12 },
        { sec: 30, amp: 0.65 },
        { sec: 20, amp: 0.12 },
        { sec: 30, amp: 0.65 },
        { sec: 124, amp: 0.08 },
      ],
      8000,
    )
    const calls = []
    const run = async (cmd, args) => {
      calls.push({ cmd, args })
    }
    const base = {
      song,
      dir,
      clip: null,
      maxSec: 120,
      clipStart: 'auto',
      probeDuration: async () => 264,
      run,
      ffmpegPath: 'ffmpeg',
      log: { info() {}, debug() {} },
    }
    const ok = await fixture.studio.cutFirstWith({ ...base, readPcm: async () => pcm })
    assert.equal(ok.cut, true)
    assert.equal(ok.length, 120)
    let args = calls.at(-1).args
    assert.equal(args[args.indexOf('-ss') + 1], '60', '应使用分析出的副歌入口 60s')

    calls.length = 0
    const fallback = await fixture.studio.cutFirstWith({
      ...base,
      readPcm: async () => {
        throw new Error('分析失败')
      },
    })
    assert.equal(fallback.cut, true)
    assert.equal(fallback.length, 120)
    args = calls.at(-1).args
    assert.equal(args[args.indexOf('-ss') + 1], '79', '分析失败回退 264s 的 30%')

    calls.length = 0
    await fixture.studio.cutFirstWith({
      ...base,
      clipStart: 'head',
      readPcm: async () => {
        throw new Error('不该被调用')
      },
    })
    args = calls.at(-1).args
    assert.equal(args[args.indexOf('-ss') + 1], '0', 'head 不分析')
  })

  test('readPcm 会消费 stderr（改动后的源码契约）', () => {
    const src = readFileSync(
      new URL('../../packages/modules/song/studio/studio.ts', import.meta.url),
      'utf8',
    )
    const start = src.indexOf('async function readPcm')
    const end = src.indexOf('async function meanVolume', start)
    assert.ok(start >= 0 && end > start)
    assert.match(src.slice(start, end), /c\.stderr\.on\('data'/)
  })

  test('挑歌：钢琴版、伴奏这类排到最后，点歌时本来就要钢琴版就不排', () => {
    const list = [
      { id: 1, name: '稻香 (钢琴版)' },
      { id: 2, name: '稻香', alias: '伴奏' },
      { id: 3, name: '稻香(治愈版)' },
      { id: 4, name: '稻香' },
    ]
    assert.deepEqual(
      fixture.studio.rankCandidates(list, '稻香').map((x) => x.id),
      [3, 4, 1, 2],
    )
    assert.deepEqual(
      fixture.studio.rankCandidates(list, '稻香 钢琴版').map((x) => x.id),
      [1, 2, 3, 4],
    )
    assert.ok(fixture.studio.VOCAL_MIN_DB < -40)
  })

  test('清唱：不带伴奏输入，翻唱照常混音', () => {
    const dry = fixture.studio.mixArgs({ vocals: 'v.wav', vol: 1, iv: 0.8, out: 'o.mp3' })
    assert.equal(dry.filter((a) => a === '-i').length, 1)
    assert.ok(!dry.join(' ').includes('amix'))
    const full = fixture.studio.mixArgs({ vocals: 'v.wav', inst: 'i.wav', vol: 1, iv: 0.8, out: 'o.mp3' })
    assert.equal(full.filter((a) => a === '-i').length, 2)
    assert.ok(full.join(' ').includes('amix'))
  })

  test('音色列表：models 目录里的 .pth，配同名 .index', () => {
    const dir = mkdtempSync(join(tmpdir(), 'voices-'))
    for (const n of ['voiceB.pth', 'voiceA.pth', 'added_IVF_voiceA.index', 'readme.txt'])
      writeFileSync(join(dir, n), 'x')
    const v = fixture.studio.listVoices(dir)
    assert.deepEqual(
      v.map((x) => x.id),
      ['voiceA', 'voiceB'],
    )
    assert.ok(v[0].index.endsWith('added_IVF_voiceA.index'))
    assert.equal(v[1].index, '')
    assert.deepEqual(fixture.studio.listVoices(join(dir, 'nope')), [])
  })

  test('网易云：weapi 加密格式、Cookie 只取 MUSIC_U', () => {
    const f = fixture.netease.weapi({ s: '小幸运' })
    assert.match(f.params, /^[A-Za-z0-9+/=]+$/)
    assert.match(f.encSecKey, /^[0-9a-f]{256}$/)
    assert.notEqual(
      fixture.netease.weapi({ s: 'x' }).encSecKey,
      fixture.netease.weapi({ s: 'x' }).encSecKey,
      '每次随机密钥',
    )
    assert.equal(fixture.netease.musicU('os=pc; MUSIC_U=abc123; __csrf=x'), 'abc123')
    assert.equal(fixture.netease.musicU('abc123'), 'abc123')
    assert.equal(fixture.netease.musicU('foo=bar'), '')
    assert.equal(fixture.netease.musicU(''), '')
  })

  test('点歌前置检查：没打开、没装好、没说歌名', () => {
    let cfg = fixture.normalize({ song: { enabled: false, root: mkdtempSync(join(tmpdir(), 'rvc-')) } })
    const s = fixture.studio.createSongStudio({
      getConfig: () => cfg,
      log: { info() {}, warn() {}, debug() {} },
      sendVoiceFile: async () => {},
    })
    assert.match(
      s.request({ song: '小幸运', chatId: 'private:1#qq/adapter-onebot' }).message,
      /还没打开/,
    )
    cfg = fixture.normalize({ song: { ...cfg.song, enabled: true } })
    const r = s.request({ song: '小幸运', chatId: 'private:1#qq/adapter-onebot' })
    assert.equal(r.ok, false)
    assert.match(r.message, /还没装好/)
    const st = s.status()
    assert.equal(st.ready, false)
    assert.equal(st.parts.python, false)
    assert.match(st.message, /导入/)
  })
}
