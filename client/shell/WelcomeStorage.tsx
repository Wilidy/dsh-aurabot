import React, { useRef, useState } from '../core/ui/react.ts'
import { post } from '../core/api/api.ts'
import { Btn } from '../core/ui/ui.ts'
import { DialogSurface } from '../openaffectui/ui/Modal.tsx'
import { FieldControl } from '../openaffectui/ui/FieldControl.tsx'
import styles from './welcome-appearance.css'

export function WelcomeStorage({ setup, next }) {
  const dialog = useRef(null)
  const [directory, setDirectory] = useState(setup.directory)
  const [manual, setManual] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const path = directory.trim().replace(/[\\/]+$/, '')
  React.useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [])

  const pick = async () => {
    setError('')
    setBusy('pick')
    const result = await post('/panel/storage/pick')
    setBusy('')
    if (result.cancelled) return
    if (result.ok && result.path) {
      setDirectory(result.path)
      setManual(false)
    } else {
      setManual(true)
      setError(result.fallback ? '无法打开系统选择器，请手动输入文件夹的绝对路径。' : result.message)
    }
  }
  const confirm = async () => {
    if (busy || !path) return
    setError('')
    setBusy('save')
    const result = await post('/panel/storage/select', { directory: directory.trim() })
    if (result.ok) next()
    else {
      setBusy('')
      setError(result.message || '无法保存，请检查目录权限后重试。')
    }
  }
  return (
    <DialogSurface elementRef={dialog} className="ab-welcome-appearance ab-storage"
      aria-labelledby="ab-storage-title" onCancel={event => event.preventDefault()}>
      <style>{styles}</style>
      <header>
        <h2 id="ab-storage-title">设定数据文件夹</h2>
        <p>设定你的数据文件夹以后，所有的插件数据都会存在这里。</p>
      </header>
      <section className="ab-welcome-options ab-migrate">
        <div className="ab-storage-path">
          {manual ? (
            <label>宿主机上的绝对路径
              <FieldControl className="ab-input" value={directory} autoFocus spellCheck={false}
                placeholder={setup.directory} disabled={!!busy}
                onChange={event => { setDirectory(event.target.value); setError('') }}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) void confirm()
                }} />
            </label>
          ) : <small>{directory === setup.directory ? '默认位置' : '所选位置'}</small>}
          {path && <code dir="ltr">{path + setup.sep + setup.folder}</code>}
          <div className="ab-storage-actions">
            <Btn disabled={!!busy} onClick={pick}>{busy === 'pick' ? '等待宿主机选择…' : '选择文件夹'}</Btn>
            {!manual && <Btn disabled={!!busy} onClick={() => setManual(true)}>我无法选择文件夹</Btn>}
            {(manual || directory !== setup.directory) && (
              <Btn disabled={!!busy} onClick={() => {
                setDirectory(setup.directory)
                setManual(false)
                setError('')
              }}>恢复默认</Btn>
            )}
          </div>
        </div>
        {error && <div role="alert" className="ab-v1-warning">{error}</div>}
        <small>确认后会在所选位置创建 {setup.folder} 子目录，再检查原位置是否有 V1 数据。</small>
      </section>
      <footer>
        <Btn kind="primary" disabled={!!busy || !path} onClick={confirm}>
          {busy === 'save' ? '正在初始化…' : '确认并继续'}
        </Btn>
      </footer>
    </DialogSurface>
  )
}
