import React from '../../../core/ui/react.ts'
import { useState, useEffect } from '../../../core/ui/react.ts'
import { get, post } from '../../../core/api/api.ts'
import { copy } from '../../../core/ui/format.ts'
import { Btn, Card, Empty, Row, Switch, useField } from '../../../core/ui/ui.ts'
import { ScriptTakeover } from '../../../core/ui/script-takeover.ts'
import styles from './panel.css'
function LocalApi({ draft, setDraft, toast }) {
  const f = useField(draft, setDraft)
  const [st, setSt] = useState(null)
  const [busy, setBusy] = useState('')
  const [deleting, setDeleting] = useState(null)
  const [img, setImg] = useState('')
  const load = () =>
    get('/local/status').then((r) => {
      if (r.ok) setSt(r)
    })
  useEffect(() => {
    load()
    const refresh = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [])
  const act = async (path, slot, label, extra = {}) => {
    setBusy(slot + label)
    const r = await post(path, { slot, ...extra })
    setBusy('')
    toast(r.message, r.ok ? 'ok' : 'err')
    if (r.image) setImg(r.image)
    load()
  }
  return (
    <div className="ab-grid">
      <style>{styles}</style>
      <Card
        title="本地接口"
        desc="把下列文件放入脚本目录即可启用对应服务。可以自行编辑模板，也可以使用社区插件提供的脚本。移除文件后，框架恢复使用其他可用服务。"
      >
        <div className="ab-flex">
          <code className="ab-small ab-script-directory">{st ? st.dir : '…'}</code>
          <Btn small onClick={load}>刷新</Btn>
          <Btn small disabled={!st?.dir} onClick={() => copy(st.dir, toast)}>
            复制目录
          </Btn>
          <Btn small onClick={() => post('/local/open').then((r) => toast(r.message))}>
            打开文件夹
          </Btn>
        </div>
      </Card>
      {!st ? (
        <Empty icon="⏳" text="加载中…" />
      ) : (
        st.list.map((x) => (
          <Card
            key={x.slot}
            title={x.title + '（' + x.file + '）'}
            right={
              <Switch
                on={x.active}
                label={x.title}
                disabled={!!busy}
                onChange={(on) => (on ? act('/local/template', x.slot, 't') : setDeleting(x))}
              />
            }
          >
            <div className="ab-flex" style={{ marginBottom: 8 }}>
              {x.active ? (
                <ScriptTakeover script={x} />
              ) : (
                <span className="ab-muted">尚未安装脚本</span>
              )}
              {x.last && (
                <span className="ab-small">
                  {'上次' + (x.last.ok ? '成功，' : '出错：') + x.last.message}
                </span>
              )}
            </div>
            <div className="ab-flex">
              {x.active ? (
                <Btn small disabled={!!busy} onClick={() => setDeleting(x)}>
                  删除此自定义脚本
                </Btn>
              ) : (
                <Btn small disabled={!!busy} onClick={() => act('/local/template', x.slot, 't')}>
                  生成模板
                </Btn>
              )}
              <Btn small onClick={() => copy(x.prompt, toast)}>
                复制给 DSH 的话
              </Btn>
              {x.active && (x.slot === 'tts' || x.slot === 'image') && (
                <Btn small disabled={!!busy} onClick={() => act('/local/test', x.slot, 'x')}>
                  {busy === x.slot + 'x' ? '正在试…' : '试一下'}
                </Btn>
              )}
            </div>
            {deleting?.slot === x.slot && (
              <div role="alert" className="ab-flex">
                <span>注意：删除可能导致此服务功能丢失。将删除 {x.file}。</span>
                <Btn small onClick={() => setDeleting(null)}>
                  取消
                </Btn>
                <Btn
                  small
                  disabled={!!busy}
                  onClick={() => {
                    setDeleting(null)
                    act('/local/delete', x.slot, 'd', { digest: deleting.digest, confirmed: true })
                  }}
                >
                  确认删除
                </Btn>
              </div>
            )}
            {x.slot === 'video' ? (
              <Row label="最多等多久（分钟）" hint="超过设定时长仍未生成时，结束本次请求。">
                {f.num('local.videoTimeoutMin', { min: 1 })}
              </Row>
            ) : null}
            {x.slot === 'image' && img ? (
              <img
                src={'data:image/png;base64,' + img}
                style={{ marginTop: 10, maxWidth: 240, borderRadius: 8 }}
              />
            ) : null}
          </Card>
        ))
      )}
    </div>
  )
}

export { LocalApi }
