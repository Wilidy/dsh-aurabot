import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { MergeView, goToNextChunk, goToPreviousChunk } from '@codemirror/merge'
import { EditorState, type Text } from '@codemirror/state'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'

const normalize = (raw: string) => raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')

function lines(doc: Text, from: number, to: number) {
  if (from >= to) return 0
  return doc.lineAt(Math.min(doc.length, to - 1)).number - doc.lineAt(from).number + 1
}

export interface DiffSummary {
  removed: number
  added: number
  chunks: number
  dirty: boolean
}

export function openMerge(
  parent: HTMLElement,
  local: string,
  market: string,
  notify: (summary: DiffSummary) => void,
) {
  let saved = local
  let previous: DiffSummary | undefined
  const shared = [
    lineNumbers(), EditorView.lineWrapping, EditorState.tabSize.of(2),
    // Recompute once both sides have measured wrapping and virtualized lines. An immediate
    // measurement during either editor's update would use stale heights from its sibling.
    EditorView.updateListener.of(update => {
      if (!update.docChanged && (update.viewportChanged || update.geometryChanged)) view.reconfigure({})
    }),
  ]
  const view = new MergeView({
    parent,
    a: {
      doc: normalize(saved),
      extensions: [
        ...shared, history(), keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.contentAttributes.of({ 'aria-label': '本地人格文件', spellcheck: 'false' }),
        EditorView.updateListener.of(update => { if (update.docChanged) report() }),
      ],
    },
    b: {
      doc: normalize(market),
      extensions: [
        ...shared, EditorState.readOnly.of(true), EditorView.editable.of(false),
        EditorView.contentAttributes.of({ 'aria-label': '市场人格文件', 'aria-readonly': 'true', tabindex: '0' }),
      ],
    },
    revertControls: 'b-to-a',
    renderRevertControl() {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = '←'
      button.title = '将这段市场内容应用到左侧'
      button.setAttribute('aria-label', button.title)
      // MergeView handles pointer presses on mousedown. Forward keyboard activation too.
      button.addEventListener('click', event => {
        if (!event.detail) button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      })
      return button
    },
  })
  // The dialog scales from its trigger. CodeMirror caches scaled line heights until a
  // resize, which would leave the two columns offset after the animation finishes.
  const opening = parent.closest('.ui-dlg__panel')?.getAnimations?.()
  if (opening?.length) void Promise.allSettled(opening.map(animation => animation.finished)).then(() => {
    if (!view.dom.isConnected) return
    view.a.requestMeasure()
    view.b.requestMeasure()
    view.reconfigure({})
  })
  let baseline = view.a.state.doc
  function report() {
    let removed = 0, added = 0
    for (const chunk of view.chunks) {
      removed += lines(view.a.state.doc, chunk.fromA, chunk.toA)
      added += lines(view.b.state.doc, chunk.fromB, chunk.toB)
    }
    const chunks = view.chunks.length
    const dirty = !view.a.state.doc.eq(baseline)
    if (previous && previous.removed === removed && previous.added === added &&
        previous.chunks === chunks && previous.dirty === dirty) return
    previous = { removed, added, chunks, dirty }
    notify(previous)
  }
  report()
  return {
    read() {
      const text = view.a.state.doc.toString()
      if (view.a.state.doc.eq(view.b.state.doc)) return market
      const prefix = saved.startsWith('\uFEFF') ? '\uFEFF' : ''
      return prefix + (saved.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text)
    },
    accept(raw: string) {
      saved = raw
      const doc = normalize(raw)
      if (doc !== view.a.state.doc.toString()) {
        view.a.dispatch({ changes: { from: 0, to: view.a.state.doc.length, insert: doc } })
      }
      baseline = view.a.state.doc
      report()
    },
    jump(forward: boolean) {
      if (!(forward ? goToNextChunk : goToPreviousChunk)(view.a) && view.chunks.length) {
        view.a.dispatch({ effects: EditorView.scrollIntoView(view.chunks[0].fromA, { y: 'center' }) })
      }
    },
    destroy() { view.destroy() },
  }
}
