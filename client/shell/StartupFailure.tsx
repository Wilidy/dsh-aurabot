import React, { useState } from '../core/ui/react.ts'
import { post } from '../core/api/api.ts'
import { Btn } from '../core/ui/ui.ts'
import { RollbackProgress, useRollbackProgress } from './V1Rollback.tsx'

// 插件在启动早期失败时，后端只挂了最小面板：这里显示真实原因，
// 并提供重新检查和回退到 V1 两个出路，不再让用户看着空白页反复重试。
export function StartupFailure({ failure, retry }) {
  const [task, setTask] = useState(failure.rollback || null)
  const [confirming, setConfirming] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  useRollbackProgress(!!task?.busy, setTask)
  const restart = async () => {
    setSubmitting(true)
    try {
      const r = await post('/panel/startup/retry', {})
      if (r.ok === false) setTask({ message: r.message || '未能重新启动，请重启 DSH。' })
      else setTimeout(retry, 800)
    } finally {
      setSubmitting(false)
    }
  }
  const rollback = async () => {
    setSubmitting(true)
    try {
      const r = await post('/panel/v1/rollback', { confirm: true, verify: 'rollback' })
      setTask(r.ok && r.rollback ? r.rollback : { message: r.message || '未能启动回退。' })
      setConfirming(false)
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <div className="ab-grid" role="alert">
      <b>AuraBot 没能启动：{failure.message}</b>
      {failure.hint && <span>{failure.hint}</span>}
      {task?.busy ? (
        <RollbackProgress task={task} />
      ) : task?.restart ? (
        <p role="status">V1 已安装，请重启 DeepSeek Harness 以加载 V1。</p>
      ) : (
        <>
          {task?.message && <p className="ab-note warn">{task.message}</p>}
          {confirming ? (
            <div className="ab-flex">
              <span className="ab-small">
                会安装 V1 最新正式版并重载插件。V1 原来的数据还在，V2 的数据不会同步过去。
              </span>
              <Btn kind="ghost" disabled={submitting} onClick={() => setConfirming(false)}>
                取消
              </Btn>
              <Btn kind="danger" disabled={submitting} onClick={rollback}>
                确认回退
              </Btn>
            </div>
          ) : (
            <div className="ab-flex">
              <Btn small kind="primary" disabled={submitting} onClick={restart}>
                处理好了，重新启动
              </Btn>
              <Btn small onClick={() => setConfirming(true)}>
                回退到 V1
              </Btn>
            </div>
          )}
        </>
      )}
    </div>
  )
}
