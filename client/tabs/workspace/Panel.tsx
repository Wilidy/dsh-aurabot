import styles from './panel.css'
import React from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { NoticeWorkspaces } from '../../../packages/modules/persona/web/Panel.tsx'
import { GalleryPanel } from '../../../packages/modules/gallery/Panel.tsx'
import { confirmAction } from '../../core/ui/dialog.ts'
import { sameWorkspaceFolder } from './folder.ts'
import { useState, useEffect, useRef } from '../../core/ui/react.ts'
import { API, post } from '../../core/api/api.ts'
import { Btn, Card, Row, useField } from '../../core/ui/ui.ts'

function Connect({ st, draft, setDraft, toast, save }) {
  const f = useField(draft, setDraft)
  const [noticesReady, setNoticesReady] = useState(false)
  const layout = st.workspaceLayout
  const current = st.workspaceDir || st.config?.workspaceDir || ''
  const path = draft.workspaceDir === st.config?.workspaceDir ? current : draft.workspaceDir || ''
  const picker = useRef(null as AbortController | null)
  const latest = useRef({ draft, save, folder: current })
  latest.current = { draft, save, folder: current }
  const cancelPicker = () => {
    picker.current?.abort()
    picker.current = null
  }
  useEffect(() => cancelPicker, [current])
  const migrate = async () => {
    if (path.trim() && !sameWorkspaceFolder(path, current)) return save()
    if (picker.current) return
    const request = new AbortController()
    picker.current = request
    const result = await post('/workspace/pick', {}, request.signal)
    if (request.signal.aborted || picker.current !== request || latest.current.folder !== current) return
    picker.current = null
    if (!result.ok) {
      toast(result.fallback ? '宿主机无法打开文件夹选择器，请直接输入绝对路径。' : result.message || '选择文件夹失败', 'err')
      return
    }
    const selected = result.path?.trim()
    if (!selected || result.cancelled) return
    if (sameWorkspaceFolder(selected, current)) return toast('已在使用这个工作区。')
    await latest.current.save({ ...latest.current.draft, workspaceDir: selected })
  }
  return (
    <div className="ab-workspace" aria-busy={!noticesReady}>
      <style>{styles}</style>
      <div className="ab-grid ab-workspace-body">
        <Card title="会话工作区" className="ab-path-settings">
          {layout && (
            <Row label="DSH 工作区" hint="新聊天和后台工具共用一个工作区。旧会话和文件保留在原处。">
              <div style={{ overflowWrap: 'anywhere' }}>
                <strong>{layout.root}</strong>
                <div>聊天文件 · {layout.chat}</div>
                {st.workspaceReal && !sameWorkspaceFolder(st.workspaceReal, layout.chat) &&
                  <div className="ab-note warn">实际存放位置 · {st.workspaceReal}</div>}
                <div>后台工具 · {layout.tools}</div>
              </div>
            </Row>
          )}
          <Row label="工作区文件夹" hint="点击「迁移工作区」选择文件夹，也可直接填写宿主机的绝对路径。可选复制聊天文件，后台工具文件留在原处。">
            <div className="ab-path-edit">
              <FieldControl className="ab-input" aria-label="工作区文件夹" value={path}
                onChange={e => {
                  cancelPicker()
                  const value = e.target.value
                  setDraft({ ...draft, workspaceDir: value === current ? st.config.workspaceDir : value || null })
                }} />
              <Btn small kind="primary" onClick={migrate}>迁移工作区</Btn>
            </div>
          </Row>
          <Row label="可发送文件的其他目录" hint="每行填写一个允许 AI 读取和发送文件的完整目录，例如本地图库、表情包库。请勿添加含隐私文件的目录。">
            {f.list('files.dirs', { linesOnly: true, placeholder: 'D:\\Aurabot\\图库' })}
          </Row>
        </Card>
        <GalleryPanel toast={toast} toggle={f.sw('files.folderEnabled')} />
        <NoticeWorkspaces toast={toast} onReady={setNoticesReady} />
      </div>
    </div>
  )
}

async function pickAvatar(toast, reload) {
  const inp = document.createElement('input')
  inp.type = 'file'
  inp.accept = 'image/png,image/jpeg,image/gif,image/webp'
  const file: any = await new Promise((res) => {
    inp.onchange = () => res(inp.files && inp.files[0])
    inp.click()
  })
  if (!file) return
  if (file.size > 5 * 1024 * 1024) return toast('图片太大了，最多 5MB', 'err')
  const data = await new Promise((res) => {
    const fr = new FileReader()
    fr.onload = () => res(fr.result)
    fr.readAsDataURL(file)
  })
  const r = await post('/avatar/upload', { data })
  toast(r.message, r.ok ? 'ok' : 'err')
  reload()
}

const avatarSrc = (st) => API + '/avatar?v=' + ((st.avatar && st.avatar.at) || 0)

function AvatarCard({ st, toast, reload }) {
  const custom = st.avatar && st.avatar.custom
  const sync = (st.modules || [])
    .flatMap((m) => m.routes || [])
    .find((path) => /\/avatar$/.test(path) && path.startsWith('/ext/'))
  const push = async () => {
    if (!(await confirmAction('把这张图设成机器人号在平台上的头像？'))) return
    const blob = await (await fetch(avatarSrc(st))).blob()
    const data = await new Promise((res) => {
      const fr = new FileReader()
      fr.onload = () => res(fr.result)
      fr.readAsDataURL(blob)
    })
    const r = await post(sync, { data })
    toast(r.message, r.ok ? 'ok' : 'err')
  }
  return (
    <div className="ab-card" style={{ marginTop: 12, padding: 14 }}>
      <div className="ab-flex" style={{ alignItems: 'center', gap: 12 }}>
        <img src={avatarSrc(st)} alt="头像" className="ab-workspace-avatar" />
        <div>
          <b>头像</b>
          <div className="ab-muted ab-small">{custom ? '用的是你上传的图片' : '默认的大肥鱼'}</div>
        </div>
      </div>
      <div className="ab-flex" style={{ marginTop: 10, flexWrap: 'wrap' }}>
        <Btn small kind="primary" onClick={() => pickAvatar(toast, reload)}>
          换一张
        </Btn>
        {custom ? (
          <Btn
            small
            kind="ghost"
            onClick={async () => {
              const r = await post('/avatar/reset')
              toast(r.message, 'ok')
              reload()
            }}
          >
            恢复默认
          </Btn>
        ) : null}
        {sync ? (
          <Btn small kind="ghost" onClick={push}>
            同步成机器人头像
          </Btn>
        ) : null}
      </div>
      <div className="ab-muted ab-small" style={{ marginTop: 6 }}>
        这是面板里显示的头像。
      </div>
    </div>
  )
}

export { Connect, pickAvatar, avatarSrc, AvatarCard }
