import type { Page } from 'puppeteer-core'
import type { AccountState, BrowserPlatform } from '../../sdk/types/platform-accounts.js'

type PageElement = { innerText: string; getClientRects(): { length: number }; click(): void }
declare const document: {
  title: string
  body: PageElement
  querySelector(selector: string): PageElement | null
  querySelectorAll(selector: string): PageElement[]
}

export const sites = {
  抖音: {
    home: 'https://www.douyin.com/',
    profile: '[data-e2e="user-info"] a[href*="/user/"], [data-e2e="user-avatar"]',
  },
  小红书: {
    home: 'https://www.xiaohongshu.com/explore',
    profile:
      '.user.side-bar-component a[href*="/user/profile/"], .side-bar a[href*="/user/profile/"]',
  },
  小黑盒: {
    home: 'https://www.xiaoheihe.cn/app/bbs/home',
    profile: 'nav .nav-actions [class*="avatar"], nav .nav-actions a[href*="/user/"]',
  },
  红果短剧: {
    home: 'https://hongguoduanju.com/rank/hot-drama',
    profile: 'header [class*="avatar"]',
  },
} as const
export const platforms = Object.keys(sites) as BrowserPlatform[]
export function assertSite(value: unknown): asserts value is BrowserPlatform {
  if (typeof value !== 'string' || !Object.hasOwn(sites, value)) throw Error('未知信息平台')
}
export function checkOrigin(site: BrowserPlatform, url: string) {
  const page = new URL(url)
  if (page.origin !== new URL(sites[site].home).origin || page.username || page.password)
    throw Error('已停止访问站外页面')
}

export async function inspect(site: BrowserPlatform, page: Page): Promise<AccountState> {
  checkOrigin(site, page.url())
  return page.evaluate((profile) => {
    const visible = (el: PageElement | null) => !!el?.getClientRects().length
    const front = document.body?.innerText.trim().slice(0, 400) || ''
    const title = document.title
    if (
      /安全限制|访问受限|禁止访问|Access Denied/i.test(title) ||
      /当前网络存在风险|当前网络环境异常|当前网络.*访问受限/.test(front)
    )
      return 'restricted'
    if (
      /验证码中间页|安全验证|访问验证|验证中心/.test(title) ||
      /请完成.{0,8}验证|拖动滑块|请通过验证|请进行安全验证/.test(front) ||
      visible(
        document.querySelector('iframe[src*="captcha"],#captcha_container,[id*="captcha-verify"]'),
      )
    )
      return 'verify'
    if (visible(document.querySelector(profile))) return 'signedIn'
    if (
      /登录后查看|登录后浏览|登录后搜索|请先登录|登录后即可浏览/.test(front) ||
      visible(
        document.querySelector(
          '.login-container, .login-modal, #login-pannel, .website-login__qr-box, .web-login-scan-code__content',
        ),
      )
    )
      return 'login'
    if (!front) return 'unknown'
    return 'public'
  }, sites[site].profile)
}

export async function prepareLogin(site: BrowserPlatform, page: Page) {
  const state = await inspect(site, page)
  if (state === 'verify' || state === 'restricted' || state === 'signedIn') return state
  if (state !== 'login') {
    await page.evaluate(() => {
      const el = Array.from(
        document.querySelectorAll('button, a, [role="button"], .login-btn, span'),
      ).find((n) => n.getClientRects().length && /^(立即)?登录$/.test(n.innerText?.trim()))
      el?.click()
    })
  }
  return 'login'
}
