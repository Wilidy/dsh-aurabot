import { SaveBar } from '../../../../client/core/ui/SaveBar.tsx'
import { confirmAction } from '../../../../client/core/ui/dialog.ts'
import React, { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { AreaControl, FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { DialogSurface } from '../../../../client/openaffectui/ui/Modal.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { API, post } from '../../../../client/core/api/api.ts'
import { Btn, cx } from '../../../../client/core/ui/ui.ts'

export function StickerCell({
  it,
  captioning,
  scoped,
  onChanged,
  onDeleted,
  onEdited,
  toast,
  picking,
  selected,
  onToggle,
  onPick,
}) {
  const modal = useRef(null)
  const press = useRef(null)
  const held = useRef(false)
  const stop = () => clearTimeout(press.current)
  useEffect(() => stop, [])

  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(null)
  const [hint, setHint] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fields = {
    name: '名称',
    description: '画面描述',
    subject: '角色或主体',
    category: '用途或情绪',
    tags: '标签（空格分隔）',
  }
  const outside = useRef(false)
  function isOutside(e) {
    if (e.target !== e.currentTarget) return false
    const rect = e.currentTarget.getBoundingClientRect()
    return (
      e.clientX < rect.left ||
      e.clientX >= rect.right ||
      e.clientY < rect.top ||
      e.clientY >= rect.bottom
    )
  }
  const complete = Boolean(it.edited || (it.description && it.category))
  const status = captioning ? '正在 AI 补全中' : complete ? '已补全' : '待补全'
  const original = {
    name: it.name || '',
    description: it.description || '',
    subject: it.subject || '',
    category: it.category || '',
    tags: (it.tags || []).join(' '),
    expected: it.edited || it.revision || '',
  }
  const values = draft || original
  const changed = !!draft && Object.keys(fields).some(key => values[key] !== original[key])
  useEffect(() => {
    if (!open) return
    const dialog = modal.current
    dialog.showModal()
    return () => dialog.close()
  }, [open])
  const close = () => {
    setOpen(false)
    setDraft(null)
    setHint('')
    setError('')
  }
  async function save(ai: boolean) {
    if (busy || captioning || !open) return
    setBusy(true)
    try {
      const body = ai
        ? { hint: hint.trim(), expected: values.expected }
        : {
            expected: values.expected,
            ...Object.fromEntries(Object.keys(fields)
              .filter(key => values[key] !== original[key])
              .map(key => [key, key === 'tags' ? values.tags.split(/[\s,，、#]+/).filter(Boolean) : values[key]])),
          }
      const r = await post(scoped('/sticker/rename'), { md5: it.md5, ...body })
      if (!r.ok) return setError(r.message || '无法修改表情')
      if (onEdited) onEdited(it.md5, r.item)
      else onChanged()
      close()
      toast('已更新这张表情', 'ok')
    } catch {
      setError('未能保存，请检查连接后重试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button variant="plain"
        type="button"
        className={cx('ab-sticker', picking && 'pick', selected && 'on')}
        disabled={busy}
        aria-pressed={picking ? selected : undefined}
        title={picking ? selected ? '取消选择表情' : '选择表情' : '查看表情详情 · ' + status}
        onPointerDown={(e) => {
          held.current = false
          if (picking || e.button !== 0) return
          press.current = setTimeout(() => {
            held.current = true
            onPick()
          }, 500)
        }}
        onPointerLeave={stop}
        onPointerUp={stop}
        onPointerCancel={stop}
        onContextMenu={(e) => e.preventDefault()}
        onClick={() => {
          if (held.current) {
            held.current = false
            return
          }
          if (picking) return onToggle(it.md5)
          setError('')
          setOpen(true)
        }}
      >
        <img
          src={API + scoped('/sticker/image?md5=' + it.md5)}
          draggable={false}
          alt={it.description || it.name || '表情'}
          loading="lazy"
        />
        {picking && <span className="ck">{selected ? '✓' : ''}</span>}
        <strong className="nm">
          {captioning ? status : it.name || status}
        </strong>
      </Button>
      {open && (
        <DialogSurface
          elementRef={modal}
          className="ab-dialog sticker-details"
          aria-label="编辑表情标注"
          onKeyDown={event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
              event.preventDefault()
              event.stopPropagation()
              if (changed) void save(false)
            }
          }}
          onCancel={(e) => {
            e.preventDefault()
            close()
          }}
          onPointerDown={(e) => {
            outside.current = isOutside(e)
          }}
          onClick={(e) => {
            if (outside.current && isOutside(e)) close()
          }}
        >
          <div className="sticker-detail-header">
            <span role="status">
              {captioning && <i className="ab-spin" />}
              {it.personaNamed && !captioning ? '已按当前人格命名' : status}
            </span>
            <Button variant="plain"
              type="button"
              className="sticker-close"
              aria-label="关闭表情详情"
              onClick={close}
            >
              ×
            </Button>
          </div>
          {changed && !captioning && <SaveBar save={() => save(false)} busy={busy}
            discard={() => { setDraft(null); setError('') }} />}
          <div className="sticker-editor">
            <img src={API + scoped('/sticker/image?md5=' + it.md5)} alt={it.name || '表情'} />
            {captioning ? (
              <p className="ab-small">补全后会自动显示名称、描述和标签。关闭窗口不会中断补全。</p>
            ) : (
              <>
                {error && (
                  <p role="alert" className="sticker-warning">
                    {error}
                  </p>
                )}
                {Object.entries(fields).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <FieldControl
                      className="ab-input"
                      value={values[key]}
                      disabled={busy}
                      maxLength={
                        { name: 12, description: 80, subject: 24, category: 12 }[key] || 60
                      }
                      onChange={(e) => setDraft({ ...values, [key]: e.target.value })}
                    />
                  </label>
                ))}
                <label>
                  按已保存的标注纠正
                  <AreaControl
                    className="ab-input"
                    rows={2}
                    maxLength={300}
                    placeholder="例如，抱着礼盒的是米雪儿"
                    value={hint}
                    disabled={busy}
                    onChange={(e) => setHint(e.target.value)}
                  />
                </label>
                <Btn small disabled={!hint.trim() || busy} onClick={() => save(true)}>
                  {busy ? '处理中…' : 'AI 纠正这张'}
                </Btn>
                <Button variant="plain"
                  type="button"
                  className="ab-btn sm danger"
                  disabled={busy}
                  onClick={async () => {
                    if (!(await confirmAction('删除这张本地表情，并尝试同步删除平台收藏？'))) return
                    setBusy(true)
                    const r = await post(scoped('/sticker/delete'), { md5: it.md5 }).finally(() =>
                      setBusy(false),
                    )
                    if (!r.ok) return setError(r.message || '删除失败')
                    toast(r.message || '本地已删除', r.partial ? 'err' : 'ok')
                    close()
                    if (onDeleted) onDeleted(it.md5)
                    else onChanged()
                  }}
                >
                  删除表情
                </Button>
              </>
            )}
          </div>
        </DialogSurface>
      )}
    </>
  )
}
