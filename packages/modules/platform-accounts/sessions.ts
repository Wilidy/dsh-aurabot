import { rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import type { Browser, Page } from 'puppeteer-core'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import type {
  AccountState,
  BrowserPlatform,
  PlatformAccountStatus,
  PlatformPage,
} from '../../sdk/types/platform-accounts.js'
import { assertSite, checkOrigin, inspect, prepareLogin, sites } from './sites.ts'

const reasons = {
  login: '请在宿主机浏览器登录',
  verify: '需要在浏览器完成人工验证',
  restricted: '当前网络访问受限，暂不重试',
}
export class AccountRequired extends Error {
  readonly site: BrowserPlatform
  readonly state: keyof typeof reasons
  constructor(site: BrowserPlatform, state: keyof typeof reasons) {
    super(site + '：' + reasons[state])
    this.site = site
    this.state = state
  }
}
type Session = {
  browser: Browser
  page: Page
  waiting: boolean
  stop: AbortController
}

export function desktopAvailable() {
  return process.platform !== 'linux' || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
}

export function createSessions(ctx: PluginContext) {
  const active = new Map<BrowserPlatform, Session>()
  const locks = new Set<BrowserPlatform>()
  const states = new Map<
    BrowserPlatform,
    Pick<PlatformAccountStatus, 'state' | 'updated' | 'retryAt'>
  >()
  const directory = (site: BrowserPlatform) => ctx.dataDir('profiles', site)
  function mark(site: BrowserPlatform, state: AccountState) {
    const now = Date.now()
    states.set(site, {
      state,
      updated: now,
      retryAt:
        state === 'restricted'
          ? now + 6 * 3600000
          : state === 'verify' || state === 'login'
            ? now + 3600000
            : 0,
    })
    return state
  }
  function status(site: BrowserPlatform): PlatformAccountStatus {
    assertSite(site)
    const current = active.get(site)
    return {
      site,
      state: 'unknown',
      updated: 0,
      retryAt: 0,
      ...states.get(site),
      pending: current?.waiting ? 'desktop' : null,
      windowOpen: !!current,
      busy: locks.has(site),
    }
  }
  function guard(site: BrowserPlatform, state: AccountState) {
    if (state === 'login' || state === 'verify' || state === 'restricted') {
      mark(site, state)
      throw new AccountRequired(site, state)
    }
  }
  async function lock<T>(site: BrowserPlatform, work: () => Promise<T>) {
    assertSite(site)
    ctx.signal.throwIfAborted()
    if (locks.has(site)) throw Error(site + ' 正在使用，请稍后再试')
    locks.add(site)
    try {
      return await work()
    } finally {
      locks.delete(site)
    }
  }
  async function close(site: BrowserPlatform) {
    const s = active.get(site)
    if (!s) return
    s.stop.abort()
    await s.browser.close().catch(() => {})
    if (active.get(site) === s) active.delete(site)
  }
  async function start(site: BrowserPlatform) {
    const current = active.get(site)
    if (current && !current.page.isClosed() && !current.stop.signal.aborted) {
      ctx.puppeteer.touch(current.page)
      return current
    }
    if (current) await close(site)
    if (!desktopAvailable()) throw Error('宿主机没有可用桌面，请在图形桌面环境中启动 AuraBot')
    if (!ctx.puppeteer) throw Error('请启用内置浏览器服务')
    const browser = await ctx.puppeteer.launch({
      headless: false,
      userDataDir: directory(site),
      defaultViewport: null,
      args: ['--mute-audio'],
    })
    try {
      ctx.signal.throwIfAborted()
      const page = (await browser.pages())[0] || (await browser.newPage())
      ctx.signal.throwIfAborted()
      const s: Session = { browser, page, waiting: false, stop: new AbortController() }
      active.set(site, s)
      browser.once('disconnected', () => {
        s.stop.abort()
        if (active.get(site) === s) active.delete(site)
      })
      page.once('close', () => {
        if (!s.stop.signal.aborted && active.get(site) === s) void close(site)
      })
      return s
    } catch (error) {
      await browser.close().catch(() => {})
      throw error
    }
  }
  async function navigate(site: BrowserPlatform, page: Page, url: string) {
    checkOrigin(site, url)
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    if ([403, 429].includes(res?.status() || 0)) guard(site, 'restricted')
    if (res && res.status() >= 400) throw Error(site + ' 页面返回 HTTP ' + res.status())
    await delay(1600, undefined, { signal: ctx.signal })
    return inspect(site, page)
  }
  async function waitForDesktop(
    site: BrowserPlatform,
    session: Session,
    reason: 'login' | 'verify',
    signal?: AbortSignal,
    onBlocked?: (state: 'login' | 'verify') => void,
  ) {
    const stop = AbortSignal.any([ctx.signal, session.stop.signal, ...(signal ? [signal] : [])])
    const deadline = Date.now() + 10 * 60_000
    let needsLogin = reason === 'login'
    let clearSince = 0
    session.waiting = true
    mark(site, reason)
    try {
      try {
        onBlocked?.(reason)
      } catch {}
      while (Date.now() < deadline) {
        stop.throwIfAborted()
        ctx.puppeteer.touch(session.page)
        await delay(1500, undefined, { signal: stop })
        const state = await inspect(site, session.page).catch(() => 'unknown' as const)
        stop.throwIfAborted()
        if (state === 'restricted') guard(site, state)
        if (state === 'login') needsLogin = true
        if (state === 'signedIn' || (state === 'public' && !needsLogin)) {
          if (clearSince && Date.now() - clearSince >= 1000) {
            mark(site, state)
            return
          }
          clearSince = Date.now()
        } else {
          clearSince = 0
          if ((state === 'login' || state === 'verify') && status(site).state !== state)
            mark(site, state)
        }
      }
      throw new AccountRequired(site, reason)
    } finally {
      session.waiting = false
    }
  }

  async function withPage<T>(
    site: BrowserPlatform,
    read: (page: PlatformPage) => Promise<T>,
    signal?: AbortSignal,
    onBlocked?: (state: 'login' | 'verify') => void,
  ) {
    return lock(site, async () => {
      signal?.throwIfAborted()
      if (active.get(site)?.waiting) throw Error(site + ' 请先在宿主机窗口完成验证')
      const session = await start(site)
      const { page } = session
      let interruptions = 0
      let destination = ''
      async function ensure(state: AccountState) {
        if (state !== 'login' && state !== 'verify') return guard(site, state)
        if (++interruptions > 3) throw new AccountRequired(site, state)
        await waitForDesktop(site, session, state, signal, onBlocked)
        if (
          destination &&
          (new URL(page.url()).pathname !== new URL(destination).pathname ||
            new URL(page.url()).searchParams.get('keyword') !==
              new URL(destination).searchParams.get('keyword'))
        ) {
          await ensure(await navigate(site, page, destination))
        }
      }
      const abort = () => {
        if (active.get(site) === session) void close(site)
      }
      signal?.addEventListener('abort', abort, { once: true })
      try {
        signal?.throwIfAborted()
        const scoped: PlatformPage = {
          url: () => page.url(),
          goto: async (url) => {
            destination = url
            try {
              await ensure(await navigate(site, page, url))
            } catch (error) {
              if (error instanceof AccountRequired) throw error
              const state = await inspect(site, page).catch(() => 'unknown' as const)
              if (state !== 'verify' && state !== 'login') throw error
              await ensure(state)
            }
          },
          videoFrame: async () => {
            await ensure(await inspect(site, page))
            const video = await page.$('video')
            if (!video) return
            const visible = await page.evaluate(`(() => {
              const video = document.querySelector('video')
              if (!video || !video.currentTime) return false
              const r = video.getBoundingClientRect()
              if (r.width < 120 || r.height < 100 || r.width > 1500 || r.height > 1080) return false
              return [0.15,0.5,0.85].every(f=>document.elementFromPoint(r.left+r.width*f,r.top+r.height*f)===video)
            })()`)
            if (!visible) return
            return video
              .screenshot({ type: 'jpeg', quality: 75, encoding: 'base64' })
              .catch(() => undefined)
          },
          waitForSelector: async (selector, options) => {
            try {
              return await page.waitForSelector(selector, options)
            } catch (error) {
              const state = await inspect(site, page).catch(() => 'unknown' as const)
              if (state === 'login' || state === 'verify') {
                await ensure(state)
                return page.waitForSelector(selector, options)
              }
              guard(site, state)
              throw error
            }
          },
          evaluate: async <R>(script: string) => {
            await ensure(await inspect(site, page))
            let result: R
            try {
              result = (await page.evaluate(script)) as R
            } catch (error) {
              const next = await inspect(site, page).catch(() => 'unknown' as const)
              if (next !== 'verify' && next !== 'login') throw error
              await ensure(next)
              result = (await page.evaluate(script)) as R
            }
            const state = await inspect(site, page)
            if (state === 'verify' || state === 'login') {
              await ensure(state)
              return (await page.evaluate(script)) as R
            }
            guard(site, state)
            return result
          },
        }
        let value: T
        try {
          value = await read(scoped)
        } catch (error) {
          signal?.throwIfAborted()
          ctx.signal.throwIfAborted()
          session.stop.signal.throwIfAborted()
          if (
            !(error instanceof AccountRequired) &&
            !page.isClosed() &&
            page.url().startsWith('https://')
          ) {
            const state = await inspect(site, page).catch(() => 'unknown' as const)
            guard(site, state)
          }
          throw error
        }
        if (!page.isClosed() && page.url().startsWith('https://')) {
          const state = await inspect(site, page)
          await ensure(state)
          mark(site, await inspect(site, page))
        }
        signal?.throwIfAborted()
        ctx.signal.throwIfAborted()
        return value
      } catch (error) {
        if (active.get(site) === session && !session.stop.signal.aborted) await close(site)
        throw error
      } finally {
        signal?.removeEventListener('abort', abort)
      }
    })
  }

  async function openLogin(site: BrowserPlatform) {
    assertSite(site)
    const current = active.get(site)
    if (current && (current.waiting || status(site).state === 'signedIn'))
      return current.page.bringToFront()
    await lock(site, async () => {
      const session = await start(site)
      try {
        const { page } = session
        await page.bringToFront()
        await navigate(site, page, sites[site].home)
        const state = mark(site, await prepareLogin(site, page))
        if (state === 'restricted') guard(site, state)
        if (state === 'login' || state === 'verify') {
          void waitForDesktop(site, session, state).catch(async () => {
            if (active.get(site) === session && !session.stop.signal.aborted) await close(site)
          })
        }
      } catch (error) {
        await close(site)
        throw error
      }
    })
  }

  async function check(site: BrowserPlatform) {
    if (active.get(site)?.waiting) return status(site)
    await lock(site, async () => {
      const existing = active.get(site)
      const session = await start(site)
      try {
        const state =
          existing === session
            ? await inspect(site, session.page)
            : await navigate(site, session.page, sites[site].home)
        mark(site, state)
      } finally {
        if (existing !== session) await close(site)
      }
    })
    return status(site)
  }

  async function clear(site: BrowserPlatform, forget = false) {
    assertSite(site)
    if (!forget && active.get(site)?.waiting) return close(site)
    return lock(site, async () => {
      await close(site)
      if (forget) {
        rmSync(directory(site), { recursive: true, force: true })
        states.delete(site)
      }
    })
  }
  ctx.on('dispose', () => Promise.allSettled([...active.keys()].map(close)))
  return { status, withPage, check, clear, openLogin }
}
