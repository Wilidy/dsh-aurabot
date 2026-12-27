import { PasswordInput } from '../../../../client/core/ui/PasswordInput.tsx'
import { confirmAction } from '../../../../client/core/ui/dialog.ts'
import React, { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { API, get, getCached, post } from '../../../../client/core/api/api.ts'
import { setPath, timeAgo } from '../../../../client/core/ui/format.ts'
import { Btn, Card, Empty, Row, useField } from '../../../../client/core/ui/ui.ts'

function PaintGallery({ draft, setDraft, toast }) {
  const f = useField(draft, setDraft)
  const shown = Math.min(
    50,
    Math.max(1, Number(draft.imageGen && draft.imageGen.galleryShown) || 20),
  )
  const [data, setData] = useState(null)
  const load = async () => {
    const r = await getCached('/image/gallery?limit=' + shown).catch(() => null)
    setData(r && r.ok ? r : { items: [], total: 0, dir: '' })
  }
  useEffect(() => {
    load()
  }, [shown])
  const del = async (file) => {
    if (!(await confirmAction('删掉这张画？\n' + file))) return
    const r = await post('/image/gallery/delete', { file }).catch(() => ({ ok: false }))
    toast(r.message || (r.ok ? '删掉了' : '删除失败'), r.ok ? 'ok' : 'err')
    load()
  }
  return (
    <Card
      title={
        'ta的画作' +
        (data ? '（显示最近 ' + data.items.length + ' 张 / 共 ' + data.total + ' 张）' : '')
      }
      desc="ta画过的图都存在本机（不会自动删），这里只是面板里显示多少张。想看全部或者清理，点「打开文件夹」。"
      right={
        <div className="ab-flex">
          <Btn small kind="ghost" onClick={load}>
            刷新
          </Btn>
          <Btn
            small
            kind="ghost"
            onClick={() =>
              post('/image/open-folder')
                .then((r) => toast(r.message, r.ok ? 'ok' : 'err'))
                .catch(() => toast('打不开文件夹', 'err'))
            }
          >
            打开文件夹
          </Btn>
        </div>
      }
    >
      <Row label="面板显示最近（张）" hint="最多 50 张；只影响面板显示，不删文件">
        {f.num('imageGen.galleryShown', { min: 1, max: 50 })}
      </Row>
      {data && data.dir ? (
        <div className="ab-muted ab-small" style={{ margin: '4px 0 8px', wordBreak: 'break-all' }}>
          {'存图目录：' + data.dir}
        </div>
      ) : null}
      {!data ? (
        <Empty icon="⏳" text="加载中…" />
      ) : data.items.length === 0 ? (
        <Empty icon="🎨" text="ta还没画过图。在聊天里说「画一张……」，画好的图会出现在这里。" />
      ) : (
        <div className="ab-shots">
          {data.items.map((it) => (
            <PaintCell key={it.file} it={it} onDelete={() => del(it.file)} />
          ))}
        </div>
      )}
    </Card>
  )
}

function PaintCell({ it, onDelete }) {
  const src = API + '/image/gallery/image?file=' + encodeURIComponent(it.file)
  const cap = it.prompt ? '「' + it.prompt + '」' : '画作'
  const when = it.at ? timeAgo(it.at) : ''
  return (
    <div className="ab-shot">
      <a href={src} target="_blank" rel="noreferrer">
        <img src={src} alt={cap} loading="lazy" />
      </a>
      <div className="cap" title={cap}>
        {cap + (when ? '　' + when : '')}
      </div>
      <Button variant="plain" type="button" className="ab-btn sm danger x" aria-label="删除画作" onClick={onDelete}>
        ✕
      </Button>
    </div>
  )
}

function CodexSub({ draft, setDraft, toast }) {
  const f = useField(draft, setDraft)
  const [status, setStatus] = useState(null)
  const [waiting, setWaiting] = useState(null)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = () =>
    get('/image/codex/status')
      .then(setStatus)
      .catch(() => setStatus({ loggedIn: false }))
  useEffect(() => {
    refresh()
  }, [])
  useEffect(() => {
    if (!waiting) return undefined
    let active = true
    const timer = setInterval(async () => {
      const r = await get('/image/codex/login/status').catch(() => null)
      if (!active || !r) return
      if (r.state === 'done' || r.state === 'error') {
        clearInterval(timer)
        setWaiting(null)
        setInput('')
        refresh()
        toast(r.state === 'done' ? '登录成功' : r.error || '登录失败')
      }
    }, 2000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [Boolean(waiting)])
  const act =
    (path, body = {}) =>
    async () => {
      setBusy(true)
      const r = await post(path, body).catch(() => ({ ok: false, message: '请求失败' }))
      setBusy(false)
      if (!r.ok) {
        toast(r.message || '操作失败')
        return
      }
      setInput('')
      if (path.endsWith('/login')) setWaiting({ url: r.url, needPaste: r.needPaste })
      else {
        setWaiting(null)
        refresh()
        toast(
          path.endsWith('/logout')
            ? '已退出 ChatGPT'
            : path.endsWith('/cancel')
              ? '已取消登录'
              : '登录成功',
        )
      }
    }

  const callbackUnavailable = Boolean(
    status && status.callback && status.callback.available === false,
  )
  const needManualCallback = callbackUnavailable && (!status?.loggedIn || Boolean(waiting))
  return (
    <div>
      <div className="ab-note" style={{ margin: '8px 0' }}>
        实验性订阅接法：使用非公开图片端点，可用性和额度由账号、工作区及服务端决定。登录信息仅存本机。
      </div>
      {needManualCallback ? (
        <div className="ab-note warn" style={{ margin: '8px 0' }}>
          本机 1455 端口被系统保留（Windows 开了 Hyper-V / WSL
          时常见）：插件没法自动接收回调，浏览器会显示「无法访问」，但地址栏里就是完整回调地址，复制回来粘贴即可完成登录。
        </div>
      ) : null}
      <Row label="ChatGPT 账号">
        <span className="ab-small">
          {status === null
            ? '读取登录状态…'
            : status.loggedIn
              ? '已登录：' + (status.email || status.accountId)
              : '尚未登录'}
        </span>
        <Btn small onClick={act('/image/codex/login')} disabled={busy || Boolean(waiting)}>
          {status?.loggedIn ? '重新登录 ChatGPT' : '登录 ChatGPT'}
        </Btn>
        {status?.loggedIn ? (
          <Btn small onClick={act('/image/codex/logout')} disabled={busy}>
            退出
          </Btn>
        ) : null}
      </Row>
      {waiting || needManualCallback ? (
        <div className="ab-note">
          <div>
            {waiting
              ? (waiting.needPaste ? '1455 收不到回调：' : '') +
                '在浏览器完成登录后，把地址栏里的完整回调地址粘到下面。'
              : '先在浏览器完成登录，再把地址栏里的完整回调地址粘到下面；点上面的登录按钮会生成并打开授权链接。'}
          </div>
          {waiting?.url ? (
            <a
              href={waiting.url}
              target="_blank"
              rel="noreferrer"
              style={{ display: 'block', wordBreak: 'break-all' }}
            >
              打开 ChatGPT 授权页
            </a>
          ) : null}
          <PasswordInput
            className="ab-input"
            value={input}
            aria-label="授权回调地址"
            placeholder={waiting ? '粘贴完整回调地址' : '完成浏览器登录后再粘贴'}
            onValue={(v) => setInput(v || '')}
          />
          <Btn
            small
            onClick={act('/image/codex/complete', { input })}
            disabled={busy || !waiting || !input.trim()}
          >
            完成登录
          </Btn>
          {waiting ? (
            <Btn small onClick={act('/image/codex/cancel')} disabled={busy}>
              取消登录
            </Btn>
          ) : null}
        </div>
      ) : null}
      <Row
        label="模型"
        hint="常用：gpt-image-2 / gpt-image-2.5-flare / gpt-image-2.5-sunburst；也可直接填服务端支持的自定义模型名"
      >
        <FieldControl
          className="ab-input"
          style={{ width: 260 }}
          value={draft.imageGen?.codex?.model ?? ''}
          onChange={(e) => setDraft(setPath(draft, 'imageGen.codex.model', e.target.value))}
        />
      </Row>
      <Row label="质量" hint="所选模型需支持该选项">
        {f.select(
          'imageGen.codex.quality',
          ['auto', 'low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({
            value,
            label: value,
          })),
          { width: 180 },
        )}
      </Row>
      <Row label="背景">
        {f.select(
          'imageGen.codex.background',
          ['auto', 'opaque', 'transparent'].map((value) => ({ value, label: value })),
          { width: 180 },
        )}
      </Row>
      <div className="ab-muted ab-small">订阅接法通过构图提示引导，实际尺寸由服务端选择。</div>
    </div>
  )
}

export { PaintGallery, PaintCell, CodexSub }
