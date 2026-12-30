import React, { useEffect, useRef, useState } from '../../../../client/core/ui/react.ts'
import { API, post } from '../../../../client/core/api/api.ts'
import { Btn } from '../../../../client/core/ui/ui.ts'
import { DialogSurface } from '../../../../client/openaffectui/ui/Modal.tsx'

export function NamingPreview({ scoped, ids, close, applied }) {
  const dialog = useRef(null)
  const abort = useRef(null)
  const [rows, setRows] = useState(null)
  const [name, setName] = useState('')
  const [ruleVersion, setRuleVersion] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [excluded, exclude] = useState([])
  const selected = rows?.filter(row => row.token && !excluded.includes(row.md5)) || []
  const missing = rows?.filter(row => row.missing) || []
  const preview = scoped('/sticker/naming-preview')
  useEffect(() => {
    const el = dialog.current
    const controller = new AbortController()
    abort.current = controller
    el.showModal()
    void post(preview, { md5s: ids }, controller.signal).then(r => {
      if (controller.signal.aborted) return
      if (!r.ok) return setError(r.message || '暂时无法预览')
      setName(r.persona)
      setRuleVersion(r.ruleVersion)
      setRows(r.rows)
    })
    return () => {
      controller.abort()
      el.close()
    }
  }, [preview, ids])

  const inspect = async () => {
    const { signal } = abort.current
    setError('')
    for (const [index, item] of missing.entries()) {
      if (signal.aborted) return
      setBusy('正在识别 ' + (index + 1) + '/' + missing.length)
      const r = await post(preview, { md5s: [item.md5], inspect: true, ruleVersion }, signal)
      if (signal.aborted) return
      if (!r.ok || r.ruleVersion !== ruleVersion) {
        setError(r.message || '人格已变化，请重新预览')
        break
      }
      setRows(prev => prev.map(row => row.md5 === item.md5
        ? r.rows[0] || { ...item, missing: false, reason: '表情已移除' } : row))
    }
    setBusy('')
  }
  const apply = async () => {
    if (!selected.length || busy) return
    setError('')
    setBusy('正在保存')
    const { signal } = abort.current
    const r = await post(scoped('/sticker/naming-apply'), { tokens: selected.map(i => i.token) }, signal)
    if (signal.aborted) return
    setBusy('')
    if (!r.ok) return setError(r.message || '未能保存')
    applied(r)
  }
  const cancel = () => { if (busy !== '正在保存') close() }
  return <DialogSurface elementRef={dialog} className="ab-dialog sticker-naming-preview"
    aria-label="预览人格命名" onCancel={e => { e.preventDefault(); cancel() }}>
    <h3>预览人格命名{name && ' · ' + name}</h3>
    {error && <p role="alert" className="ab-dialog-validation">{error}</p>}
    {!error && !rows && <p role="status">正在读取标注…</p>}
    {rows && <>
      <p className="ab-small">仅对当前人格生效，原图和画面描述保持不变。{missing.length > 0 &&
        '补识别会将缺少依据的图片提交给视觉模型，可能产生费用。'}</p>
      <div className="ab-name-list">
        {rows.map(item => <label key={item.md5}>
          <input type="checkbox" disabled={!item.token || busy === '正在保存'}
            checked={!!item.token && !excluded.includes(item.md5)}
            onChange={() => exclude(prev => prev.includes(item.md5)
              ? prev.filter(id => id !== item.md5) : [...prev, item.md5])} />
          <img src={API + scoped('/sticker/image?md5=' + item.md5)} loading="lazy" alt="" />
          <span>
            <span className="ab-name-change">
              <span>{item.before}</span>
              {item.token && <strong>→ {item.after}</strong>}
            </span>
            <small className="ab-muted">{item.reason || [item.subject, ...(item.tags || [])].join(' · ')}</small>
          </span>
        </label>)}
        {!rows.length && <p>所选表情已经移除。</p>}
      </div>
    </>}
    <div className="ab-dialog-actions">
      {busy && <span role="status" className="ab-small ab-muted">{busy}</span>}
      {!busy && !!missing.length &&
        <Btn small kind="ghost" onClick={inspect}>补识别 {missing.length} 张</Btn>}
      <Btn small kind="ghost" disabled={busy === '正在保存'} onClick={cancel}>{busy ? '关闭' : '取消'}</Btn>
      <Btn small kind="primary" disabled={!!busy || !selected.length} onClick={apply}>
        应用 {selected.length} 张
      </Btn>
    </div>
  </DialogSurface>
}
