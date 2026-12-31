import * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import { Dialog } from '../../affectui/Dialog.tsx'
import { API, post } from '../../core/api/api.ts'
import { confirmAction } from '../../core/ui/dialog.ts'
import { Btn } from '../../core/ui/ui.ts'
import type { DiffSummary, openMerge } from './persona-merge.ts'

// Load the editor only when a user asks for a diff. A failed module import needs a new URL on retry.
const editorPath = API + '/modules/persona-merge.js?v='
let editorUrl = editorPath + Date.now().toString(36)
async function loadEditor(): Promise<typeof import('./persona-merge.ts')> {
  try { return await import(editorUrl) }
  catch {
    editorUrl = editorPath + Date.now().toString(36)
    throw Error('对比编辑器加载失败，请重试')
  }
}

export function PersonaCompare({ card, close, saved }) {
  const mount = useRef<HTMLDivElement>(null)
  const editor = useRef<ReturnType<typeof openMerge> | null>(null)
  const version = useRef({ revision: '', market: '', tracked: true })
  const [summary, setSummary] = useState<DiffSummary | null>(null)
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [synced, setSynced] = useState(false)
  const [attempt, retry] = useState(0)
  const [message, setMessage] = useState('')
  const { id, sha256 } = card

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setError('')
    setSummary(null)
    setMessage('')
    setStale(false)
    setSynced(false)
    Promise.all([post('/persona/market/compare', { id, sha256 }, signal), loadEditor()])
      .then(([result, { openMerge }]) => {
        if (signal.aborted || !mount.current) return
        if (!result.ok) return setError(result.message || '无法读取人格文件')
        const { revision, market, tracked } = result
        version.current = { revision, market, tracked }
        editor.current = openMerge(mount.current, result.local, market, summary => {
          setSummary(summary)
          if (summary.dirty) setMessage('')
        })
      })
      .catch(e => { if (!signal.aborted) setError(e.message || '编辑器加载失败') })
    return () => {
      controller.abort()
      editor.current?.destroy()
      editor.current = null
    }
  }, [id, sha256, attempt])

  async function leave(reload = false) {
    if (busy) return
    if (summary?.dirty && !await confirmAction('左侧未保存的编辑将会丢失。', {
      title: reload ? '重新读取文件？' : '放弃本次编辑？',
      accept: reload ? '放弃并重读' : '放弃编辑', destructive: true,
    })) return
    if (reload) retry(value => value + 1)
    else close()
  }

  async function commit(action: 'save' | 'overwrite') {
    const view = editor.current
    if (busy || !view || !summary || stale || (action === 'save' && !summary.dirty)) return
    const { revision, market, tracked } = version.current
    const overwrite = action === 'overwrite'
    if (overwrite && !await confirmAction(
      (tracked ? '' : '本地有同 ID 的人格，未找到它的市场安装记录。') +
      '将用右侧市场版本替换本地的 ' + id + '.md，本地修改和未保存的编辑将丢失。人设图、人格补全和记忆会保留。',
      { title: '覆盖本地人格？', accept: '覆盖本地', destructive: true },
    )) return
    if (editor.current !== view) return
    const raw = overwrite ? market : view.read()
    setBusy(true)
    setError('')
    try {
      const result = await post('/persona/market/resolve', {
        id, sha256, revision, action, ...(overwrite ? {} : { raw }),
      })
      if (editor.current !== view) return
      if (!result.ok) {
        setError(result.message || '保存失败')
        setStale(result.code === 'STALE')
        return
      }
      version.current = { revision: result.revision, market, tracked: tracked || result.synced }
      view.accept(raw)
      setSynced(result.synced)
      setMessage(result.synced ? '已与市场版本一致' : '已保存到本地')
      saved(result.status)
    } finally {
      if (editor.current === view) setBusy(false)
    }
  }

  const blocked = !summary || busy || stale
  const matches = synced && !summary?.dirty
  return <Dialog open data-oa-dialog="" width={1120} className="ab-persona-compare" closeLabel="关闭"
    title={<span className="pc-title">对比更改 <code>{id}.md</code></span>}
    onOpenChange={open => { if (!open) void leave() }}
    onKeyDownCapture={event => {
      if (!event.nativeEvent.isComposing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        event.stopPropagation()
        void commit('save')
      }
    }}
    footer={<>
      <span className="pc-note" role="status">
        {summary?.dirty ? '有未保存的编辑' : message || (summary && (summary.chunks ? summary.chunks + ' 处差异' : '文本内容相同'))}
      </span>
      <Btn disabled={blocked || !!matches} onClick={() => commit('overwrite')}>覆盖本地</Btn>
      <Btn kind="primary" disabled={blocked || !summary?.dirty} onClick={() => commit('save')}>保存本地</Btn>
    </>}>
    <div className="pc-pane">
      <div className="pc-labels">
        <div>本地 <small>可编辑</small>{summary && <b className="pc-remove">−{summary.removed}</b>}</div>
        <div>市场 <small>只读</small>{summary && <b className="pc-add">+{summary.added}</b>}
          <div className="pc-jumps">
            {[false, true].map(next => <button key={String(next)} type="button"
              disabled={!summary?.chunks || busy} aria-label={next ? '下一处差异' : '上一处差异'}
              data-hint={next ? '下一处差异' : '上一处差异'} onClick={() => editor.current?.jump(next)}>
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6"
                strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={next ? 'M4 6l4 4 4-4' : 'M4 10l4-4 4 4'} />
              </svg>
            </button>)}
          </div>
        </div>
      </div>
      <div ref={mount} className="pc-editor" inert={busy || undefined} />
      {!summary && !error && <div className="pc-loading" role="status">正在读取本地和市场版本…</div>}
      {error && <div role="alert" className="pc-error">
        <span>{error}</span>
        {(!summary || stale) && <Btn small onClick={() => leave(true)}>重新读取</Btn>}
      </div>}
    </div>
  </Dialog>
}
