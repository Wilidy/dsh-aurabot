import { confirmAction } from '../../../../client/core/ui/dialog.ts'
import React, { useState } from '../../../../client/core/ui/react.ts'
import { API, post } from '../../../../client/core/api/api.ts'
import { Btn, Card } from '../../../../client/core/ui/ui.ts'

export function VoiceImport({ s, toast, onChange, go }) {
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState('')
  const upload = async (files) => {
    for (const file of [...files]) {
      if (!/\.(zip|pth|index|ckpt)$/i.test(file.name)) {
        toast('「' + file.name + '」不是 .zip / .pth / .index / .ckpt', 'err')
        continue
      }
      setBusy('正在导入「' + file.name + '」（' + Math.round(file.size / 1024 / 1024) + 'MB）…')
      const r = await fetch(API + '/song/import?name=' + encodeURIComponent(file.name), {
        method: 'POST',
        body: file,
      })
        .then((x) => x.json())
        .catch((e) => ({ ok: false, message: '上传失败：' + e.message }))
      toast(r.message, r.ok ? 'ok' : 'err')
    }
    setBusy('')
    onChange()
  }
  const pick = () => {
    const inp = document.createElement('input')
    inp.type = 'file'
    inp.multiple = true
    inp.accept = '.zip,.pth,.index,.ckpt'
    inp.onchange = () => inp.files && upload(inp.files)
    inp.click()
  }
  return (
    <Card
      title="音色模型"
      desc="插件不自带音色。把你有权使用的 RVC 模型导进来：.pth（可以带 .index），或者装着它们的 zip。只存在本机。接入其他换声接口时，请在所在分组添加相应插件。"
    >
      <div
        className={'ab-drop' + (over ? ' over' : '')}
        role="button"
        tabIndex={0}
        onClick={pick}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && pick()}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          upload(e.dataTransfer.files)
        }}
      >
        {busy ? (
          <span>
            <i className="ab-spin" />
            {' ' + busy}
          </span>
        ) : (
          <span>把 .zip / .pth / .index 拖到这里，或者点击选择文件</span>
        )}
      </div>
      {s.parts && !s.parts.separatorModel && (s.separatorLinks || []).length ? (
        <div className="ab-note song-section">
          <b>人声分离模型下不动？</b>
          {
            ' 安装时会自动试好几个源（断了能接着下，太慢会换源）。实在不行，用浏览器或下载工具下好下面任一个（约 640 MB，是同一个文件），拖进上面这个框就行，插件会核对文件对不对：'
          }
          {(s.separatorLinks || []).map((u) => (
            <div key={u} className="ab-flex song-detail">
              <code className="ab-small song-download-url">{u}</code>
              <Btn
                small
                kind="ghost"
                onClick={() => {
                  navigator.clipboard.writeText(u)
                  toast('复制了', 'ok')
                }}
              >
                复制
              </Btn>
            </div>
          ))}
        </div>
      ) : null}
      {s.voices.length && !s.enabled ? (
        <div className="ab-note warn song-section">
          音色导入好了，但翻唱开关还没开（这一页最上面），打开并保存后ta才会唱。
        </div>
      ) : null}
      {s.voices.length === 0 ? (
        <div className="ab-muted ab-small song-options">还没有音色。</div>
      ) : (
        <div className="ab-list song-section">
          {s.voices.map((v) => (
            <div key={v.id} className="ab-li">
              <div className="body">
                <b>{v.id}</b>
                {v.hasIndex ? <span className="ab-muted ab-small">{' · 带 index'}</span> : null}
              </div>
              <Btn
                small
                kind="ghost"
                onClick={async () => {
                  if (!(await confirmAction('删掉音色「' + v.id + '」？'))) return
                  const r = await post('/song/voice/delete', { id: v.id })
                  toast(r.message, r.ok ? 'ok' : 'err')
                  onChange()
                }}
              >
                删除
              </Btn>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}
