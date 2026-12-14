import React, { useEffect, useRef, useState } from './react.ts'
import { panelGet, post } from '../api/api.ts'
import { Btn } from './ui.ts'

const path = '/panel/v2/install'
const labels = {
  checking: '正在检查更新',
  resolve: '正在获取版本信息',
  check: '正在检查安装环境',
  download: '正在下载更新包',
  install: '正在安装插件和依赖',
  verify: '正在校验安装结果',
  build: '正在重新编译控制台前端',
  reload: '正在重载 AuraBot',
  cancelling: '正在取消更新',
}

export function useFrameworkInstall(enabled = true) {
  const [task, setTask] = useState(null)
  const [notice, setNotice] = useState('')
  const [stopping, setStopping] = useState(false)
  const started = useRef(false)
  useEffect(() => {
    if (!enabled) return
    let live = true
    void panelGet(path, {}).then((r) => {
      if (live && !started.current && (r.task?.busy || r.task?.restart)) setTask(r.task)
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
    async function poll() {
      const data = await panelGet(path, {})
      if (!live) return
      if (!data.ok) {
        if (!lost) lost = Date.now()
        if (Date.now() - lost > 45000 || data.code === 'AUTH') {
          setTask({
            phase: 'failed',
            message: '无法确认更新结果，请刷新控制台并核对 DSH 中的版本。',
          })
          return
        }
        setNotice('暂时无法读取进度，正在重新连接…')
      } else if (data.task?.id !== id) {
        setTask({ phase: 'failed', message: '更新会话已变更，请刷新控制台并核对当前版本。' })
        return
      } else {
        if (lost || !data.task.busy) setNotice('')
        lost = 0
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

  async function cancel() {
    if (!task?.cancellable || stopping) return
    setStopping(true)
    setNotice('')
    const result = await post('/panel/v2/cancel', { id: task.id })
    if (!result.ok) setNotice(result.message || '无法取消，请核对当前更新进度。')
    setStopping(false)
  }

  return { task, busy: !!task?.busy, stopping, notice, start, cancel, clear: () => setTask(null) }
}

function size(n: number) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.floor(n / 1024) + ' KB'
}

export function FrameworkUpdate({ update, checkingSince = 0 }) {
  const { stopping, notice, cancel } = update
  const checking = !update.task && !!checkingSince
  const task = update.task || (checking && { phase: 'checking', busy: true, startedAt: checkingSince })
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
      </p>
    )
  const downloading = task.phase === 'download' && !task.retry
  const percent =
    downloading && task.total
      ? Math.min(100, Math.floor((100 * task.received) / task.total))
      : undefined
  const elapsed = Math.max(0, Math.floor(((checking ? now : Date.now()) - task.startedAt) / 1000))
  const label = task.retry ? '正在重试 · 第 ' + task.retry + ' 次' : labels[task.phase]
  const locked = task.id && !task.cancellable && task.phase !== 'cancelling'
  return (
    <section className="ab-update-progress" aria-label="框架更新">
      <div className="ab-update-line">
        <strong role="status">{label}</strong>
        {!checking && <b>{percent === undefined ? 'v' + task.version : percent + '%'}</b>}
      </div>
      <div
        className="ab-update-track"
        role="progressbar"
        aria-label={label}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <i
          className={percent === undefined ? 'pending' : ''}
          style={percent === undefined ? undefined : { width: percent + '%' }}
        />
      </div>
      <div className="ab-update-line ab-small">
        <span>
          {downloading && task.total
            ? size(task.received) + ' / ' + size(task.total)
            : locked
              ? '此阶段无法取消，请等待完成'
              : '已用时 ' + elapsed + ' 秒'}
        </span>
        {downloading && <span>已用时 {elapsed} 秒</span>}
      </div>
      {!checking && notice && <div role="status">{notice}</div>}
      {!checking && !locked && (
        <div className="ab-update-actions">
          <Btn small disabled={!task.cancellable || stopping} onClick={cancel}>
            {stopping || task.phase === 'cancelling' ? '正在取消…' : '取消更新'}
          </Btn>
        </div>
      )}
    </section>
  )
}
