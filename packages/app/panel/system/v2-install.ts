import { isCanvas, sameFrameworkChannel } from '../../../../src/core/runtime/release-policy.ts'
import { manualDownload } from '../../../../src/core/net/update-fetch.ts'
import { randomUUID } from 'node:crypto'
import { frameworkVersions } from '../../../../src/core/runtime/releases.ts'
import { validCommit } from '../../../../src/core/runtime/update.ts'
import { redact } from '../../../../src/core/support/log/redact.ts'
import {
  downloadVerified,
  prepareRollback,
  installFramework,
  runningInstallation,
  InstallCancelled,
  type CancelInstall,
} from './v1-rollback.ts'

type Progress = {
  kind: 'v1' | 'v2'
  manualUrl?: string
  id: string
  version: string
  installedCommit?: string
  commit?: string
  phase:
    | 'resolve'
    | 'metadata'
    | 'check'
    | 'download'
    | 'install'
    | 'verify'
    | 'reload'
    | 'done'
    | 'failed'
    | 'cancelled'
    | 'cancelling'
  busy: boolean
  cancellable: boolean
  startedAt: number
  received?: number
  total?: number
  retry?: number
  restart?: boolean
  pendingReload?: boolean
  message?: string
}

function releaseLink(mirrors, version: string) {
  if (!/^[12]\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) return
  return manualDownload(
    mirrors,
    'https://github.com/aureth-labs/dsh-aurabot/releases/download/v' +
      version +
      '/aurabot-' +
      version +
      '.tgz',
  )
}

export function registerV2Install({
  http,
  ctx,
  owner,
  getConfig,
  checkUpdate,
  busy,
  prepareV1 = prepareRollback,
  currentVersion = '',
  pluginCheck = () => ({}),
}) {
  type Job = { task: Progress; controller: AbortController; cancel?: CancelInstall }
  let current: Job | undefined
  const active = runningInstallation(ctx)

  http.route('/panel/v2/versions', async (req) => {
    if (!owner(req)) throw Error('需要 DSH 所有者权限')
    const mirrors = getConfig().github
    try {
      const rows = await frameworkVersions(undefined, mirrors, currentVersion)
      if (!rows.length) throw Error('没有可校验的 V2 发行包')
      return { ok: true, versions: rows.map((r) => r.version) }
    } catch (error) {
      return {
        ok: false,
        message: '读取发行列表失败。' + redact(String(error.message)),
        manualUrl: releaseLink(mirrors, currentVersion),
      }
    }
  })

  http.route('/panel/v2/cancel', async (req) => {
    if (req.method !== 'POST' || !owner(req)) throw Error('需要 DSH 所有者权限')
    const { id } = await http.readBody(req)
    if (!current || current.task.id !== id || !current.task.busy)
      throw Error('该更新任务已结束，请检查当前版本。')
    if (!current.task.cancellable) throw Error('更新已进入安装阶段，无法取消。')
    const job = current
    job.task.phase = 'cancelling'
    job.task.cancellable = false
    if (job.cancel) {
      try {
        const result = await job.cancel()
        if (result?.status !== 'cancelled') {
          job.cancel = undefined
          throw Error('安装已进入应用阶段，请等待 DSH 完成。')
        }
      } finally {
        if (job.task.phase === 'cancelling') {
          job.task.phase = 'install'
          job.task.cancellable = !!job.cancel
        }
      }
    } else {
      job.controller.abort()
    }
    return { ok: true }
  })

  http.route('/panel/v2/install', async (req) => {
    if (!owner(req)) throw Error('需要 DSH 所有者权限')
    if (req.method === 'GET') {
      const task = current?.task.kind === 'v2' ? { ...current.task } : null
      const running = active && !task
        ? { ...active, runtimeVersion: currentVersion, ...pluginCheck() }
        : active
      return { ok: true, active: running, task }
    }
    if (req.method !== 'POST') throw Error('需要所有者提交安装确认')
    if (process.env.AURABOT_DEV === '1')
      throw Error('请停止开发实例，在主框架根目录运行 pnpm run upgrade。')
    const body = await http.readBody(req)
    if (body.confirm !== true || typeof body.version !== 'string') throw Error('请确认所选版本')
    if (!sameFrameworkChannel(currentVersion, body.version) || (isCanvas(currentVersion) && 'commit' in body))
      throw Error('只能安装当前通道的发行包，不能在 Canvas 与其他 V2 通道之间切换')
    if (current?.task.busy || current?.task.restart || busy())
      throw Error('当前有任务正在执行，请稍后重试')
    const { task, completion } = start(body, false)
    if (body.background === true) return { ok: true, task: { ...task } }
    await completion
    return { ok: task.phase === 'done', message: task.message }
  })

  function start(body, v1: boolean) {
    const mirrors = getConfig().github
    const task: Progress = {
      kind: v1 ? 'v1' : 'v2',
      id: randomUUID(),
      version: body.version,
      ...(validCommit(body.commit) && { commit: body.commit }),
      phase: 'resolve',
      busy: true,
      cancellable: true,
      startedAt: Date.now(),
    }
    task.manualUrl = releaseLink(mirrors, v1 ? '1.3.4' : task.version)
    const controller = new AbortController()
    const job: Job = { task, controller }
    current = job
    const { signal } = controller
    const report = (patch: Partial<Progress>) => {
      signal.throwIfAborted()
      if (patch.phase === 'install') task.cancellable = false
      if (v1 && patch.version) task.manualUrl = releaseLink(mirrors, patch.version)
      Object.assign(task, patch)
    }
    async function install() {
      let target
      if (v1) {
        target = { version: '' }
      } else if ('commit' in body) {
        if (!validCommit(body.commit) || !checkUpdate) throw Error('请确认开发版提交')
        const result = await checkUpdate({ force: true, signal })
        if (
          result.channel !== 'development' ||
          !result.ok ||
          !(result.newer || result.switchable) ||
          !result.download ||
          result.commit !== body.commit ||
          result.latest !== body.version
        )
          throw Error('开发版目标已变化或暂时不可用，请重新检查更新')
        task.manualUrl = manualDownload(mirrors, result.download)
        target = { ...result, version: result.latest, url: result.download }
      } else {
        target = (await frameworkVersions(signal, mirrors, currentVersion)).find((r) => r.version === body.version)
      }
      signal.throwIfAborted()
      if (!target) throw Error('目标版本缺少可校验的 V2 发行包，当前版本未修改')
      report({ phase: 'check' })
      const { restart, reason } = await installFramework(
        ctx,
        mirrors,
        report,
        v1
          ? (options, report) => prepareV1(options, report, undefined, signal)
          : (mirrors, report) =>
              downloadVerified(
                mirrors,
                target.version,
                target.url,
                target.size,
                target.sha256,
                report,
                undefined,
                signal,
              ),
        target.version,
        target.commit,
        {
          id: task.id,
          bind(cancel) {
            job.cancel = cancel
            task.cancellable = !!cancel && task.phase === 'install'
          },
        },
      )

      const revision = task.installedCommit ? ' · ' + task.installedCommit.slice(0, 8) : ''
      const detail = reason === 'no-hmr' ? '当前宿主未提供热重载服务' : reason
      task.restart = restart
      task.pendingReload = !restart
      task.phase = 'done'
      task.message =
        '已安装到磁盘 v' +
        task.version +
        revision +
        '。' +
        (restart
          ? 'DSH 要求重启' + (detail ? '（' + redact(String(detail)) + '）' : '') + '。'
          : '尚未确认后台已切换。') +
        '请完全退出 DSH（包括系统托盘）后重新启动，再到「概览」核对运行版本。仅刷新页面无法重启后台。'
    }
    const completion = install()
      .catch((error) => {
        const cancelled = signal.aborted || error instanceof InstallCancelled
        const stage =
          {
            resolve: '读取版本列表',
            check: '检查安装环境',
            metadata: '读取发行清单',
            download: '下载更新包',
            install: '安装插件',
            verify: '核实版本',
            reload: '重载插件',
          }[task.phase] || '更新'
        task.phase = cancelled ? 'cancelled' : 'failed'
        task.message = cancelled
          ? '已取消更新，当前版本保持不变。'
          : stage +
            '失败。' +
            redact(
              String(error?.message || '请检查当前版本') +
                (error?.cause?.code ? ' · ' + error.cause.code : ''),
            )
      })
      .finally(() => {
        task.busy = false
        task.cancellable = false
      })
    return { task, completion }
  }

  const rollback = () => (current?.task.kind === 'v1' ? { ...current.task } : null)
  return Object.assign(() => !!(current?.task.busy || current?.task.restart), {
    rollback,
    startRollback() {
      start({ version: '' }, true)
      return { ok: true, rollback: rollback() }
    },
  })
}
