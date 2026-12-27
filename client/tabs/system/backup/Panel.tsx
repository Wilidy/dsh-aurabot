import React from '../../../core/ui/react.ts'
import { FieldControl } from '../../../openaffectui/ui/FieldControl.tsx'
import { confirmAction } from '../../../core/ui/dialog.ts'
import { useState, useEffect, useRef } from '../../../core/ui/react.ts'
import { API, get, post } from '../../../core/api/api.ts'
import { backupForm } from './method.ts'
import { Btn, Card, RetryNotice, cx } from '../../../core/ui/ui.ts'
import { LoadSkeleton } from '../../../core/ui/Pending.tsx'
import styles from './panel.css'
import { MaintenanceSection } from './MaintenanceSection.tsx'
import { RemoteBackup } from './RemoteBackup.tsx'

export function Backup({ toast, backupPreview, st, reloadAccounts, dirty = false }) {
  const fallback = useRef({})
  const preview = (backupPreview ?? fallback).current
  const [method, setMethod] = useState(() => preview.remoteState ? backupForm(preview.remoteState.remote).provider : '')
  const [s, setS] = useState(() => preview.localState)
  const [localReady, setLocalReady] = useState(false)
  const [remoteReady, setRemoteReady] = useState(false)
  const [localError, setLocalError] = useState('')
  const [hasPreview] = useState(() => !!(preview.localState && preview.remoteState))
  const ready = localReady && remoteReady
  const request = useRef(0)
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [rollbackBusyId, setRollbackBusyId] = useState('')
  const [restarting, setRestarting] = useState(false)
  const [over, setOver] = useState(false)
  const fileRef = useRef(null)
  const load = async () => {
    const token = ++request.current
    const state = await get('/backup/state')
    if (token !== request.current) return
    if (!state?.ok) {
      setLocalError(state?.message || '无法读取本地备份状态。')
      return
    }
    preview.localState = state
    setLocalError('')
    setS(state)
    setLocalReady(true)
  }
  useEffect(() => {
    void load()
    return () => { request.current++ }
  }, [])
  const running = localReady && Boolean((s && s.job && s.job.running) || (s && s.zipJob && s.zipJob.running))
  useEffect(() => {
    if (!running) return
    const t = setInterval(load, 1000)
    return () => clearInterval(t)
  }, [running])
  const call = (p, body = {}) =>
    fetch(API + p, {
      method: 'POST',
      headers: { 'x-aurabot-backup': '1', 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).then((r) => r.json())
  const after = (r) => {
    toast(
      r.ok ? r.message || '备份已导入（' + r.files + ' 个文件），重启 DSH 后换上' : r.message,
      r.ok ? 'ok' : 'err',
    )
    load()
  }
  const upload = async (file) => {
    if (!file) return
    if (
      !(await confirmAction(
        '导入「' +
          file.name +
          '」？\n\n重启 DSH 后，这台电脑上的配置、记忆、人设等会被备份里的内容替换，原来的文件留在 .backup 文件夹。',
      ))
    )
      return
    setBusy(true)
    try {
      after(
        await fetch(API + '/backup/upload', {
          method: 'POST',
          headers: { 'x-aurabot-backup': '1' },
          body: file,
        }).then((r) => r.json()),
      )
    } catch (e) {
      toast(e.message)
    } finally {
      setBusy(false)
    }
  }
  const rollbackTo = async (snap) => {
    const atText = new Date(snap.createdAt).toLocaleString('zh-CN')
    const ok = await confirmAction(
      `确定回滚到「${snap.label}（${atText}）」吗？\n\n系统会先将你当前正在使用的全部数据自动备份为一条新快照，再恢复所选备份；原备份目录不会被删除或修改。`,
    )
    if (!ok) return
    setRollbackBusyId(snap.id)
    try {
      const r = await post('/data/rollback', { snapshotId: snap.id })
      if (!r.ok) return toast(r.message || '回滚失败', 'err')
      if (r.restarting) {
        sessionStorage.setItem('aurabot.reset-boot', r.bootId)
        setRestarting(true)
        window.dispatchEvent(new Event('aurabot:reset'))
        toast('正在重新加载 AuraBot 并恢复备份…', 'ok')
      } else {
        toast('已预约恢复该备份，重启 DSH 后自动生效', 'ok')
      }
      load()
    } finally {
      setRollbackBusyId('')
    }
  }
  const cancelRollback = async () => {
    setRollbackBusyId('__cancel__')
    try {
      const r = await post('/data/rollback', { cancel: true })
      toast(r.ok ? '已取消回滚' : r.message || '取消失败', r.ok ? 'ok' : 'err')
      load()
    } finally {
      setRollbackBusyId('')
    }
  }
  const size = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.ceil(n / 1024) + ' KB')
  const job = s && s.job
  const zipJob = s && s.zipJob
  const snapshots = Array.isArray(s?.snapshots) ? s.snapshots : []
  return (
    <>
      <style>{styles}</style>
      {localError && <RetryNotice message={localError} retry={load} />}
      {!ready && !hasPreview && !localError && <LoadSkeleton layout="cards" label="正在读取备份设置" />}
      <div className="ab-grid ab-load-result" style={{ display: !hasPreview && !ready ? 'none' : undefined }}
        aria-busy={!ready} inert={!ready || !!localError}>
      {!s?.pending && <Card
        title="从 Canvas 导入"
        desc={s?.canvas
          ? '已找到本机完整备份 ' + s.canvas.name + '（' + size(s.canvas.bytes) + '）。导入只更新 Dive，原 Canvas 档案会保留。'
          : '在 Canvas 的「完整数据备份」中点击「立即完成备份」，等 ZIP 导出后再升级。已有 ZIP 可在下方「恢复」中选择文件。'}
      >
        {s?.canvas && <Btn disabled={!ready || running || busy || !!s.rollbackPending || !!rollbackBusyId || restarting}
          onClick={async () => {
            if (dirty) return toast('请先保存或撤销当前更改', 'err')
            const archive = s.canvas
            if (!await confirmAction('从「' + archive.name + '」导入？重启 Harness 后将替换 Dive 对应的配置和数据，原 Canvas 档案不变。')) return
            setBusy(true)
            try {
              after(await call('/backup/import-canvas', { confirmed: true, archive }))
            } catch (error) {
              toast(error.message, 'err')
            } finally {
              setBusy(false)
            }
          }}>导入此备份</Btn>}
      </Card>}
      <RemoteBackup toast={toast} localGit={s?.localGit} onMethod={setMethod} onRestored={load}
        revision={zipJob?.revision}
        pending={Boolean(s?.pending || s?.rollbackPending || rollbackBusyId || restarting || busy)}
        preview={preview} onReady={setRemoteReady} packing={running || !ready} />
      {method === 'local' && <Card
        title="完整数据备份"
        desc="创建完整目录快照，并在完成后自动生成用于迁移的 ZIP。打开备份文件夹即可复制 ZIP 文件。"
      >
        <div className="ab-note warn" style={{ marginBottom: 10 }}>
          备份目录里包含账号凭证和聊天记录，请妥善保管，切勿上传到公开位置。
        </div>
        <div className="ab-flex" style={{ flexWrap: 'wrap' }}>
          <Btn
            small
            kind="primary"
            disabled={running || restarting}
            onClick={async () => {
              after(await call('/backup/create'))
            }}
          >
            {job?.running
              ? '备份中 ' + (job.done || 0) + ' / ' + (job.total || '…')
              : zipJob?.running ? '正在打包 ZIP…' : '立即完成备份'}
          </Btn>
          <Btn
            small
            onClick={async () => {
              const r = await call('/backup/open', { target: 'zip' })
              toast(r.message, r.ok ? 'ok' : 'err')
            }}
          >
            打开备份文件夹
          </Btn>
        </div>
        {job && job.error ? (
          <div className="ab-note err" style={{ marginTop: 10 }}>
            {'完整备份失败：' + job.error}
          </div>
        ) : null}
        {job && job.snapshot ? (
          <div className="ab-small ab-muted" style={{ marginTop: 10 }}>
            {'刚备份：' +
              job.snapshot.id +
              '，共 ' +
              job.snapshot.files +
              ' 个文件（' +
              size(job.snapshot.sizeBytes) +
              '）' +
              (job.snapshot.skipped?.length
                ? '；跳过 ' + job.snapshot.skipped.length + ' 个被占用文件'
                : '')}
          </div>
        ) : null}
        {zipJob && zipJob.error ? (
          <div className="ab-note err" style={{ marginTop: 10 }}>
            {'ZIP 导出失败：' + zipJob.error}
          </div>
        ) : null}
        {zipJob && zipJob.result ? (
          <div className="ab-small ab-muted" style={{ marginTop: 10 }}>
            {'已导出 ZIP：' + zipJob.result.name + '，' + zipJob.result.files + ' 个文件'}
          </div>
        ) : null}
        {zipJob?.revision && <p className="ab-muted ab-small">本地 Git 版本 <code>{zipJob.revision}</code></p>}
        {zipJob?.gitError && <p className="ab-note warn">ZIP 已保存，Git 记录失败。{zipJob.gitError}</p>}
        {s?.rollbackPending ? (
          <div className="ab-note warn" style={{ marginTop: 10 }}>
            {restarting
              ? '正在重新加载 AuraBot 并恢复所选快照…'
              : '已预约回滚历史备份，重启 DSH 后自动恢复。'}
            {!restarting && (
              <div style={{ marginTop: 8 }}>
                <Btn small kind="ghost" disabled={Boolean(rollbackBusyId)} onClick={cancelRollback}>
                  取消回滚
                </Btn>
              </div>
            )}
          </div>
        ) : null}
        {snapshots.length ? (
          <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
            {snapshots.slice(0, 10).map((snap) => (
              <div
                key={snap.id}
                className="ab-flex"
                style={{
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: '1px solid var(--t-line, var(--ab-hair))',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="ab-small">
                    <b>{snap.label}</b>
                    {' · ' + new Date(snap.createdAt).toLocaleString('zh-CN')}
                  </div>
                  <div className="ab-small ab-muted" style={{ wordBreak: 'break-all' }}>
                    {snap.id + ' · ' + snap.files + ' 个文件 · ' + size(snap.sizeBytes)}
                  </div>
                </div>
                <Btn
                  small
                  disabled={Boolean(rollbackBusyId) || restarting || Boolean(s?.rollbackPending || s?.pending)}
                  onClick={() => rollbackTo(snap)}
                >
                  {rollbackBusyId === snap.id ? '准备中…' : '恢复此备份'}
                </Btn>
              </div>
            ))}
          </div>
        ) : (
          <div className="ab-small ab-muted" style={{ marginTop: 10 }}>
            还没有完整备份。点击「立即完成备份」后，系统会先创建目录快照，再自动打包迁移 ZIP。打开备份文件夹即可复制 ZIP 文件。
          </div>
        )}
        {s && s.list.length ? (
          <div style={{ marginTop: 10 }}>
            <div className="ab-small ab-muted" style={{ marginBottom: 4 }}>
              已导出的换机 ZIP 归档（位于 .backup 文件夹）：
            </div>
            {s.list.slice(0, 8).map((b) => (
              <div key={b.name} className="ab-small">
                {b.name + ' · ' + size(b.bytes)}
              </div>
            ))}
          </div>
        ) : null}
      </Card>}
      <Card
        title="恢复"
        desc="在新电脑上先装好 DSH 和 Aurabot，再把备份拖进来。重启 DSH 后自动换上设置和数据、重新下载市场模块、放回聊天会话，原来的文件留在 .backup 文件夹。"
      >
        {s && s.modules && s.modules.length ? (
          <div className="ab-small ab-muted" style={{ marginBottom: 8 }}>
            {'还没装回来的模块：' + s.modules.join('、') + '（下次启动再试）'}
          </div>
        ) : null}
        {s && s.pending ? (
          <div className="ab-note warn">
            {'已导入 ' +
              s.pending.files +
              ' 个文件（备份于 ' +
              String(s.pending.createdAt || '')
                .slice(0, 16)
                .replace('T', ' ') +
              '），重启 DSH 后换上。'}
            <div style={{ marginTop: 8 }}>
              <Btn
                small
                kind="ghost"
                onClick={async () => {
                  after(await call('/backup/cancel'))
                }}
              >
                取消恢复
              </Btn>
            </div>
          </div>
        ) : (
          [
            <input
              key="f"
              ref={fileRef}
              type="file"
              accept=".zip"
              style={{ display: 'none' }}
              onChange={(e) => {
                upload(e.target.files[0])
                e.target.value = ''
              }}
            />,
            <div
              key="b"
              className={cx('ab-drop', over && 'over')}
              onClick={() => fileRef.current && fileRef.current.click()}
              onDragOver={(e) => {
                e.preventDefault()
                setOver(true)
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault()
                setOver(false)
                upload(e.dataTransfer.files[0])
              }}
            >
              {busy ? '导入中…' : '把备份 zip 拖到这里，或点这里选择文件'}
            </div>,
            <div key="p" className="ab-flex" style={{ marginTop: 10 }}>
              <FieldControl
                className="ab-input"
                placeholder="文件很大时填完整路径，如 D:\aurabot-backup.zip"
                value={path}
                onChange={(e) => setPath(e.target.value)}
                data-empty={(path ?? '') === '' || undefined}
              />
              <Btn
                small
                disabled={busy || !path.trim()}
                onClick={async () => {
                  if (!(await confirmAction('导入这个备份？重启 DSH 后会替换这台电脑上的数据。')))
                    return
                  setBusy(true)
                  try {
                    after(await call('/backup/restore-path', { path }))
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                导入
              </Btn>
            </div>,
          ]
        )}
      </Card>
      <Card className="ab-backup-exclusions" title="不会带过去的内容" desc="迁移后需要在新电脑上重新配置。">
        <ul>
          <li>DSH 设置、模型密钥和当前 AuraBot 工作区以外的 DSH 会话</li>
          <li>各平台及插件浏览器的登录状态、运行日志和缓存</li>
          <li>翻唱环境和数据目录以外的路径，例如 FFmpeg、本地图片文件夹</li>
        </ul>
        <p>ZIP 中的本地插件源码只会放到 <code>.backup/zips/imported-时间戳/modules</code>，请核对后手动接入。</p>
      </Card>
      {st && <MaintenanceSection st={st} toast={toast} reloadAccounts={reloadAccounts} dirty={dirty} />}
      </div>
    </>
  )
}

export { RemoteBackup } from './RemoteBackup.tsx'
