import React from './react.ts'
import { Btn } from './ui.ts'

export function SaveBar({ save, discard, busy = false }) {
  return (
    <div className="ab-savebar-anchor">
      <div className="ab-savebar" role="region" aria-label="未保存的更改" aria-busy={busy}>
        <span className="msg">有改动还没保存</span>
        <span className="ab-muted ab-small">
          <span className="ab-kbd">Ctrl</span> + <span className="ab-kbd">S</span>
        </span>
        <Btn kind="ghost" disabled={busy} onClick={discard}>撤销</Btn>
        <Btn kind="primary" disabled={busy} onClick={() => save()}>
          {busy ? '保存中…' : '保存设置'}
        </Btn>
      </div>
    </div>
  )
}
