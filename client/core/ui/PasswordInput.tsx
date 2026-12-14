import React, { useEffect, useRef, useState } from './react.ts'
import { isStoredSecret, readPanelSecret } from '../api/secret.ts'

export function PasswordInput(props) {
  return <SecretEditor key={JSON.stringify(props.source) ?? 'local'} {...props} />
}

function SecretEditor({
  source,
  saved,
  value,
  onValue,
  multiline,
  conceal = true,
  renderEditor,
  ...props
}: any) {
  const [visible, show] = useState(false)
  const [loaded, setLoaded] = useState(undefined)
  const [error, setError] = useState('')
  const generation = useRef(0)
  const pending = useRef(null)
  const stored = isStoredSecret(saved, value)
  function hide() {
    generation.current++
    pending.current = null
    show(false)
    setLoaded(undefined)
    setError('')
  }
  useEffect(
    () => () => {
      generation.current++
    },
    [],
  )
  useEffect(() => {
    if (stored) hide()
  }, [stored])
  async function read() {
    if (!stored || loaded !== undefined || pending.current) return
    const id = ++generation.current
    pending.current = id
    try {
      const secret = await readPanelSecret(source)
      if (id === generation.current) {
        setLoaded(secret)
        setError('')
      }
    } catch {
      if (id === generation.current) {
        setError('读取失败，请重试')
        show(false)
      }
    } finally {
      if (id === generation.current) pending.current = null
    }
  }
  const masked = stored && loaded === undefined
  const actual = stored ? loaded : value
  const text = masked ? '••••••••' : String(actual ?? '')
  const label = visible ? '隐藏密码' : '显示密码'
  const Input = multiline && visible ? 'textarea' : 'input'
  return (
    <span
      className="ab-secret-control"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) hide()
      }}
    >
      {renderEditor && visible && !masked ? (
        renderEditor(actual, onValue)
      ) : (
        <Input
          {...props}
          autoComplete="off"
          spellCheck={false}
          data-empty={!stored && (value == null || String(value).trim() === '') ? '' : undefined}
          type={
            Input === 'input' ? (!conceal || (visible && !masked) ? 'text' : 'password') : undefined
          }
          readOnly={masked || !!renderEditor || (multiline && !visible)}
          value={
            renderEditor || (multiline && !visible) ? (actual || masked ? '••••••••' : '') : text
          }
          onFocus={read}
          onChange={(e) => onValue(e.target.value || null)}
        />
      )}
      {conceal && (
        <button
          type="button"
          className="ab-secret-toggle"
          aria-label={label}
          title={label}
          aria-pressed={visible}
          onClick={() => {
            if (visible) hide()
            else {
              show(true)
              void read()
            }
          }}
        >
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
          >
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            {visible && <path d="m3 3 18 18" />}
          </svg>
        </button>
      )}
      {error && <small role="alert">{error}</small>}
    </span>
  )
}
