import React, { useEffect, useRef, useState } from '../core/ui/react.ts'
import { DialogSurface } from '../openaffectui/ui/Modal.tsx'
import { Btn } from '../core/ui/ui.ts'
import { get } from '../core/api/api.ts'
import styles from './welcome-appearance.css'

const key = 'aurabot.v1.import'
export function savedV1Job() {
  try { return sessionStorage.getItem(key) || '' } catch { return '' }
}
export function rememberV1Job(id: string) {
  try {
    if (id) sessionStorage.setItem(key, id)
    else sessionStorage.removeItem(key)
  } catch {}
}

export function V1ImportProgress({ id, refresh, toast, done }) {
  const dialog = useRef(null)
  const [report, setReport] = useState(null)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    let timer
    let failures = 0
    async function poll() {
      const status = await get('/panel/v1/import-status', signal)
      if (signal.aborted) return
      if (!status?.ok) {
        if (++failures < 3) timer = setTimeout(poll, 2000)
        else setReport({ retry: true, issues: ['无法读取后台任务进度，导入可能仍在进行。请重新检查。'] })
        return
      }
      failures = 0
      const job = status.job
      if (job?.id !== id) {
        setReport({ issues: ['未找到上次导入的结果。请在「备份」中重新检测 V1 数据，核对需要补导的项目。'] })
        return
      }
      if (job.running) {
        timer = setTimeout(poll, 1200)
        return
      }
      try { await refresh() } catch {
        job.issues.push('控制台刷新失败，请手动刷新后查看结果。')
      }
      if (signal.aborted) return
      if (job.issues.length) setReport(job)
      else {
        toast('V1 导入完成。' + job.summary, 'ok')
        done()
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [id, attempt])

  React.useLayoutEffect(() => {
    if (!report) return
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [report])
  if (!report) return null
  return <DialogSurface elementRef={dialog} className="ab-welcome-appearance ab-v1"
    aria-labelledby="ab-import-report" onCancel={e => { e.preventDefault(); done() }}>
    <style>{styles}</style>
    <header><h2 id="ab-import-report">{report.retry ? '无法获取导入进度' : 'V1 导入有未完成的项目'}</h2></header>
    <section className="ab-welcome-options ab-migrate">
      {report.summary && <p>{report.summary}</p>}
      <ul role="alert">{report.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>
      <p>V1 原件仍保留。可稍后在「备份」中重新导入。</p>
    </section>
    <footer>
      {report.retry && <Btn onClick={() => { setReport(null); retry(n => n + 1) }}>重新检查</Btn>}
      <Btn kind="primary" onClick={done}>知道了</Btn>
    </footer>
  </DialogSurface>
}
