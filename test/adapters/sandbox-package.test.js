import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bundleAdapters } from '../../scripts/bundle-adapters.mjs'
import { startAdapter } from '../../src/core/bot/adapter/contract.ts'
import { BotRegistry } from '../../src/core/bot/instance/registry.ts'
import { hostPage } from '../../src/core/module/context/page.ts'
import { schemaDefaults } from '../../src/core/config/shape/schema.ts'
import { findBrowser } from '../../src/core/runtime/browser.ts'
import { cleanupDir } from '../helpers/cleanup.js'
import { testDatabase } from '../helpers/database.js'

const root = fileURLToPath(new URL('../../', import.meta.url))

test('沙盒适配器产物可独立加载页面、收发消息并回放附件', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'aurabot-sandbox-package-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(scratch, 'data')
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(scratch)
  })
  await bundleAdapters(root, scratch)
  const packaged = join(scratch, '@aurabot-plugin/adapter-sandbox')
  const manifest = JSON.parse(await readFile(join(packaged, 'package.json'), 'utf8'))
  assert.equal(manifest.aurabot.kind, 'adapter')
  const targets = [
    ['源码', join(root, 'packages/adapters/sandbox/index.ts')],
    ['独立包', join(packaged, manifest.main)],
  ]
  if (process.env.AURABOT_TEST_BUILT_SANDBOX)
    targets.push(['宿主编译产物', join(root, 'lib/packages/adapters/sandbox/index.js')])
  for (const [label, entry] of targets)
    await t.test(label, async (t) => {
      const plugin = await import(pathToFileURL(entry))
      const registry = new BotRegistry()
      const abort = new AbortController()
      const permissions = {
        accepts: () => true,
        read: (_, actor) => (actor.userId === 'admin' ? 5 : 1),
      }
      const commands = (session) =>
        session.authority === 5 ? [{ name: 'manage' }] : [{ name: 'help' }]
      let pageInfo, handle, status
      const errors = []
      const ctx = {
        instanceId: 'adapter-sandbox',
        logger: {
          info() {},
          warn(...args) {
            errors.push(args.join(' '))
          },
        },
        commands,
        services: { get: (name) => (name === 'session-authority' ? permissions : undefined) },
        database: await testDatabase(t),
        dataDir: (...parts) => join(scratch, 'data', ...parts),
        page: (spec) =>
          hostPage(spec, abort.signal, (info, close) => {
            pageInfo = info
            return close
          }),
        server: {
          get(path, callback) {
            if (path === '/sandbox/status') status = callback
          },
        },
        async adapter(spec, config) {
          handle = await startAdapter(registry, spec, config, {
            platform: 'sandbox',
            signal: abort.signal,
            log() {},
            emitMessage(event) {
              if (event.content !== 'group' && event.content !== 'private') return
              const body = '**原文**<sandbox:markdown>**' + event.type + '**</sandbox:markdown>'
              const sending =
                event.type === 'private'
                  ? handle.bot.sendPrivateMessage(event.userId, body)
                  : handle.bot.sendMessage(event.channelId, body)
              sending.catch((error) => errors.push(error.message))
            },
          })
          return handle
        },
      }
      const instance = plugin.apply(ctx, { ...schemaDefaults(plugin.Config), autoConnect: true })
      t.after(async () => {
        await instance.dispose()
        abort.abort()
      })
      await instance.ready
      assert.equal(status().connected, true, status().error || errors.join('\n'))
      assert.equal(pageInfo.path, '/sandbox')
      assert.equal(pageInfo.localOnly, true)
      const url = pageInfo.url
      for (const [path, pattern] of [
        ['/', /聊天沙盒/],
        ['/chat.css', /--acc-soft:/],
        ...(label === '源码'
          ? [
              ['/chat.js', /chat-input\.ts/],
              ['/chat-input.ts', /microphoneButton/],
              ['/chat-message.ts', /chat-view\.ts/],
              ['/chat-view.ts', /revealLatest/],
            ]
          : [['/chat.js', /microphoneButton/]]),
        ['/markdown-it.js', /markdown-it/],
        ['/microphone-worklet.mjs', /registerProcessor/],
      ]) {
        const response = await fetch(new URL(path, url))
        assert.equal(response.status, 200, path)
        assert.match(await response.text(), pattern)
      }

      await t.test('Chromium 真实页面、模拟麦克风和历史回放', async (t) => {
        const executablePath = findBrowser()
        if (!executablePath) return t.skip('需要本地 Chrome 或 Edge')
        const { launch } = await import('puppeteer-core')
        const browser = await launch({
          executablePath,
          headless: true,
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
          ],
        })
        t.after(() => browser.close())
        const page = await browser.newPage()
        page.setDefaultTimeout(8000)
        page.setDefaultNavigationTimeout(30000)
        page.on('pageerror', (error) => errors.push(error.message))

        const navigation = { waitUntil: 'domcontentloaded' }
        await page.goto(url, navigation)
        const online = () => page.waitForSelector('#status[data-connected="true"]')
        await online()
        const send = async (text) => {
          await page.type('#text', text)
          await page.click('#send button[type=submit]')
        }
        const checkReply = async (kind) => {
          await page.waitForFunction(
            (kind) =>
              [...document.querySelectorAll('#log .bubble strong')].some(
                (el) => el.textContent === kind,
              ),
            {},
            kind,
          )
          const content = await page.$$eval('#log .bubble', (bubbles) =>
            bubbles.map((el) => el.textContent),
          )
          assert.ok(
            content.some((text) => text.trim() === '**原文**' + kind),
            JSON.stringify(content),
          )
        }
        await send('group')
        await checkReply('group')
        for (let i = 0; i < 100; i++) await handle.bot.sendMessage('sandbox-1', '历史消息 ' + i)
        await page.reload(navigation)
        await page.waitForSelector('#earlier:not([hidden])')
        assert.equal(await page.$('#log .bubble strong'), null)
        await page.click('#earlier')
        await checkReply('group')
        await page.type('#text', '/')
        await page.waitForFunction(
          () => document.querySelector('#suggestions button')?.textContent === '/manage',
        )
        await page.click('#add-user')
        await page.waitForFunction(() => {
          const active = document.querySelector('#conversations .friend-body[aria-current=true]')?.value
          return active && active !== 'admin'
        })
        await online()
        await page.type('#text', '/')
        await page.waitForFunction(
          () => document.querySelector('#suggestions button')?.textContent === '/help',
        )
        await page.focus('#text')
        await page.keyboard.press('Backspace')
        await send('private')
        await checkReply('private')
        await page.click('#record')
        await page.waitForSelector('#record[aria-pressed="true"]')

        await new Promise((resolve) => setTimeout(resolve, 420))
        await page.click('#record')
        await page.waitForFunction(() =>
          document.querySelector('#attachments')?.textContent.includes('录音.wav'),
        )
        await page.click('#send button[type=submit]')
        await page.waitForSelector('#log .ab-player audio')
        const player = '#log .ab-player'
        assert.equal(await page.$eval(player + ' audio', el => el.controls), false)
        await page.click(player + ' .ab-player-toggle')
        await page.waitForFunction(() => document.querySelector('#log .ab-player audio')?.duration > 0)
        assert.equal(await page.$eval(player + ' .ab-player-track input', el => el.disabled), false)
        await page.click(player + ' .ab-player-rate')
        assert.equal(await page.$eval(player + ' audio', el => el.playbackRate), 1.25)
        await page.$eval(player + ' audio', el => el.dispatchEvent(new Event('error')))
        await page.waitForFunction(() => document.querySelector('#log')?.textContent.includes('无法预览 · 打开附件'))
        const image = fileURLToPath(new URL('../../data/assets/dafeiyu.jpg', import.meta.url))
        await (await page.$('#files')).uploadFile(image)
        await page.waitForSelector('#attachments img')
        await page.click('#send button[type=submit]')
        const loadedImage = () =>
          page.waitForFunction(() =>
            [...document.querySelectorAll('#log img')].some((img) => img.naturalWidth > 0),
          )
        await loadedImage()
        await page.click('#log img')
        await page.waitForFunction(() => document.querySelector('dialog.ab-original[open] img')?.naturalWidth > 0)
        await page.keyboard.press('Escape')
        await page.waitForSelector('dialog.ab-original', { hidden: true })
        await page.reload(navigation)
        await online()
        await checkReply('private')
        await loadedImage()
        await page.waitForSelector('#log .ab-player audio')
        assert.deepEqual(errors, [])
      })
    })
})
