import React, { useState } from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { get, post } from '../../core/api/api.ts'
import { confirmAction } from '../../core/ui/dialog.ts'
import { Btn, Card } from '../../core/ui/ui.ts'

const endpoint = '/data/v2-beta'
const phrase = '清理 V2 测试版数据'

export function BetaResidue({ dirty, toast }) {
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [stopped, setStopped] = useState(false)
  const [text, setText] = useState('')
  const reset = () => {
    setConfirming(false)
    setStopped(false)
    setText('')
  }
  async function scan() {
    if (busy) return
    setBusy(true)
    reset()
    try {
      const response = await get(endpoint)
      setResult(response)
    } finally {
      setBusy(false)
    }
  }
  async function archive() {
    if (!stopped || text !== phrase || !result?.ticket || dirty || busy) return
    if (!(await confirmAction(
      '将以下旧 Beta 目录整体移至同级归档？\n\n' + result.path +
      '\n\n归档会包含该目录中的账号、配置、聊天记录和备份。旧版启动时将无法直接读取原数据。请妥善保管归档。',
      { title: '确认清理旧 Beta 目录', accept: '移至归档', destructive: true },
    ))) return
    setBusy(true)
    try {
      const response = await post(endpoint, {
        action: 'archive', ticket: result.ticket, stopped, confirmation: text,
      })
      reset()
      toast(response.message, response.ok ? 'ok' : 'err')
      if (!response.ok) return setResult(response)
      setResult({ ...result, status: 'absent', ticket: '', folders: [],
        archives: [response.archive, ...result.archives], message: response.message })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card title="V2 测试版数据"
      desc="旧 Beta 的 v2 目录与 Canvas 的 canvas、Dive 的 dive、正式版和 Candy 的 harbor 分开存放。检测只读，不会迁移数据。">
      <Btn small disabled={busy} onClick={scan}>
        {busy ? '处理中…' : result ? '重新检测' : '检测 V2 测试版数据'}
      </Btn>
      {result && <div className="ab-grid ab-small" style={{ marginTop: 12, overflowWrap: 'anywhere' }}>
        <div role="status" className={result.ok && result.status === 'absent' ? 'ab-note' : 'ab-note warn'}>
          {result.message}
        </div>
        {result.ok && <>
          <div>检查位置　<code>{result.path}</code></div>
          <div>当前数据　<code>{result.active}</code></div>
          {!!result.folders.length && <div>已识别目录　{result.folders.join('、')}</div>}
          {result.mixed && <div className="ab-note warn">
            <code>{result.mixed}</code> 中还有早期 V2 布局标记。此处可能混有 V1 数据，请单独核对，面板不会清理该位置。
          </div>}
          {!!result.archives.length && <details open>
            <summary>保留的旧 Beta 归档（{result.archives.length}）</summary>
            {result.archives.map(path => <p key={path}><code>{path}</code></p>)}
            <p>需要恢复时，请先停止旧版，确认原位置不存在 v2 目录，再将归档中的 v2 文件夹移回检查位置。请勿覆盖已有目录。</p>
          </details>}
          {result.status === 'ready' && <>
            <div>清理仅将旧目录移到同级归档，保留全部文件，仍占用原有磁盘空间。</div>
            {dirty ? <p>请先保存或撤销当前设置，再清理旧数据。</p> : confirming ? <>
              <label className="ab-flex">
                <input type="checkbox" checked={stopped} disabled={busy}
                  onChange={e => setStopped(e.currentTarget.checked)} />
                已关闭旧 Beta，确认此目录没有其他应用或工作区在使用
              </label>
              <label>输入「{phrase}」以确认
                <FieldControl className="ab-input" value={text} disabled={busy} autoComplete="off"
                  onChange={e => setText(e.currentTarget.value)} />
              </label>
              <div className="ab-flex">
                <Btn small disabled={busy} onClick={reset}>取消</Btn>
                <Btn small kind="danger" disabled={busy || !stopped || text !== phrase} onClick={archive}>
                  确认清理
                </Btn>
              </div>
            </> : <div><Btn small kind="danger" disabled={busy} onClick={() => setConfirming(true)}>{phrase}</Btn></div>}
          </>}
        </>}
      </div>}
    </Card>
  )
}
