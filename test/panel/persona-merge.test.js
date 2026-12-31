import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { findBrowser } from '../../src/core/runtime/browser.ts'
import { baseOptions, MERGE_ENTRY, wrapMerge } from '../../scripts/client-options.mjs'

test('人格对比在弹窗动画和窄屏换行后对齐，远端差异可逐段合并到本地', async t => {
  const executablePath = findBrowser()
  if (!executablePath) return t.skip('需要本地 Chrome 或 Edge')
  const { launch } = await import('puppeteer-core')
  const browser = await launch({ executablePath, headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const output = await build({ ...baseOptions, entryPoints: [MERGE_ENTRY] })
  const css = await readFile(new URL('../../client/tabs/system/persona-compare.css', import.meta.url), 'utf8')
  await page.setContent(`<main class="ab-root"><div class="ab-persona-compare" style="container:ui-dlg / inline-size">
    <div class="ui-dlg__panel"><div class="pc-editor" style="height:380px"></div></div>
  </div></main>`)
  await page.addStyleTag({ content: css })
  await page.evaluate(async source => {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    const { openMerge } = await import(url)
    URL.revokeObjectURL(url)
    const common = Array.from({ length: 160 }, (_, i) => '共同正文 ' + i).join('\n')
    const local = '\ufeff# 海风\n沿海旅行\n' + common + '\n旧签名'
    window.market = local.replace('沿海旅行', '这段话会在手机上换行，一起去海边看看新修好的灯塔吧。').replace('旧签名', '新签名')
    const opening = document.querySelector('.ui-dlg__panel').animate(
      [{ transform: 'scale(.6)' }, { transform: 'none' }], { duration: 240 })
    window.editor = openMerge(document.querySelector('.pc-editor'), local.replaceAll('\n', '\r\n'), market,
      next => { window.summary = next })
    await opening.finished
  }, wrapMerge(output.outputFiles[0].text))
  const aligned = () => page.waitForFunction(() => {
    const [left, right] = [...document.querySelectorAll('.cm-content')].map(el =>
      [...el.querySelectorAll('.cm-line')].find(line => line.textContent === '共同正文 0')?.getBoundingClientRect().top)
    return Math.abs(left - right) <= 1.25
  })
  await aligned()
  assert.equal(await page.$eval('.cm-merge-b .cm-content', el => el.contentEditable), 'false')
  assert.equal(await page.evaluate(() => summary.chunks), 2)
  await page.setViewport({ width: 375, height: 800 })
  await aligned()
  await page.focus('.cm-merge-revert button')
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => summary.chunks), 1)
  assert.ok(await page.evaluate(() => summary.dirty && editor.read().startsWith('\ufeff# 海风\r\n这段话')))
  await page.evaluate(() => editor.jump(true))
  await page.waitForFunction(() => document.querySelector('.cm-mergeView').scrollTop > 1000 &&
    document.querySelector('.cm-merge-revert button'))
  await page.click('.cm-merge-revert button')
  assert.ok(await page.evaluate(() => summary.chunks === 0 && editor.read() === market))
  assert.ok(await page.evaluate(() => {
    editor.accept(market)
    editor.destroy()
    return !summary.dirty && !document.querySelector('.cm-mergeView')
  }))
  assert.deepEqual(errors, [])
})
