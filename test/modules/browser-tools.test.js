import test from 'node:test'
import assert from 'node:assert/strict'
import { findBrowser } from '../../src/core/runtime/browser.ts'
import { createBrowserTools } from '../../packages/modules/browser/tools.ts'

test('浏览器底层操作：关闭搜索开关后 11 项操作仅保留 8 项', () => {
  const cfg = { browser: { enableSearchTools: true } }
  const ctx = { root: { config: cfg }, logger: { info() {}, warn() {}, debug() {} } }
  const svc = {
    launch: async () => {
      throw new Error('unused')
    },
  }
  const mgr = createBrowserTools(ctx, svc)
  const all = mgr.buildForSession('s1').map((t) => t.name)
  assert.equal(all.length, 11)
  assert.ok(all.every((name) => name.startsWith('aura-tool-browser_')))
  assert.ok(all.includes('aura-tool-browser_search_bing'))
  assert.ok(all.includes('aura-tool-browser_search_google'))
  assert.ok(all.includes('aura-tool-browser_search_moegirl'))

  cfg.browser.enableSearchTools = false
  const baseOnly = mgr.buildForSession('s1').map((t) => t.name)
  assert.equal(baseOnly.length, 8)
  assert.ok(!baseOnly.includes('aura-tool-browser_search_bing'))
  assert.ok(baseOnly.includes('aura-tool-browser_open'))
  assert.ok(baseOnly.includes('aura-tool-browser_screenshot'))
})

test('浏览器工具实测：调用真实 Chromium 执行必应搜索与截图工具', async (t) => {
  const executablePath = findBrowser()
  if (!executablePath) return t.skip('需要本地 Chrome 或 Edge')
  const { launch } = await import('puppeteer-core')
  const browsers = []
  const registered = []
  const ctx = {
    root: { config: { browser: { enableSearchTools: true } } },
    harness: {
      attachments: {
        admitPromptContent: async (items) =>
          items.map((item) => {
            registered.push(item)
            return {
              type: 'image',
              mediaType: item.mediaType,
              attachment: { id: 'att-' + registered.length },
            }
          }),
      },
    },
    logger: { info() {}, warn() {}, debug() {} },
  }
  const svc = {
    async launch(options = {}) {
      const b = await launch({ ...options, executablePath })
      browsers.push(b)
      return b
    },
    touch() {},
  }
  const mgr = createBrowserTools(ctx, svc)
  t.after(async () => {
    await mgr.disposeAll()
    await Promise.allSettled(browsers.map((b) => b.close()))
  })
  const tools = mgr.buildForSession('real-browser-test')
  const byName = (name) => tools.find((item) => item.name === name)

  const searchTool = byName('aura-tool-browser_search_bing')
  const res = await searchTool.execute({ query: '鸣潮下个版本更新是什么时候', limit: 5 })
  assert.equal(res.ok, true, res.message)
  assert.ok(String(res.url || '').includes('bing.com'), `应打开真实必应搜索页，实际: ${res.url}`)
  assert.ok(typeof res.message === 'string' && res.message.length > 20)

  const shotTool = byName('aura-tool-browser_screenshot')
  const shot = await shotTool.execute({ fullPage: false })
  assert.equal(shot.ok, true, shot.message)
  assert.ok(shot.bytes > 500)
  assert.ok(registered.length >= 1, '截图应注册到宿主 fileStore 供模型视觉查看')
  const rendered = shotTool.output.render({}, shot)
  assert.ok(
    Array.isArray(rendered) && rendered.some((b) => b.type === 'image'),
    '截图工具应返回 image 内容块',
  )

  const closed = await byName('aura-tool-browser_close').execute({})
  assert.equal(closed.ok, true)
})

test('browser-ops 复用打开、快照、键入、点击、滚动与截图，资料目录独立', async (t) => {
  const executablePath = findBrowser()
  if (!executablePath) return t.skip('需要本地 Chromium')
  const { createServer } = await import('node:http')
  const { launch } = await import('puppeteer-core')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { tempV2Dir } = await import('../helpers/v2-data.js')
  const root = tempV2Dir(join(tmpdir(), 'browser-test-'))
  const server = createServer((_, res) =>
    res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end(
        '<input placeholder="user"><input type="password" value="private-test"><button onclick="localStorage.name=document.querySelector(\'input\').value;document.title=localStorage.name">OK</button><div style="height:2000px"></div><script>document.title=localStorage.name||"empty"</script>',
      ),
  )
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const mgr = createBrowserTools(
    { root: { config: {} }, dataDir: (...parts) => join(root, ...parts) },
    { launch: (options) => launch({ ...options, executablePath }) },
  )
  t.after(async () => {
    await mgr.disposeAll()
    server.close()
  })
  const ops = mgr.operations('one')
  const url = 'http://127.0.0.1:' + server.address().port
  assert.equal((await ops.open(url)).title, 'empty')
  assert.doesNotMatch(JSON.stringify(await ops.snapshot()), /private-test/)
  assert.ok((await ops.type(1, 'hello')).ok)
  assert.equal((await ops.click(3)).title, 'hello')
  assert.ok((await ops.scroll('down')).ok)
  assert.ok((await ops.snapshot()).scrollY > 0)
  assert.ok((await ops.screenshot()).bytes > 100)
  await ops.close()
  assert.equal((await ops.open(url)).title, 'hello')
  assert.equal((await mgr.operations('two').open(url)).title, 'empty')
})
