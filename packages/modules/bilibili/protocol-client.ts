import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pluginDataDir } from '../../../src/core/store/index.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { qrSessions } from '../../qr-sessions.ts'
import { biliQr, biliQrFailureMessage } from './qr.ts'
import { accountFile, writeSession } from './session.ts'
import { createBilibiliService } from './service.ts'

export function createPlatformAccountBackend(ctx: PluginContext) {
  const requestHttp = (url: string | URL, init?: RequestInit) => ctx.http!.fetch(url, init)
  const service = createBilibiliService(ctx, undefined, requestHttp)
  const { forget, ...provider } = service
  const scans = qrSessions(biliQr(requestHttp), biliQrFailureMessage)
  function startScan(requestId: string) {
    return scans.start(requestId, async (key) => {
      const login = scans.credentials(key, requestId)
      if (!login) return { ok: false, message: '扫码授权已过期' }
      writeSession(accountFile(login.appId), login.clientSecret)
      return { ok: true, instance: login.appId }
    })
  }
  ctx.on('dispose', () => scans.dispose())
  const legacy = join(pluginDataDir('platform-accounts'), 'profiles')
  const profiles = ctx.dataDir('profiles')
  const profileRoot = existsSync(legacy) && !existsSync(profiles) ? legacy : profiles
  return { provider, forget, startScan, status: scans.status, cancel: scans.cancel, profileRoot }
}
