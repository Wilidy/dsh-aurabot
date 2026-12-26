import { FlowNumber, VersionText } from './CountText.tsx'
import React, { useEffect, useRef, useState } from './react.ts'
import { panelGet, post } from '../api/api.ts'
import { Btn } from './ui.ts'
import { copy } from './format.ts'
import { Meter } from '../../openaffectui/ui/Meter.tsx'

export function SourceUpgrade({ toast }) {
  const command = 'pnpm run upgrade'
  return (
    <div className="ab-flex">
      <span>
        先停止开发实例，在主框架根目录运行 <code>{command}</code>
      </span>
      <Btn small onClick={() => copy(command, toast, '已复制更新命令')}>
        复制命令
      </Btn>
    </div>
  )
}

const path = '/panel/v2/install'
const labels = {
  checking: '正在检查更新',
  resolve: '正在获取版本信息',
  metadata: '正在核对发行包信息',
  check: '正在检查安装环境',
  download: '正在下载更新包',
  install: '正在安装插件和依赖',
  verify: '正在校验安装结果',
  reload: '正在重载 AuraBot',
  cancelling: '正在取消更新',
}

export function reconnectedInstall(task, active) {
  const commit = task.commit || task.installedCommit
  if (
    active?.id === task.id &&
    active.version === task.version &&
    (!active.runtimeVersion || active.runtimeVersion === task.version) &&
    (!commit || active.commit === commit)
  ) {
    if (active.booting) return { phase: 'reload', busy: true, message: '正在等待社区插件启动。' }
    if (active.sdkError) return {
      phase: 'failed',
      restart: true,
      message: '已安装 v' + active.version + '，但「' + active.sdkError +
        '」无法加载框架公共接口。请完全退出 DSH（包括系统托盘）后重启，再检查插件和日志。',
    }
    const revision = active.commit ? ' · ' + active.commit.slice(0, 8) : ''
    return {
      phase: 'done',
      message: '已连接到新安装的后台 v' + active.version + revision + '，正在刷新控制台。',
    }
  }
  return {
    phase: 'failed',
    message:
      '更新期间后台连接已切换，未能确认目标版本已加载。请完全退出 DSH（包括系统托盘）后重启，在「概览」核对版本和提交。',
  }
}

export function useUpdateControls(task) {
  const [notice, setNotice] = useState('')
  const [stopping, setStopping] = useState(false)
  async function cancel() {
    if (!task?.cancellable || stopping) return
    setStopping(true)
    setNotice('')
    try {
      const result = await post('/panel/v2/cancel', { id: task.id })
      if (!result.ok) setNotice(result.message || '无法取消，请核对当前更新进度。')
    } finally {
      setStopping(false)
    }
  }
  return { task, stopping, notice, setNotice, cancel }
}

export function useFrameworkInstall(enabled = true) {
  const [task, setTask] = useState(null)
  const controls = useUpdateControls(task)
  const { setNotice } = controls
  const started = useRef(false)
  useEffect(() => {
    if (!enabled) return
    let live = true
    void panelGet(path, {}).then((r) => {
      if (live && !started.current && (r.task?.busy || r.task?.restart || r.task?.pendingReload))
        setTask({ ...r.task, busy: r.task.busy || r.task.pendingReload })
    })
    return () => {
      live = false
    }
  }, [enabled])

  const id = task?.busy && task.id
  useEffect(() => {
    if (!id) return
    let timer
    let live = true
    let lost = 0
    let appliedAt = 0
    let checkingAt = 0
    let latest = task
    async function poll() {
      const data = await panelGet(path, {})
      if (!live) return
      if (!data.ok) {
        if (!lost) lost = Date.now()
        if (Date.now() - lost > 45000 || data.code === 'AUTH') {
          setTask({
            phase: 'failed',
            manualUrl: latest.manualUrl,
            message: '无法确认更新结果，请刷新控制台并核对 DSH 中的版本。',
          })
          return
        }
        setNotice('暂时无法读取进度，正在重新连接…')
      } else if (data.task?.id !== id) {
        setNotice('')
        const result = reconnectedInstall(latest, data.active)
        if (result.phase === 'reload') {
          if (!checkingAt) checkingAt = Date.now()
          if (Date.now() - checkingAt >= 45000) {
            setTask({ phase: 'failed', manualUrl: latest.manualUrl,
              message: '新后台已连接，尚未确认插件启动完成。请查看 DSH 日志，再核对插件状态。' })
            return
          }
          setTask({ ...latest, ...result })
          timer = setTimeout(poll, 1000)
          return
        }
        setTask({ ...result, manualUrl: latest.manualUrl })
        if (result.phase === 'done') location.reload()
        return
      } else {
        latest = data.task
        if (lost || !data.task.busy) setNotice('')
        lost = 0
        if (data.task.pendingReload) {
          if (!appliedAt) appliedAt = Date.now()
          if (Date.now() - appliedAt < 30000) {
            setTask({ ...data.task, busy: true, phase: 'reload' })
            timer = setTimeout(poll, 500)
            return
          }
        }
        setTask(data.task)
        if (!data.task.busy) return
      }
      timer = setTimeout(poll, lost ? 1500 : 500)
    }
    void poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id])

  async function start(version: string, commit?: string) {
    started.current = true
    setNotice('')
    setTask({ version, phase: 'resolve', busy: true, startedAt: Date.now() })
    const r = await post(path, {
      version,
      confirm: true,
      background: true,
      ...(commit && { commit }),
    })
    setTask(r.task || { phase: r.ok ? 'done' : 'failed', message: r.message })
  }

  return { ...controls, busy: !!task?.busy, start, clear: () => setTask(null) }
}

function size(n: number) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.floor(n / 1024) + ' KB'
}

export function ManualInstall({ url }) {
  if (!url) return null
  const file = url.split('/').pop()
  return (
    <span className="ab-manual-install">
      <a href={url} target="_blank" rel="noopener noreferrer">
        手动下载 {file}
      </a>{' '}
      备份后，在 DSH「插件」中选择下载的压缩包安装，再到概览核对版本。
    </span>
  )
}

export function FrameworkUpdate({ update, checkingSince = 0 }) {
  const { stopping, notice, cancel } = update
  const checking = !update.task && !!checkingSince
  const task =
    update.task || (checking && { phase: 'checking', busy: true, startedAt: checkingSince })
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!checking) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [checking])
  if (!task) return null
  if (!task.busy)
    return (
      <p className="ab-update-result" role={task.phase === 'failed' ? 'alert' : 'status'}>
        {task.message}
        {task.phase === 'failed' && <ManualInstall url={task.manualUrl} />}
      </p>
    )
  const downloading = task.phase === 'download' && !task.retry
  const percent =
    downloading && task.total
      ? Math.min(100, Math.floor((100 * task.received) / task.total))
      : undefined
  const elapsed = Math.max(0, Math.floor(((checking ? now : Date.now()) - task.startedAt) / 1000))
  const label = task.retry ? '正在重试 · 第 ' + task.retry + ' 次' : labels[task.phase]
  if (checking) return (
    <div className="ab-release-poll">
      <div className="ab-update-line">
        <strong role="status">{label}</strong>
        <small><FlowNumber value={elapsed} /> 秒</small>
      </div>
      <Meter className="ab-update-track" role="progressbar" label={label} />
    </div>
  )
  const locked = task.id && !task.cancellable && task.phase !== 'cancelling'
  return (
    <section className="ab-update-progress" aria-label="框架更新">
      <div className="ab-update-line">
        <strong role="status">{label}</strong>
        {task.version && (
          <b>{percent === undefined ? <>v<VersionText value={task.version} /></> : <FlowNumber value={percent + '%'} />}</b>
        )}
      </div>
      <Meter className="ab-update-track" role="progressbar" label={label} value={percent} />
      <div className="ab-update-line ab-small">
        <span>
          {downloading && task.total
            ? <><FlowNumber value={size(task.received)} /> / <FlowNumber value={size(task.total)} /></>
            : locked
              ? '此阶段无法取消，请等待完成'
              : <>已用时 <FlowNumber value={elapsed} /> 秒</>}
        </span>
        {downloading && <span>已用时 <FlowNumber value={elapsed} /> 秒</span>}
      </div>
      {notice && <div role="status">{notice}</div>}
      {!locked && (
        <div className="ab-update-actions">
          <Btn small disabled={!task.cancellable || stopping} onClick={cancel}>
            {stopping || task.phase === 'cancelling' ? '正在取消…' : '取消更新'}
          </Btn>
        </div>
      )}
    </section>
  )
}
