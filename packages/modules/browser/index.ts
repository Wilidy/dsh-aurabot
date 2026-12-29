import { hasFullAccess } from '../../../src/core/config/permissions.ts'
import { readFileSync } from 'node:fs'
import { browserStatus } from '../../../src/core/runtime/browser.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import type { Browser, LaunchOptions, Page } from 'puppeteer-core'
import { browserDriver } from './driver.ts'
import {
  BROWSER_BASE_TOOL_NAMES, BROWSER_SEARCH_TOOL_NAMES, createBrowserTools,
} from './tools.ts'

export const toolGroups = {
  browser_actions: {
    summary: '打开、操作网页和截图',
    actions: Object.fromEntries(
      [...BROWSER_BASE_TOOL_NAMES, ...BROWSER_SEARCH_TOOL_NAMES]
        .map(name => [name.slice('browser_'.length), name]),
    ),
  },
}
export const kind = 'service'
export const name = '浏览器'
export const usage =
  '在这里配置宿主使用的浏览器，并直接为模型提供真实 Chromium 交互操作工具（打开网页、截图、点击、输入、滚动等）以及可选的必应/谷歌/萌娘百科搜索工具。支持 Chrome、Edge 等 Chromium 内核浏览器。Firefox 使用不同内核，当前不支持。主人私聊可请求打开可见窗口自行登录、完成验证，登录资料按账号和主人独立保存在插件数据目录。'
export const description =
  '提供宿主机浏览器交互工具、搜索引擎快捷工具和闲置页面回收。'

const observeInteraction = readFileSync(
  new URL('./observe-interaction.mjs', import.meta.url),
  'utf8',
)

export function apply(ctx: PluginContext) {
  const browsers = new Set<Browser>()
  const pages = new Map<Page, number>()
  const closing = new Set<Page>()
  const activity = new Map<Page, () => Promise<number>>()
  const config = () => ctx.root.config.browser
  const status = (refresh = false) => browserStatus(refresh, config().executablePath)
  const observe = async (page: Page) => {
    if (page.isClosed() || pages.has(page) || !ctx.scope.isActive) return
    pages.set(page, Date.now())
    page.once('close', () => {
      pages.delete(page)
      activity.delete(page)
    })
    const session = await page.createCDPSession()
    let contextId: number | undefined
    const watchDocument = async () => {
      pages.set(page, Date.now())
      contextId = undefined
      const { frameTree } = await session.send('Page.getFrameTree')
      const { executionContextId } = await session.send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: 'aurabot-activity',
      })
      await session.send('Runtime.evaluate', {
        expression: observeInteraction,
        contextId: executionContextId,
      })
      contextId = executionContextId
    }
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) void watchDocument().catch(() => {})
    })
    activity.set(page, async () => {
      if (contextId === undefined) return 0
      const { result } = await session.send('Runtime.evaluate', {
        expression: 'globalThis.lastAurabotInteraction',
        contextId,
        returnByValue: true,
      })
      return Number(result.value) || 0
    })
    await watchDocument()
  }
  const service = {
    executablePath: () => status().path,
    async launch(options: LaunchOptions = {}) {
      if (!ctx.scope.isActive) throw Error('浏览器服务已停用')
      const selected = options.executablePath || service.executablePath()
      if (!selected) throw Error(status().message)
      const { launch } = await browserDriver()
      if (!ctx.scope.isActive) throw Error('浏览器服务已停用')
      const browser = await launch({ ...options, executablePath: selected })
      if (!ctx.scope.isActive) {
        await browser.close()
        throw Error('浏览器服务已停用')
      }
      browsers.add(browser)
      browser.once('disconnected', () => {
        browsers.delete(browser)
        for (const page of pages.keys())
          if (page.browser() === browser) {
            pages.delete(page)
            activity.delete(page)
          }
      })
      browser.on('targetcreated', (target) => {
        if (target.type() === 'page')
          void target
            .page()
            .then((page) => page && observe(page))
            .catch(() => {})
      })
      try {
        await Promise.all((await browser.pages()).map(observe))
      } catch (error) {
        await browser.close().catch(() => {})
        throw error
      }
      return browser
    },
    touch(page: Page) {
      if (pages.has(page)) pages.set(page, Date.now())
    },
  }
  const reap = async (page: Page, now: number, idleMs: number) => {
    if (closing.has(page)) return
    closing.add(page)
    try {
      const lastEvent = await activity.get(page)?.()
      const last = Math.max(lastEvent || 0, pages.get(page) || 0)
      if (now - last < idleMs) {
        if (pages.has(page)) pages.set(page, last)
        return
      }
      const browser = page.browser()
      if (now - (pages.get(page) ?? now) < idleMs) return
      await page.close()
      if (browser.connected && !browser.targets().some((target) => target.type() === 'page'))
        await browser.close()
    } catch {
    } finally {
      closing.delete(page)
    }
  }
  ctx.setInterval(
    () => {
      const idleMs = (config().idleMinutes || 10) * 60_000
      const now = Date.now()
      return Promise.all(
        [...pages].filter(([, at]) => now - at >= idleMs).map(([page]) => reap(page, now, idleMs)),
      )
    },
    15_000,
    '回收闲置浏览器页面',
  )
  const tools = createBrowserTools(ctx, service)
  if (typeof ctx.tool === 'function') {
    ctx.toolSummary?.(({ tools }) => tools.some(name => name.startsWith('browser_search_'))
      ? '搜索网页、操作浏览器并截图。' : '打开、操作、截图或关闭网页。')
    ctx.tool(
      (where) => {
        if (!['private', 'group'].includes(where.target?.type || '')) return []
        if (!status().found) return []
        const target = where.target
        const profile =
          !where.task && target?.type === 'private' && hasFullAccess(where.session?.authority)
            ? JSON.stringify([target.platform, target.botId, where.selfId, target.id])
            : ''
        return tools.buildForSession(where.sessionId || where.chat?.chatId || 'default', profile)
      },
      () => tools.declaredNames(),
    )
  }
  ctx.on('dispose', async () => {
    await tools.disposeAll()
    await Promise.allSettled([...browsers].map((browser) => browser.close()))
    pages.clear()
    activity.clear()
  })
  ctx.provide('puppeteer', service)
  ctx.provide('browser', { status })
  ctx.provide('browser-ops', { forSession: tools.operations })
  return {
    status,
    tools,
    checkService: () => status().found,
    async testService() {
      let stage = '启动浏览器'
      let browser: Browser | undefined
      try {
        browser = await service.launch({ headless: true })
        stage = '新建页面'
        const page = await browser.newPage()
        stage = '渲染测试页'
        await page.setContent('<body>AuraBot</body>')
        stage = '截图'
        const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 100, height: 32 } })
        if (!png.length) throw Error('浏览器截图为空')
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause)
        throw new Error('AuraBot v' + ctx.version + ' · ' + stage + '失败。' + reason, { cause })
      } finally {
        await browser?.close().catch(() => {})
      }
    },
  }
}
