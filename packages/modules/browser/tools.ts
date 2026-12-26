import { createHash } from 'node:crypto'
import type { Browser, Page } from 'puppeteer-core'
import {
  bool,
  defineTool,
  int,
  str,
  type ToolContentBlock,
  type ToolDefinition,
} from '../../../src/tools/index.ts'
import { imageToolBlock } from '../../../src/core/message/media/img.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { validateHttpUrl, captureSnapshot, formatSnapshot, resolveLocator } from './snapshot.ts'
import { createSearch } from './search.ts'

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export const BROWSER_BASE_TOOL_NAMES = [
  'browser_open',
  'browser_screenshot',
  'browser_click',
  'browser_type',
  'browser_scroll',
  'browser_wait',
  'browser_back',
  'browser_close',
] as const

export const BROWSER_SEARCH_TOOL_NAMES = [
  'browser_search_bing',
  'browser_search_google',
  'browser_search_moegirl',
] as const

export interface BrowserLauncher {
  launch(options?: Record<string, unknown>): Promise<Browser>
  touch?(page: Page): void
}

interface SessionEntry {
  visible: boolean
  browser: Browser
  page: Page
}

const viewport = { width: 1280, height: 800, deviceScaleFactor: 1 }

export function createBrowserTools(ctx: PluginContext, service: BrowserLauncher) {
  const sessions = new Map<string, SessionEntry>()

  async function closeSession(key: string) {
    const entry = sessions.get(key)
    if (!entry) return
    sessions.delete(key)
    try {
      if (!entry.page.isClosed()) await entry.page.close()
    } catch {}
    try {
      if (entry.browser.connected) await entry.browser.close()
    } catch {}
  }

  async function ensurePage(key: string, visible = false): Promise<Page> {
    const existing = sessions.get(key)
    if (
      existing &&
      (!visible || existing.visible) &&
      existing.browser.connected &&
      !existing.page.isClosed()
    ) {
      service.touch?.(existing.page)
      return existing.page
    }
    if (existing) await closeSession(key)
    const browser = await service.launch({
      headless: !visible,
      ...(key.startsWith('profile:')
        ? { userDataDir: ctx.dataDir('profiles', createHash('sha256').update(key).digest('hex')) }
        : {}),
      args: ['--lang=zh-CN'],
    })
    const page = (await browser.pages())[0] || (await browser.newPage())
    await page.setViewport(viewport)
    await page.setUserAgent(DEFAULT_UA)
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' })
    page.once('close', () => {
      if (sessions.get(key)?.page === page) {
        sessions.delete(key)
        void browser.close().catch(() => {})
      }
    })
    browser.once('disconnected', () => {
      if (sessions.get(key)?.browser === browser) sessions.delete(key)
    })
    sessions.set(key, { browser, page, visible })
    service.touch?.(page)
    return page
  }

  async function openAndSnapshot(key: string, url: string, waitMs = 900, visible = false) {
    const page = await ensurePage(key, visible)
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 })
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 5000)))
    service.touch?.(page)
    return { page, snapshot: await captureSnapshot(page) }
  }

  const runSearch = createSearch(ensurePage, service)

  function buildForSession(sessionKey: string, profile = ''): ToolDefinition[] {
    const key = profile ? 'profile:' + profile : 'session:' + (sessionKey || 'default')
    const baseTools: ToolDefinition[] = [
      defineTool({
        name: 'browser_open',
        summary: '打开网页并查看正文和可操作元素',
        description: '打开网址，返回标题、正文摘要及可交互元素 ref 列表。',
        properties: {
          url: str('http/https 网址'),
          ...(profile
            ? {
                visible: bool(
                  '需要主人自行登录或人机验证时开启可见窗口，等待主人完成后再用 actions=wait 查看页面。不要索取密码或验证码。',
                ),
              }
            : {}),
          waitMs: int('额外等待渲染毫秒数（默认 900，最大 5000）'),
        },
        required: ['url'],
        slow: '正在打开网页看一下…',
        execute: async ({ url, waitMs, visible }) => {
          const href = validateHttpUrl(String(url || ''))
          const { snapshot } = await openAndSnapshot(
            key,
            href,
            Math.min(5000, Math.max(0, Number(waitMs ?? 900) || 0)),
            Boolean(profile && visible === true),
          )
          return {
            ok: true,
            url: snapshot.url,
            title: snapshot.title,
            elementsCount: snapshot.elements.length,
            message: formatSnapshot(snapshot),
          }
        },
      }),
      defineTool({
        name: 'browser_screenshot',
        summary: '截取当前网页图片',
        description: '截取当前浏览器页面画面并返回图片。',
        properties: {
          fullPage: bool('是否截整页（默认 false）'),
        },
        render: (_args, value) => {
          const val = (value ?? {}) as {
            ok?: boolean
            message?: string
            image?: Record<string, unknown>
          }
          const blocks: ToolContentBlock[] = [
            {
              type: 'text',
              text:
                val.ok === false
                  ? '✗ ' + (val.message || '截图失败')
                  : val.message || '✓ 已截取页面画面',
            },
          ]
          if (val.image && val.image.attachment) blocks.push({ ...val.image, type: 'image' })
          return blocks
        },
        execute: async ({ fullPage }) => {
          const entry = sessions.get(key)
          if (!entry || entry.page.isClosed())
            return {
              ok: false,
              message: '当前没有打开的浏览器页面，请先用 actions=open 打开网页。',
            }
          service.touch?.(entry.page)
          const buf = Buffer.from(
            await entry.page.screenshot({ type: 'jpeg', quality: 75, fullPage: Boolean(fullPage) }),
          )
          const img = ctx.harness
            ? await imageToolBlock(ctx.harness, buf, {
                maxSide: viewport.width,
                ffmpegPath: ctx.root.config.local?.ffmpegPath,
              })
            : null
          const title = await entry.page.title().catch(() => '')
          return {
            ok: true,
            url: entry.page.url(),
            title,
            bytes: buf.length,
            ...(img ? { image: img } : {}),
            message: `已截取当前页面「${title || entry.page.url()}」（${Math.round(buf.length / 1024)} KB）`,
          }
        },
      }),
      defineTool({
        name: 'browser_click',
        summary: '点击网页元素',
        description: '点击页面元素（优先 ref，也支持 selector）并返回快照。',
        properties: {
          ref: int('元素 ref 编号'),
          selector: str('CSS 选择器（无 ref 时用）'),
        },
        execute: async (args) => {
          const entry = sessions.get(key)
          if (!entry || entry.page.isClosed())
            return { ok: false, message: '当前没有打开的浏览器页面。' }
          const locator = resolveLocator(args)
          const el = await entry.page.$(locator)
          if (!el) return { ok: false, message: `未找到目标元素：${locator}` }
          await Promise.all([
            el.click(),
            entry.page
              .waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 4_000 })
              .catch(() => {}),
          ])
          await new Promise((resolve) => setTimeout(resolve, 600))
          service.touch?.(entry.page)
          const snapshot = await captureSnapshot(entry.page)
          return {
            ok: true,
            url: snapshot.url,
            title: snapshot.title,
            message: formatSnapshot(snapshot),
          }
        },
      }),
      defineTool({
        name: 'browser_type',
        summary: '在网页输入文字或回车',
        description: '在输入框输入文本并可选回车提交，返回快照。',
        properties: {
          ref: int('输入框 ref 编号'),
          selector: str('CSS 选择器（无 ref 时用）'),
          text: str('输入文本'),
          submit: bool('是否按回车提交（默认 false）'),
        },
        required: ['text'],
        execute: async (args) => {
          const entry = sessions.get(key)
          if (!entry || entry.page.isClosed())
            return { ok: false, message: '当前没有打开的浏览器页面。' }
          const locator = resolveLocator(args)
          const el = await entry.page.$(locator)
          if (!el) return { ok: false, message: `未找到目标输入框：${locator}` }
          await el.click({ clickCount: 3 })
          await entry.page.keyboard.press('Backspace')
          await el.type(String(args.text || ''), { delay: 20 })
          if (args.submit) {
            await Promise.all([
              entry.page.keyboard.press('Enter'),
              entry.page
                .waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 6_000 })
                .catch(() => {}),
            ])
          }
          await new Promise((resolve) => setTimeout(resolve, 600))
          service.touch?.(entry.page)
          const snapshot = await captureSnapshot(entry.page)
          return {
            ok: true,
            url: snapshot.url,
            title: snapshot.title,
            message: formatSnapshot(snapshot),
          }
        },
      }),
      defineTool({
        name: 'browser_scroll',
        summary: '滚动网页',
        description: '滚动页面并返回新区域快照。',
        properties: {
          direction: {
            type: 'string',
            enum: ['down', 'up', 'top', 'bottom'],
            description: '滚动方向',
          },
          amount: int('滚动像素（默认 640）'),
        },
        execute: async ({ direction = 'down', amount = 640 }) => {
          const entry = sessions.get(key)
          if (!entry || entry.page.isClosed())
            return { ok: false, message: '当前没有打开的浏览器页面。' }
          const px = Math.max(100, Math.min(4000, Number(amount) || 640))
          await entry.page.evaluate(
            (dir: string, step: number) => {
              const win = (globalThis as any).window
              const doc = (globalThis as any).document
              if (dir === 'top') win.scrollTo(0, 0)
              else if (dir === 'bottom') win.scrollTo(0, doc.documentElement.scrollHeight)
              else if (dir === 'up') win.scrollBy(0, -step)
              else win.scrollBy(0, step)
            },
            String(direction),
            px,
          )
          await new Promise((resolve) => setTimeout(resolve, 350))
          service.touch?.(entry.page)
          const snapshot = await captureSnapshot(entry.page)
          return {
            ok: true,
            url: snapshot.url,
            title: snapshot.title,
            message: formatSnapshot(snapshot),
          }
        },
      }),
      defineTool({
        name: 'browser_wait',
        summary: '等待网页加载或元素出现',
        description: '等待毫秒数或选择器出现并返回快照。',
        properties: {
          ms: int('毫秒数（500~10000，默认 1500）'),
          selector: str('可选：等待出现的 CSS 选择器'),
        },
        execute: async ({ ms = 1500, selector }) => {
          const entry = sessions.get(key)
          if (!entry || entry.page.isClosed())
            return { ok: false, message: '当前没有打开的浏览器页面。' }
          const timeout = Math.max(500, Math.min(10_000, Number(ms) || 1500))
          if (selector)
            await entry.page.waitForSelector(String(selector), { timeout }).catch(() => {})
          else await new Promise((resolve) => setTimeout(resolve, timeout))
          service.touch?.(entry.page)
          const snapshot = await captureSnapshot(entry.page)
          return {
            ok: true,
            url: snapshot.url,
            title: snapshot.title,
            message: formatSnapshot(snapshot),
          }
        },
      }),
      defineTool({
        name: 'browser_back',
        summary: '返回上一页',
        description: '页面后退并返回上一页快照。',
        execute: async () => {
          const entry = sessions.get(key)
          if (!entry || entry.page.isClosed())
            return { ok: false, message: '当前没有打开的浏览器页面。' }
          await entry.page
            .goBack({ waitUntil: 'domcontentloaded', timeout: 10_000 })
            .catch(() => {})
          await new Promise((resolve) => setTimeout(resolve, 400))
          service.touch?.(entry.page)
          const snapshot = await captureSnapshot(entry.page)
          return {
            ok: true,
            url: snapshot.url,
            title: snapshot.title,
            message: formatSnapshot(snapshot),
          }
        },
      }),
      defineTool({
        name: 'browser_close',
        summary: '关闭浏览器页面',
        description: '关闭当前浏览器页面释放资源。',
        execute: async () => {
          await closeSession(key)
          return { ok: true, message: '已关闭当前浏览器页面。' }
        },
      }),
    ]

    if (ctx.root.config.browser?.enableSearchTools !== false) {
      baseTools.push(
        defineTool({
          name: 'browser_search_bing',
          summary: '用必应搜索网页',
          description: '用必应（cn.bing.com）搜索并返回结果与页面快照。',
          properties: { query: str('搜索关键词') },
          required: ['query'],

          execute: async ({ query }) => runSearch(key, 'bing', String(query || '')),
        }),
        defineTool({
          name: 'browser_search_google',
          summary: '用谷歌搜索网页',
          description: '用谷歌（google.com）搜索并返回结果与页面快照。',
          properties: { query: str('搜索关键词') },
          required: ['query'],

          execute: async ({ query }) => runSearch(key, 'google', String(query || '')),
        }),
        defineTool({
          name: 'browser_search_moegirl',
          summary: '搜索萌娘百科',
          description: '在萌娘百科（zh.moegirl.org.cn）搜索或阅读词条。',
          properties: { query: str('二次元/ACG/热梗关键词') },
          required: ['query'],

          execute: async ({ query }) => runSearch(key, 'moegirl', String(query || '')),
        }),
      )
    }

    return baseTools
  }

  return {
    buildForSession,
    operations(scope: string) {
      if (!scope?.trim()) throw new Error('需要唯一的插件和账号标识')
      const tag = 'plugin:' + scope
      const list = buildForSession('', tag)
      const run = (op: string, args: Record<string, any> = {}) =>
        list.find((item) => item.name === 'aura-tool-browser_' + op)!.execute(args)
      return {
        open: (url: string, visible = false) => run('open', { url, visible }),
        click: (ref: number) => run('click', { ref }),
        type: (ref: number, text: string, submit = false) => run('type', { ref, text, submit }),
        scroll: (direction: string, amount = 640) => run('scroll', { direction, amount }),
        screenshot: () => run('screenshot'),
        snapshot: async () => {
          const entry = sessions.get('profile:' + tag)
          if (!entry || entry.page.isClosed()) throw new Error('请先打开页面')
          service.touch?.(entry.page)
          return captureSnapshot(entry.page)
        },
        close: () => closeSession('profile:' + tag),
      }
    },
    declaredNames() {
      return ctx.root.config.browser?.enableSearchTools !== false
        ? [...BROWSER_BASE_TOOL_NAMES, ...BROWSER_SEARCH_TOOL_NAMES]
        : [...BROWSER_BASE_TOOL_NAMES]
    },
    runSearch,
    async disposeAll() {
      await Promise.allSettled([...sessions.keys()].map(closeSession))
    },
  }
}
