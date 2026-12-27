import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { previewKind } from '../../packages/adapters/sandbox/web/preview.ts'
import { buildWav } from '../../src/core/message/media/wav.ts'
import { findBrowser } from '../../src/core/runtime/browser.ts'

test('概览与沙盒对文件附件使用相同的富媒体类型判断', () => {
  assert.equal(previewKind('file', { name: '试听.WAV' }, ''), 'voice')
  assert.equal(previewKind('file', { 'mime-type': 'video/mp4; charset=binary' }, ''), 'video')
  assert.equal(previewKind('file', { mime: 'application/octet-stream' }, '/a.png'), 'image')
  assert.equal(previewKind('file', { mime: 'text/plain', title: 'a.wav' }, ''), 'file')
  assert.equal(previewKind('voice', {}, ''), 'voice')
})

test('共享播放器支持进度、静音、倍速、失败重试、互斥播放和退出清理', async t => {
  const executablePath = findBrowser()
  if (!executablePath) return t.skip('需要本地 Chrome 或 Edge')
  const { launch } = await import('puppeteer-core')
  const browser = await launch({ executablePath, headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const asset = file => readFile(new URL('../../client/core/ui/' + file, import.meta.url), 'utf8')
  await page.setContent('<main class="ab-root" style="width:230px"></main>')
  await page.addStyleTag({ content: await asset('media-player.css') })
  const source = stripTypeScriptTypes(await asset('media-playback.ts'))
  const wav = buildWav(new Int16Array(8000 * 8), 8000)
  await page.evaluate(async (source, src) => {
    const module = await import(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })))
    const host = document.querySelector('main')
    module.exclusivePlayback(host)
    window.preview = module.createMediaPlayer({ src, preload: 'metadata' })
    window.voice = module.createMediaPlayer({ src, compact: true })
    window.video = module.createMediaPlayer({ src, video: true })
    host.append(preview.root, voice.root, video.root)
    window.clean = () => module.disposeMediaPlayers(host)
  }, source, 'data:audio/wav;base64,' + wav.toString('base64'))
  await page.waitForFunction(() => preview.media.duration === 8)
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.ab-player')].every(el =>
    el.clientWidth >= el.scrollWidth && !el.querySelector('[controls]'))))
  assert.ok(await page.$('[aria-label="全屏播放"]'))
  await page.click('.ab-player-track')
  await page.click('[aria-label="静音"]')
  await page.click('.ab-player-rate')
  const state = await page.evaluate(() => [preview.media.currentTime, preview.media.muted, preview.media.playbackRate])
  assert.ok(Math.abs(state[0] - 4) < .3)
  assert.deepEqual(state.slice(1), [true, 1.25])
  await page.evaluate(() => preview.media.dispatchEvent(new Event('error')))
  await page.click('[aria-label="重新加载语音"]')
  await page.waitForSelector('.ab-player[data-playing]')
  await page.click('.ab-player-compact')
  await page.waitForFunction(() => preview.media.paused && !voice.media.paused)
  assert.ok(await page.evaluate(() => {
    clean()
    return voice.media.paused && !document.querySelector('.ab-player')
  }))
})
