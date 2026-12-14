import { randomUUID } from 'node:crypto'
import { frameworkVersions } from '../../../../src/core/runtime/releases.ts'
import { validCommit } from '../../../../src/core/runtime/update.ts'
import { redact } from '../../../../src/core/support/log/redact.ts'
import {
  downloadVerified,
  rollbackV1,
  InstallCancelled,
  type CancelInstall,
} from './v1-rollback.ts'

type Progress = {
  id: string
  version: string
  phase:
    | 'resolve'
    | 'check'
    | 'download'
    | 'install'
    | 'verify'
    | 'build'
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
  message?: string
}

export function registerV2Install({ http, ctx, owner, getConfig, checkUpdate, busy }) {
  type Job = { task: Progress; controller: AbortController; cancel?: CancelInstall }
  let current: Job | undefined

  http.route('/panel/v2/versions', async (req) => {
    if (!owner(req)) throw Error('需要 DSH 所有者权限')
    const rows = await frameworkVersions()
    return { ok: true, versions: rows.map((r) => r.version) }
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
    if (req.method === 'GET') return { ok: true, task: current ? { ...current.task } : null }
    if (req.method !== 'POST') throw Error('需要所有者提交安装确认')
    const body = await http.readBody(req)
    if (body.confirm !== true || typeof body.version !== 'string') throw Error('请确认所选版本')
    if (current?.task.busy || current?.task.restart || busy())
      throw Error('当前有任务正在执行，请稍后重试')
    const task: Progress = {
      id: randomUUID(),
      version: body.version,
      phase: 'resolve',
      busy: true,
      cancellable: true,
      startedAt: Date.now(),
    }
    const controller = new AbortController()
    const job: Job = { task, controller }
    current = job
    const { signal } = controller
    const report = (patch: Partial<Progress>) => {
      signal.throwIfAborted()
      if (patch.phase === 'install') task.cancellable = false
      Object.assign(task, patch)
    }
    async function install() {
      let target
      if ('commit' in body) {
        if (!validCommit(body.commit) || !checkUpdate) throw Error('请确认开发版提交')
        const result = await checkUpdate({ force: true, signal })
        if (
          result.channel !== 'development' ||
          !result.ok ||
          !(result.newer || result.switchable) ||
          result.commit !== body.commit ||
          result.latest !== body.version
        )
          throw Error('开发版目标已变化或暂时不可用，请重新检查更新')
        target = { ...result, version: result.latest, url: result.download }
      } else {
        target = (await frameworkVersions(signal)).find((r) => r.version === body.version)
      }
      signal.throwIfAborted()
      if (!target) throw Error('目标版本缺少可校验的 V2 发行包，当前版本未修改')
      report({ phase: 'check' })
      const { restart } = await rollbackV1(
        ctx,
        getConfig().github,
        report,
        (mirrors, report) =>
          downloadVerified(
            mirrors,
            target.version,
            target.url,
            target.size,
            target.sha256,
            report,
            undefined,
            false,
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

      task.restart = restart
      task.phase = 'done'
      task.message = restart
        ? '已安装 v' + target.version + '，请完全退出 DSH（包括系统托盘）后重新启动，加载新版本。'
        : '已安装 v' +
          target.version +
          (target.commit ? ' · ' + target.commit.slice(0, 8) : '') +
          '，请刷新控制台'
    }
    const completion = install()
      .catch((error) => {
        const cancelled = signal.aborted || error instanceof InstallCancelled
        task.phase = cancelled ? 'cancelled' : 'failed'
        task.message = cancelled
          ? '已取消更新，当前版本保持不变。'
          : redact(String(error?.message || '安装失败，请检查当前版本'))
      })
      .finally(() => {
        task.busy = false
        task.cancellable = false
      })
    if (body.background === true) return { ok: true, task: { ...task } }
    await completion
    return { ok: task.phase === 'done', message: task.message }
  })
  return () => !!(current?.task.busy || current?.task.restart)
}
