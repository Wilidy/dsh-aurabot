import { FlowNumber, VersionText } from '../../core/ui/CountText.tsx'
import React, { useRef, useState } from '../../core/ui/react.ts'
import { DialogSurface } from '../../openaffectui/ui/Modal.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { post } from '../../core/api/api.ts'

interface Result {
  id: string
  ok: boolean
  message?: string
  startError?: string
}

export function MarketUpdates({ items, progress, single, onClose, onUpdated, onLogs, onSettings }) {
  const modal = useRef(null)
  const submitted = useRef(false)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState(single ? { results: [single] } : null)
  React.useLayoutEffect(() => {
    const dialog = modal.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  async function update() {
    if (submitted.current) return
    submitted.current = true
    setRunning(true)
    try {
      const response = await post('/modules/community/update-many', {
        items: items.map(({ id, installed, version, artifact }) => ({ id, from: installed, to: version, sha256: artifact?.sha256 })),
      })
      setResult(response || { message: '未收到更新结果，请刷新市场核对版本' })
      await onUpdated()
    } finally {
      setRunning(false)
    }
  }

  const results = new Map<string, Result>((result?.results || []).map((row) => [row.id, row]))
  const failed = items.filter((item) => !results.get(item.id)?.ok)
  const startFailures = items.filter((item) => results.get(item.id)?.startError)
  const issues = [...failed, ...startFailures]
  const firstInstall = single && !items[0].installed
  let title = '请确认下面的更新列表'
  if (result) {
    title = '更新结果'
    if (failed.length) title = firstInstall ? '安装失败' : failed.length === items.length ? '更新失败' : '部分插件更新失败'
    else if (startFailures.length) title = items.length === 1 ? '更新成功，启动失败' : '更新成功，部分插件启动失败'
  }
  const leave = (fn) => {
    onClose()
    void fn()
  }

  return (
    <DialogSurface
      elementRef={modal}
      aria-labelledby="market-update-title"
      className="ab-dialog ab-market-updates"
      onCancel={(event) => {
        event.preventDefault()
        if (!running) onClose()
      }}
    >
      <h3 id="market-update-title">{title}</h3>
      {result && issues.length > 0 && (
        <div className="ab-market-failure" role="alert">
          {results.size === 0 ? (result.message || '未收到更新结果，请刷新市场核对版本') :
            issues.map((item) => {
              const row = results.get(item.id)
              return <div key={item.id}>
                <strong>{item.name} · v{item.version}</strong>
                <p>{row?.startError ? '已更新，启动失败：' + row.startError :
                  row?.message || '未返回具体原因，请查看日志并核对安装状态。'}</p>
                {row?.startError && (
                  <Button variant="plain" className="ab-btn" disabled={running} onClick={() => leave(() => onSettings(item))}>去配置</Button>
                )}
              </div>
            })}
        </div>
      )}
      {!firstInstall && <table>
        <thead>
          <tr>
            <th scope="col">插件</th>
            <th scope="col">旧版本</th>
            <th aria-label="更新至"></th>
            <th scope="col">新版本</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const row = results.get(item.id)
            return (
              <tr key={item.id}>
                <th scope="row">
                  {item.name}
                  <small>{item.id}</small>
                  {row && <small>{row.startError ? '已更新，启动失败' : row.ok ? '已更新' : '未更新'}</small>}
                </th>
                <td>{item.installed}</td>
                <td aria-hidden="true">→</td>
                <td><VersionText value={item.version} from={item.installed} /></td>
              </tr>
            )
          })}
        </tbody>
      </table>}
      <div role="status">
        {running ? (progress ? '正在更新「' + progress.name + '」…' : '正在更新…') :
          result && !firstInstall && results.size > 0 &&
            <>已更新 <FlowNumber value={items.length - failed.length} /> / <FlowNumber value={items.length} /> 个插件
              {startFailures.length > 0 && <>，其中 <FlowNumber value={startFailures.length} /> 个启动失败</>}</>}
      </div>
      <div className="ab-dialog-actions">
        {result && issues.length > 0 && (
          <Button variant="plain" type="button" className="ab-btn" disabled={running} onClick={() => leave(onLogs)}>查看日志 ↗</Button>
        )}
        <Button variant="plain" type="button" autoFocus className="ab-btn" disabled={running} onClick={onClose}>
          {result ? '关闭' : '取消'}
        </Button>
        {!result && (
          <Button variant="plain" type="button" className="ab-btn primary" disabled={running} onClick={update}>
            {running ? '更新中…' : '确认更新（' + items.length + '）'}
          </Button>
        )}
      </div>
    </DialogSurface>
  )
}
