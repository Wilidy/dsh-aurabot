import type { PlatformAccounts } from 'aurabot'
import { registerBilibili } from './bilibili.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { createSessions, desktopAvailable } from './sessions.ts'
import { assertSite, platforms } from './sites.ts'

export const name = '平台账号管理'
export const kind = 'service'
export const botScoped = false
export const description = '集中管理信息平台的登录和验证，供本机的机器人、插件和适配器共用。'
export const inject = { optional: ['puppeteer'] }

export function apply(ctx: PluginContext) {
  const sessions = createSessions(ctx)
  const { status, withPage, check, openLogin } = sessions
  const provider = registerBilibili(ctx)
  ctx.provide('platform-accounts', {
    status,
    withPage,
    check,
    openLogin,
    bilibili: () => provider,
  } satisfies PlatformAccounts)
  const list = () => ({
    ok: true,
    browser: !!ctx.puppeteer,
    desktop: desktopAvailable(),
    accounts: platforms.map(status),
  })
  ctx.server.get('/platform-accounts', list, { access: 'panel' })
  ctx.server.post(
    '/platform-accounts',
    async (req) => {
      const { action, site } = await ctx.server.body(req)
      assertSite(site)
      try {
        if (action === 'open') await openLogin(site)
        else if (action === 'check') await check(site)
        else if (action === 'cancel' || action === 'forget')
          await sessions.clear(site, action === 'forget')
        else return { ok: false, message: '不支持的操作' }
        return list()
      } catch (error) {
        return {
          ...list(),
          ok: false,
          message: error instanceof Error ? error.message : '访问失败',
        }
      }
    },
    { access: 'panel' },
  )

  return { checkService: () => Array.isArray(provider.accounts()) }
}
