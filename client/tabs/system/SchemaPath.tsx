import React, { useEffect, useId, useRef, useState } from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { DialogSurface } from '../../openaffectui/ui/Modal.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { API, post } from '../../core/api/api.ts'
import { Btn } from '../../core/ui/ui.ts'

export const PickerScope = React.createContext(null)

function EntryIcon({ directory }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
    >
      {directory ? (
        <path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
      ) : (
        <path d="M6 3h8l5 5v13H6ZM14 3v6h5" />
      )}
    </svg>
  )
}

export function SchemaPath({ field, value, onChange, placeholder = '' }) {
  const [open, setOpen] = useState(false)
  const filters: string[] = field.path?.filters || []
  const directories = filters.includes('directory')
  const files = !filters.length || filters.some((f) => f !== 'directory')
  const label = directories ? (files ? '选择文件或目录' : '选择目录') : '选择文件'
  const scope = React.useContext(PickerScope)
  const [picking, setPicking] = useState(false)
  async function pick(directory: boolean) {
    setPicking(true)
    try {
      const result = await post('/modules/schema-files/native-pick', {
        id: scope?.id,
        field: scope?.trail || [field.key],
        current: value,
        directory,
      })
      if (result.ok && result.path) onChange(result.path)
      else if (!result.ok) setOpen(true)
    } finally {
      setPicking(false)
    }
  }
  return (
    <div className="ab-schema-path">
      <Button variant="plain"
        type="button"
        className="ab-btn"
        aria-haspopup="dialog"
        data-empty={!value || String(value).trim() === '' ? '' : undefined}
        disabled={picking}
        onClick={() => pick(directories && !files)}
      >
        <span data-overflow-label="">{value || placeholder || (files ? '选择文件' : label)}</span>
      </Button>
      {directories && files && (
        <Btn small disabled={picking} onClick={() => pick(true)}>
          选择目录
        </Btn>
      )}
      {field.path?.allowCreate && (
        <Btn small disabled={picking} onClick={() => setOpen(true)}>
          上传
        </Btn>
      )}
      {open && (
        <PathDialog
          field={field}
          label={label}
          files={files}
          directories={directories}
          value={value}
          onCancel={() => setOpen(false)}
          onSelect={(path) => {
            onChange(path)
            setOpen(false)
          }}
        />
      )}
    </div>
  )
}

function PathDialog({ field, label, files, directories, value, onSelect, onCancel }) {
  const scope = React.useContext(PickerScope)
  const modal = useRef(null)
  const upload = useRef(null)
  const operation = useRef(null)
  const title = useId()
  const [dir, setDir] = useState(() =>
    (String(value || '').startsWith('data/files/') ? String(value) : '')
      .replace(/^data\/files(?:\/|$)/, '')
      .split('/')
      .slice(0, -1)
      .join('/'),
  )
  const [listing, setListing] = useState(null)
  const [revision, refresh] = useState(0)
  const [creating, setCreating] = useState(false)
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const filters: string[] = field.path?.filters || []
  const url =
    API +
    '/modules/schema-files?' +
    new URLSearchParams({
      id: scope?.id || '',
      instance: scope?.instance || '',
      field: JSON.stringify(scope?.trail || [field.key]),
      dir,
    })
  React.useLayoutEffect(() => {
    const dialog = modal.current
    dialog.showModal()
    return () => {
      operation.current?.abort()
      dialog.close()
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setListing(null)
    setError('')
    async function list() {
      try {
        const result = await (
          await fetch(url, { signal: controller.signal, cache: 'no-store' })
        ).json()
        if (!result.ok) throw Error(result.message)
        if (!controller.signal.aborted)
          setListing({
            url,
            entries: result.entries.sort(
              (a, b) =>
                Number(b.directory) - Number(a.directory) ||
                a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
            ),
          })
      } catch (err) {
        if (!controller.signal.aborted) setError(err.message)
      }
    }
    list()
    return () => controller.abort()
  }, [url, revision])
  const entries = listing?.url === url ? listing.entries : undefined
  function navigate(path) {
    setCreating(false)
    setFolder('')
    setDir(path)
  }
  async function create(action, name, body?) {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setError('')
    try {
      const result = await (
        await fetch(url + '&' + new URLSearchParams({ action, name }), {
          method: 'POST',
          body,
          signal: controller.signal,
        })
      ).json()
      if (controller.signal.aborted) return
      if (!result.ok) throw Error(result.message)
      if (result.path) onSelect(result.path)
      else {
        setCreating(false)
        setFolder('')
        refresh((n) => n + 1)
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err.message)
    } finally {
      operation.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return (
    <DialogSurface
      elementRef={modal}
      className="ab-path-dialog"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault()
        onCancel()
      }}
      onClick={(event) => {
        if (event.target === modal.current) onCancel()
      }}
    >
      <div className="ab-path-body">
        <header className="ab-path-header">
          <Button variant="plain"
            type="button"
            className="ab-btn"
            aria-label="上一级"
            disabled={!dir || busy}
            onClick={() => navigate(dir.split('/').slice(0, -1).join('/'))}
          >
            ‹
          </Button>
          <h3 id={title}>
            从 /{dir} {label}
          </h3>
          <Button variant="plain"
            type="button"
            className="ab-btn ab-path-close"
            aria-label="关闭"
            onClick={onCancel}
          >
            ×
          </Button>
        </header>
        <div className="ab-path-list" aria-label="目录内容">
          {!entries && !error && <p role="status">正在读取目录…</p>}
          {entries?.length === 0 && <p>当前目录没有可选项</p>}
          {entries?.map((entry) => {
            const path = [dir, entry.name].filter(Boolean).join('/')
            return (
              <Button variant="plain"
                type="button"
                key={entry.name}
                disabled={busy}
                className="ab-path-entry"
                aria-current={value === 'data/files/' + path ? 'true' : undefined}
                onClick={() => (entry.directory ? navigate(path) : onSelect('data/files/' + path))}
              >
                <EntryIcon directory={entry.directory} />
                <span>{entry.name}</span>
              </Button>
            )
          })}
        </div>
        {error && (
          <p className="ab-note err" role="alert">
            {error}
          </p>
        )}
        {busy && <p role="status">正在保存…</p>}
        {creating && (
          <div className="ab-path-create">
            <FieldControl
              autoFocus
              className="ab-input"
              placeholder="新目录名称"
              aria-label="新目录名称"
              value={folder}
              disabled={busy}
              onChange={(e) => setFolder(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && folder.trim()) {
                  e.preventDefault()
                  create('mkdir', folder.trim())
                }
              }}
            />
            <Btn disabled={busy || !folder.trim()} onClick={() => create('mkdir', folder.trim())}>
              创建
            </Btn>
          </div>
        )}
        <footer className="ab-path-footer">
          {field.path?.allowCreate && (
            <div className="ab-path-actions">
              {files && (
                <>
                  <input
                    ref={upload}
                    type="file"
                    hidden
                    aria-label={'上传' + field.label}
                    accept={
                      filters.includes('file')
                        ? undefined
                        : filters.filter((f) => f.startsWith('.')).join(',') || undefined
                    }
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      e.target.value = ''
                      if (file) create('upload', file.name, file)
                    }}
                  />
                  <Btn disabled={busy || !entries} onClick={() => upload.current.click()}>
                    上传文件
                  </Btn>
                </>
              )}
              <Btn disabled={busy || !entries} onClick={() => setCreating(!creating)}>
                新建目录
              </Btn>
            </div>
          )}
          <div className="ab-path-actions">
            <Btn onClick={onCancel}>取消</Btn>
            {directories && (
              <Btn
                kind="primary"
                disabled={busy || !entries}
                onClick={() => onSelect(dir ? 'data/files/' + dir : 'data/files')}
              >
                选定当前目录
              </Btn>
            )}
          </div>
        </footer>
      </div>
    </DialogSurface>
  )
}
