import {
  type Options,
  record,
  fail,
  reservedSlot,
  expiredSlot,
  createAccountConnector,
} from './connect-account.ts'

export function registerNotRainMeowRoutes(
  http: Options['http'],
  nrm: Options['notRainMeow'],
  readTree: Options['readTree'],
  connectAccount: ReturnType<typeof createAccountConnector>['connectAccount'],
) {
  let downloadOwner = ''
  let expiry: ReturnType<typeof setTimeout> | undefined
  const releaseDownload = () => {
    clearTimeout(expiry)
    downloadOwner = ''
  }
  const heartbeat = (requestId: unknown, phase: string) => {
    if (!downloadOwner || requestId !== downloadOwner) return
    if (phase === 'ready') { clearTimeout(expiry); return }
    if (!['downloading', 'extracting', 'starting'].includes(phase)) return releaseDownload()
    clearTimeout(expiry)
    expiry = setTimeout(() => {
      releaseDownload()
      if (['downloading', 'extracting', 'starting', 'ready'].includes(nrm.snapshot().phase)) nrm.cancel()
    }, 90000)
    expiry.unref()
  }
  http.route('/panel/qq-notrainmeow/status', async (req) => {
    const status = nrm.snapshot()
    if (req.method === 'POST') heartbeat(record(await http.readBody(req)).requestId, status.phase)
    return { ok: true, status }
  })
  http.route('/panel/qq-notrainmeow/init', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    const { requestId } = record(await http.readBody(req))
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[\da-f]{32}$/i.test(requestId))) return fail('无效的接入请求')
    const active = ['downloading', 'extracting', 'starting'].includes(nrm.snapshot().phase)
    if (active && downloadOwner !== (requestId || '')) return fail('其他窗口正在准备内置协议，请稍后重试。')
    downloadOwner = typeof requestId === 'string' ? requestId : ''
    const status = await nrm.start()
    heartbeat(requestId, status.phase)
    return { ok: true, status }
  })
  http.route('/panel/qq-notrainmeow/cancel', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    const { requestId } = record(await http.readBody(req))
    if ((requestId || '') !== downloadOwner) return { ok: true }
    releaseDownload()
    return { ok: true, status: nrm.cancel() }
  })
  http.route('/panel/qq-notrainmeow/processes', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    try {
      const status = await nrm.refreshProcesses()
      return { ok: true, status }
    } catch (error) {
      return fail(error instanceof Error ? error.message : '读取 QQ 进程失败')
    }
  })
  http.route('/panel/qq-notrainmeow/launch-qq', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    try {
      const { result, status } = await nrm.launchQq()
      return { ok: result.ok, message: result.message || '', status }
    } catch (error) {
      return fail(error instanceof Error ? error.message : '启动 QQ 失败')
    }
  })
  http.route('/panel/qq-notrainmeow/reset-token', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    try {
      const { url, token, status } = await nrm.resetWebuiToken()
      return { ok: true, webuiUrl: url, webuiToken: token, status }
    } catch (error) {
      return fail(error instanceof Error ? error.message : '重置 WebUI token 失败')
    }
  })
  http.route('/panel/qq-notrainmeow/inject', async (req) => {
    if (req.method !== 'POST') return fail('请使用 POST')
    const { pid, requestId, reserved } = record(await http.readBody(req))
    const numericPid = Number(pid)
    if (!Number.isFinite(numericPid) || numericPid <= 0) return fail('无效的 QQ 进程 PID')
    try {
      if (reserved !== undefined && !reservedSlot(readTree(), reserved, 'adapter-onebot')) return expiredSlot()
      const injected = await nrm.inject(numericPid)
      const connected = (await connectAccount({
        adapterId: 'adapter-onebot',
        platform: 'qq',
        phase: 'connect',
        newAccount: true,
        revise: true,
        requestId, reserved,
        settings: {
          selfId: injected.uin,
          connectionMode: 'notrainmeow',
        },
      })) as { ok?: boolean; message?: string; instance?: string }
      if (!connected.ok) return fail(connected.message || '接入机器人失败')
      if (requestId === downloadOwner) releaseDownload()
      return {
        ok: true,
        instance: connected.instance,
        uin: injected.uin,
        nickname: injected.nickname,
        wsUrl: injected.wsUrl,
        status: nrm.snapshot(),
      }
    } catch (error) {
      return fail(error instanceof Error ? error.message : '注入 QQ 进程失败')
    }
  })
}
