import { usePageEdit } from '../../../core/ui/page-edits.ts'
import { PasswordInput } from '../../../core/ui/PasswordInput.tsx'
import React from '../../../core/ui/react.ts'
import { FieldControl } from '../../../openaffectui/ui/FieldControl.tsx'
import { confirmAction } from '../../../core/ui/dialog.ts'
import { useState, useEffect, useRef } from '../../../core/ui/react.ts'
import { API, get } from '../../../core/api/api.ts'
import { backupForm, backupPatch, methods } from './method.ts'
import { GitRollback } from './GitRollback.tsx'
import { Btn, Card, Pending, RetryNotice, Row, Select, Switch } from '../../../core/ui/ui.ts'

export function RemoteBackup({ toast, localGit, onMethod, onRestored, packing, preview, onReady, pending, revision }) {
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const request = useRef(0)
  const [s, setS] = useState(() => preview.remoteState)
  const [form, setForm] = useState(() => preview.remoteState ? backupForm(preview.remoteState.remote) : null)
  const [remoteFiles, setRemoteFiles] = useState(null)
  const [remoteBusy, setRemoteBusy] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const set = (k) => (e) =>
    setForm({
      ...form,
      [k]:
        k === 'keep'
          ? Math.max(1, Math.round(Number(e.target.value) || 1))
          : k === 'enabled' ||
              k === 'autoCreate' ||
              k === 'forceOverwrite' ||
              k === 'webdavConfigOnly'
            ? e.target.checked
            : e.target.value,
    })
  const load = async (hydrate = false) => {
    const token = ++request.current
    const state = await get('/backup/remote/state').catch(error => ({ ok: false, message: error.message }))
    if (token !== request.current) return
    if (hydrate) onReady(true)
    if (!state?.ok) {
      if (hydrate) {
        setForm(null)
        onMethod('')
      }
      return setLoadError(state?.message || '无法读取备份设置。')
    }
    preview.remoteState = state
    setLoadError('')
    setS(state)
    if (hydrate) {
      const saved = backupForm(state.remote)
      setForm(saved)
      onMethod(saved.provider)
      setRemoteFiles(null)
    }
    return true
  }
  useEffect(() => {
    void load(true)
    return () => { request.current++ }
  }, [])
  const running = !packing && !!s?.job?.running
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => load(), 1500)
    return () => clearInterval(t)
  }, [running])
  const call = (p, body = {}) =>
    fetch(API + p, {
      method: 'POST',
      headers: { 'x-aurabot-backup': '1', 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).then((r) => r.json())
  const after = (r2) => {
    toast(r2.ok ? r2.message || '好了' : r2.message, r2.ok ? 'ok' : 'err')
    load()
  }
  const changed = !!form && !!s && JSON.stringify(backupPatch(form)) !== JSON.stringify(backupPatch(backupForm(s.remote)))
  const blocked = saving || running || packing || restoring || remoteBusy
  const save = async () => {
    if (blocked || loadError) {
      toast(loadError || '备份任务正在进行，请稍后保存。', 'err')
      return false
    }
    setSaving(true)
    try {
      const result = await call('/backup/remote/config', backupPatch(form))
      if (!result?.ok) throw Error(result?.message || '保存失败，请重试。')
      return await load(true)
    } catch (error) {
      toast(error.message || '保存失败，请重试。', 'err')
    } finally { setSaving(false) }
  }
  usePageEdit(changed, {
    label: '备份方式与定时任务',
    save,
    discard() {
      const saved = backupForm(s.remote)
      setForm(saved)
      onMethod(saved.provider)
      setRemoteFiles(null)
    },
  })
  if (!form || loadError) return <Card title="备份方式">{loadError
    ? <RetryNotice message={loadError} retry={() => load(!form)} />
    : <Pending label="正在读取备份设置" />}</Card>
  const local = form.provider === 'local'
  const gitUnavailable = local && localGit !== true
  const job = s && s.job
  const webdav = form.provider === 'webdav'
  const Input = (k, placeholder, type) =>
    type === 'password' ? (
      <PasswordInput
        className="ab-input ab-backup-input"
        aria-label={k === 'token' ? '仓库令牌' : 'WebDAV 密码'}
        source={{ path: k === 'token' ? 'backup.remote.token' : 'backup.remote.webdav.password' }}
        saved={k === 'token' ? s?.remote?.hasToken : s?.remote?.webdav?.hasPassword}
        value={form[k]}
        placeholder={placeholder}
        onValue={(v) => setForm((current) => ({ ...current, [k]: v }))}
      />
    ) : (
      <FieldControl
        className="ab-input ab-backup-input"
        type={type || 'text'}
        placeholder={placeholder}
        value={form[k]}
        onChange={set(k)}
        data-empty={(form[k] ?? '') === '' || undefined}
      />
    )
  const Field = (label, k, placeholder, type?) => (
    <label className="ab-backup-field">
      <span className="ab-small ab-muted">
        {label}
      </span>
      {Input(k, placeholder, type)}
    </label>
  )
  const loadRemote = async () => {
    setRemoteBusy(true)
    try {
      const r = await call('/backup/remote/list')
      if (!r.ok) toast(r.message, 'err')
      else setRemoteFiles(r.files || [])
    } finally {
      setRemoteBusy(false)
    }
  }
  const restoreRemote = async (name) => {
    if (
      !(await confirmAction(
        '从 WebDAV 拉回并导入「' +
          name +
          '」？\n\n重启 DSH 后，这台电脑上的配置、记忆、人设等会被备份里的内容替换。',
      ))
    )
      return
    setRestoring(true)
    try {
      const r = await call('/backup/remote/restore', { name })
      toast(r.ok ? r.message || '已拉回，重启 DSH 后换上' : r.message, r.ok ? 'ok' : 'err')
      if (r.ok) {
        setRemoteFiles(null)
        if (onRestored) onRestored()
      }
    } finally {
      setRestoring(false)
    }
  }
  return (
    <Card title="备份方式" className="ab-backup-form">
      <Row label="存储方式">
        <Select ariaLabel="备份方式" value={form.provider} options={methods} disabled={blocked}
          onChange={provider => {
            setForm({ ...form, provider, enabled: provider === 'local' && localGit !== true ? false : form.enabled })
            setRemoteFiles(null)
            onMethod(provider)
          }} />
      </Row>
      {local ? (
        <p className="ab-muted ab-small" role="status">
          {localGit == null ? '正在检测本机 Git…' : localGit
            ? '已检测到 Git。打包后自动在本地记录版本，不会上传。'
            : '未检测到 Git，仅支持手动打包 ZIP。安装 Git 后重新打开此页即可启用定时打包。'}
        </p>
      ) : (
        <div className="ab-note warn" style={{ margin: '10px 0' }}>
          {webdav
            ? '请使用个人可控的 HTTPS 网盘。备份会保存在 aurabot-backups 文件夹。'
            : '备份包含聊天记录和账号凭证。推送前会核实 Gitee 仓库为私有，公开仓库将被拒绝。'}
        </div>
      )}
      <Row label={local ? '每天自动打包 ZIP' : '每天自动备份并推送'}
        hint={gitUnavailable && form.enabled ? '定时任务已暂停，可关闭此设置。'
          : !changed && form.enabled && s?.nextAt ? '下次执行 ' + new Date(s.nextAt).toLocaleString('zh-CN') : undefined}>
        <Switch on={form.enabled} disabled={blocked || (gitUnavailable && !form.enabled)}
          onChange={enabled => setForm({ ...form, enabled })} />
      </Row>
      {!local && (webdav ? (
        <div>
          <div className="ab-backup-fields">
            {Field('服务器地址', 'webdavUrl', 'https://dav.jianguoyun.com/dav/')}
          </div>
          <div className="ab-backup-fields">
            {Field('用户名', 'webdavUsername', '坚果云账号邮箱 / WebDAV 用户名')}
            {Field(
              '密码/应用授权码',
              'webdavPassword',
              '坚果云：账户信息 → 安全选项 → 添加应用密码',
              'password',
            )}
          </div>
          <div className="ab-small ab-muted" style={{ marginTop: 6 }}>
            会自动在服务器根目录创建 aurabot-backups 文件夹；填到已有文件夹也可以。
          </div>
          <label
            className="ab-small"
            style={{
              display: 'flex',
              gap: 6,
              alignItems: 'center',
              cursor: 'pointer',
              marginTop: 10,
            }}
          >
            <input
              type="checkbox"
              checked={form.webdavConfigOnly}
              onChange={set('webdavConfigOnly')}
            />
            仅备份配置与数据文件（不含画作、表情、截图等媒体）
          </label>
          <div className="ab-small ab-muted" style={{ marginTop: 4, lineHeight: 1.7 }}>
            勾选后打包 config.json、人格、记忆库、日记/心情、模块配置、聊天流水和当前工作区 DSH
            会话；不包含画作 imagegen、表情 stickers、B站截图
            bili-shots、抖音资料、语音缓存、市场模块代码、日志和缓存。上传的 zip
            会明显更小；远端保留份数对完整备份和仅配置备份分别计算。
          </div>
        </div>
      ) : (
        <div>
          <div className="ab-backup-fields">
            {Field('Gitee 用户名', 'owner', '如 gitee.com/小鱼 里的「小鱼」')}
            {Field('仓库名（私有）', 'repo', '如 aurabot-backup，没有会自动建')}
            {Field('分支（一般不用改）', 'branch', 'master')}
          </div>
          <div className="ab-backup-fields">
            {Field('Gitee 私人令牌', 'token', '下面第 2 步生成的那串', 'password')}
          </div>
          <div className="ab-flex" style={{ marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <label
              className="ab-small"
              style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}
            >
              <input type="checkbox" checked={form.autoCreate} onChange={set('autoCreate')} />
              仓库不存在时自动建（建的就是私有，推荐开）
            </label>
            <label
              className="ab-small"
              style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}
            >
              <input
                type="checkbox"
                checked={form.forceOverwrite}
                onChange={set('forceOverwrite')}
              />
              允许覆盖已有内容的仓库
            </label>
          </div>
        </div>
      ))}
      {(form.enabled || !local) && <div className="ab-backup-fields">
        {form.enabled && Field('执行时间（服务器时间）', 'time', '03:30', 'time')}
        {!local && Field('远端保留份数', 'keep', '7', 'number')}
      </div>}
      {changed && <p className="ab-muted ab-small" role="status">保存后生效。切换备份方式将替换现有的定时任务。</p>}
      {!local && <div className="ab-flex" style={{ marginTop: 10 }}>
        <Btn small disabled={blocked || changed} onClick={async () => {
          const destination = webdav ? 'WebDAV' : 'Gitee'
          if (await confirmAction('现在创建 ZIP 备份并推送到 ' + destination + '？'))
            after(await call('/backup/push', { provider: form.provider, pack: true }))
        }}>{running ? '推送中…' : '立即备份并推送'}</Btn>
      </div>}
      {!local && !changed && job && job.error ? (
        <div className="ab-note err" style={{ marginTop: 10 }}>
          {'推送失败：' + job.error}
        </div>
      ) : null}
      {!local && !changed && job && job.result ? (
        <div className="ab-small ab-muted" style={{ marginTop: 10 }}>
          {'上次推送：' + job.result.message}
        </div>
      ) : null}
      {!webdav && localGit && !changed && <GitRollback
        key={[form.provider, form.owner, form.repo, form.branch, local && revision].join('/')}
        source={form.provider} blocked={blocked} pending={pending} call={call}
        toast={toast} onRestored={onRestored} setBusy={setRemoteBusy} />}
      {webdav ? (
        <div style={{ marginTop: 14 }}>
          <div className="ab-section-title">从 WebDAV 恢复</div>
          <div className="ab-flex">
            <Btn small disabled={changed || blocked} onClick={loadRemote}>
              {remoteBusy ? '读取中…' : '拉取备份列表'}
            </Btn>
          </div>
          {remoteFiles === null ? (
            <div className="ab-muted ab-small" style={{ marginTop: 6 }}>
              点「拉取备份列表」读取远端 aurabot-backups 里的备份。
            </div>
          ) : remoteFiles.length === 0 ? (
            <div className="ab-muted ab-small" style={{ marginTop: 6 }}>
              远端 aurabot-backups 里还没有备份。
            </div>
          ) : (
            <div style={{ marginTop: 8 }}>
              {remoteFiles.map((name) => (
                <div
                  key={name}
                  className="ab-flex"
                  style={{
                    alignItems: 'center',
                    padding: '5px 0',
                    borderTop: '1px solid var(--ab-line)',
                  }}
                >
                  <span
                    className="ab-small"
                    style={{ flex: 1, minWidth: 0, wordBreak: 'break-all' }}
                  >
                    {(name.startsWith('aurabot-config-') ? '仅配置 · ' : '') + name}
                  </span>
                  <Btn small disabled={changed || blocked} onClick={() => restoreRemote(name)}>
                    {restoring ? '拉取中…' : '拉回并恢复'}
                  </Btn>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
      {!local && <details
        open={
          webdav
            ? !(s && s.remote && s.remote.webdav && s.remote.webdav.hasPassword)
            : !(s && s.remote && s.remote.hasToken)
        }
        style={{ marginTop: 10 }}
      >
        <summary className="ab-small" style={{ cursor: 'pointer' }}>
          {webdav ? '📖 WebDAV 怎么填（点这里收起）' : '📖 第一次用？跟着下面 4 步做（点这里收起）'}
        </summary>
        {webdav ? (
          <div className="ab-small ab-muted" style={{ marginTop: 8, lineHeight: 1.8 }}>
            <div>
              <b>第 1 步 · 服务器地址：</b>坚果云填 https://dav.jianguoyun.com/dav/（带
              /dav/，只填域名根目录会 HTTP 410）；其他网盘填 WebDAV 根地址。
            </div>
            <div>
              <b>第 2 步 · 用户名和密码/应用授权码：</b>
              坚果云用户名就是账号邮箱；密码不是登录密码，去网页端「账户信息 → 安全选项 →
              添加应用密码」生成一个，填到第二栏。
            </div>
            <div>
              <b>第 3 步 · 保存并试推：</b>
              点「保存设置」，再点「立即备份并推送」。成功后每天按设置时间自动上传，远端按「留几份」清理旧
              zip。
            </div>
            <div style={{ marginTop: 6 }}>
              插件会自动创建 aurabot-backups
              文件夹；如果服务器不允许根目录建目录，可以先手动建好再把地址填到该文件夹。
            </div>
          </div>
        ) : (
          <div className="ab-small ab-muted" style={{ marginTop: 8, lineHeight: 1.8 }}>
            <div>
              <b>第 1 步 · 注册 Gitee：</b>
              {'打开 '}
              <a href="https://gitee.com/signup" target="_blank" rel="noreferrer">
                gitee.com
              </a>
              {' 注册一个账号（手机号或邮箱都行，免费的）。'}
            </div>
            <div>
              <b>第 2 步 · 生成令牌：</b>
              {
                '登录后点右上角头像 →「设置」→ 左侧「安全设置」→「私人令牌」→「+ 生成新令牌」，勾选 '
              }
              <b>projects</b>
              {
                ' 权限后提交，把显示出来的那串字符复制粘贴到上面的「Gitee 私人令牌」里（只显示一次，丢了就重新生成一个）。'
              }
            </div>
            <div>
              <b>第 3 步 · 安装 git：</b>
              {'打开 '}
              <a href="https://git-scm.com/downloads" target="_blank" rel="noreferrer">
                git-scm.com/downloads
              </a>
              ，下载 Windows 版，一路点「下一步」装完，然后重启 DSH。装过的可以跳过。
            </div>
            <div>
              <b>第 4 步 · 填上面的表格：</b>
              {
                '「Gitee 用户名」填你个人主页地址 gitee.com/ 后面那串；「仓库名」自己起一个，比如 aurabot-backup；「私人令牌」粘第 2 步的；勾上「每天自动备份并推送」，点「保存设置」。仓库让插件自动建就行（建出来就是私有的）。如果自己在 Gitee 网页上建，右上角「+」→ 新建仓库时务必选 '
              }
              <b>「私有」</b>，不要勾「设置初始化 README」。
            </div>
            <div style={{ marginTop: 6 }}>
              弄完点一次「立即推送」试试，提示「已推送」就成功了，之后每天都会自动备份。备份超过
              95MB 会自动分卷推送。选择上方的 Git 记录回滚时会自动合并各卷。
            </div>
          </div>
        )}
        <div className="ab-small ab-muted" style={{ marginTop: 10 }}>
          {webdav
            ? 'WebDAV 密码只存在本机配置里，不会展示；推送由插件直接上传，不经过第三方。'
            : '令牌只存在本机配置里，不会上传；推送走电脑上装的 git。有报错看上面的红字，一般都是令牌权限没勾对或 git 没装。'}
        </div>
      </details>}
    </Card>
  )
}
