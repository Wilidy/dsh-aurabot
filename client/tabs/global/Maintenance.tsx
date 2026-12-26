import React from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { useState, useEffect } from '../../core/ui/react.ts'
import { get, post } from '../../core/api/api.ts'
import { confirmAction } from '../../core/ui/dialog.ts'
import { Btn, Card, Row } from '../../core/ui/ui.ts'
import { RollbackProgress, useRollbackProgress } from '../../shell/V1Rollback.tsx'

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

export function HistoryRollback({ toast }) {
  const [snapshots, setSnapshots] = useState(null as any[] | null)
  const [pending, setPending] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [busyId, setBusyId] = useState('')

  const load = async () => {
    try {
      const r = await get('/data/history')
      if (r.ok === false) return
      setSnapshots(Array.isArray(r.snapshots) ? r.snapshots : [])
      setPending(Boolean(r.pending))
      setRestarting(Boolean(r.restarting))
    } catch {
      setSnapshots([])
    }
  }
  useEffect(() => {
    void load()
  }, [])

  const restore = async (snap) => {
    const atText = new Date(snap.createdAt).toLocaleString('zh-CN')
    const ok = await confirmAction(
      `确定回滚到「${snap.label}（${atText}）」吗？\n\n系统会先将你当前正在使用的全部数据自动备份为一条新历史节点，再导入所选快照；原有历史快照不会被删除或修改。`,
    )
    if (!ok) return
    setBusyId(snap.id)
    try {
      const r = await post('/data/rollback', { snapshotId: snap.id })
      if (!r.ok) return toast(r.message || '回滚失败', 'err')
      setPending(Boolean(r.pending))
      if (r.restarting) {
        sessionStorage.setItem('aurabot.reset-boot', r.bootId)
        setRestarting(true)
        window.dispatchEvent(new Event('aurabot:reset'))
      }
      toast(
        r.restarting
          ? '已备份当前数据，正在回滚并重新加载 AuraBot'
          : '已预约历史回滚，等待宿主重新加载插件',
        'ok',
      )
    } catch {
      toast('历史回滚请求失败，请刷新后重试', 'err')
    } finally {
      setBusyId('')
    }
  }

  const cancel = async () => {
    setBusyId('__cancel__')
    try {
      const r = await post('/data/rollback', { cancel: true })
      if (!r.ok) return toast(r.message || '取消失败', 'err')
      setPending(false)
      toast('已取消历史回滚', 'ok')
    } finally {
      setBusyId('')
    }
  }

  return (
    <Card
      title="历史回滚 · 本地数据快照"
      desc="这里可恢复重置或回滚前自动保留的本地数据快照，恢复前会先备份当前数据。其他历史数据请在备份插件中回滚。框架版本请查看「V2 框架版本」。"
      right={
        <Btn small kind="ghost" disabled={Boolean(busyId) || restarting} onClick={load}>
          刷新列表
        </Btn>
      }
    >
      {restarting ? (
        <p role="status">正在回滚并重新加载 AuraBot…</p>
      ) : pending ? (
        <Row label="有一条待执行的历史回滚任务">
          <Btn small disabled={Boolean(busyId)} onClick={cancel}>
            取消回滚
          </Btn>
        </Row>
      ) : snapshots === null ? (
        <p className="ab-muted ab-small">正在扫描历史快照…</p>
      ) : snapshots.length === 0 ? (
        <p className="ab-muted ab-small">
          暂未检测到历史快照。执行“重置全部数据（勾选保留备份）”或历史回滚后，快照会出现在这里。
        </p>
      ) : (
        <div className="ab-grid">
          {snapshots.map((snap) => (
            <Row
              key={snap.id}
              label={`${snap.label} · ${new Date(snap.createdAt).toLocaleString('zh-CN')}`}
              hint={`${snap.files} 个文件 · ${formatBytes(snap.sizeBytes)} · ${snap.id}`}
            >
              <Btn small disabled={Boolean(busyId)} onClick={() => restore(snap)}>
                {busyId === snap.id ? '正在准备回滚…' : '恢复到此节点'}
              </Btn>
            </Row>
          ))}
        </div>
      )}
    </Card>
  )
}

export function ResetData({ toast, disabled }) {
  const [legacy, setLegacy] = useState(false)
  useEffect(() => {
    get('/panel/v1/detected')
      .then((r) => setLegacy(!!r?.detected))
      .catch(() => {})
  }, [])
  const openLegacy = async () => {
    try {
      const result = await post('/panel/v1/open-folder', {})
      if (!result?.ok) toast(result?.message || '打开数据文件夹失败', 'err')
    } catch {
      toast('打开数据文件夹失败', 'err')
    }
  }
  const [pending, setPending] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [backup, setBackup] = useState(true)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    get('/data/reset')
      .then((r) => setPending(Boolean(r.pending)))
      .catch(() => toast('读取数据重置状态失败', 'err'))
  }, [])
  const submit = async (cancel) => {
    setBusy(true)
    try {
      const r = await post(
        '/data/reset',
        cancel ? { cancel: true } : { backup, confirmation: pending ? '重置全部数据' : text },
      )
      if (!r.ok) return toast(r.message, 'err')
      setPending(r.pending)
      setConfirming(false)
      setText('')
      if (r.restarting) {
        sessionStorage.setItem('aurabot.reset-boot', r.bootId)
        setRestarting(true)
        window.dispatchEvent(new Event('aurabot:reset'))
      }
      toast(
        r.restarting
          ? '正在重置并重新加载 AuraBot'
          : r.pending
            ? '已预约重置，等待宿主重新加载插件'
            : '已取消重置',
        'ok',
      )
    } catch {
      toast('重置请求失败，请刷新后查看状态', 'err')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card
      title="重置全部数据"
      desc="先归档 AuraBot 创建的所有 Harness 会话，再清除账号、配置、市场插件和聊天记录，最后重新加载 AuraBot。"
    >
      {restarting ? (
        <p role="status">正在重新加载，完成后将返回概览…</p>
      ) : pending ? (
        <Row label="有一条待执行的重置请求">
          <Btn disabled={busy} onClick={() => submit(false)}>
            重置并重新加载
          </Btn>
          <Btn disabled={busy} onClick={() => submit(true)}>
            取消重置
          </Btn>
        </Row>
      ) : confirming ? (
        <Row label="输入「重置全部数据」以确认">
          <label>
            <input type="checkbox" checked={backup} onChange={(e) => setBackup(e.target.checked)} />
            保留重置前的数据备份
          </label>
          <FieldControl
            className="ab-input"
            autoFocus
            aria-label="重置确认文字"
            value={text}
            onChange={(e) => setText(e.target.value)}
            data-empty={(text ?? '') === '' || undefined}
          />
          <Btn
            kind="ghost"
            onClick={() => {
              setConfirming(false)
              setText('')
            }}
          >
            取消
          </Btn>
          <Btn
            kind="danger"
            disabled={disabled || busy || text !== '重置全部数据'}
            onClick={() => submit(false)}
          >
            {busy ? '正在归档会话…' : '确认重置'}
          </Btn>
        </Row>
      ) : (
        <Btn kind="danger" disabled={disabled} onClick={() => setConfirming(true)}>
          重置全部数据
        </Btn>
      )}
      {legacy && (
        <Row
          label="检测到 V1 数据"
          hint="重置只影响当前数据目录。请保留 V1、canvas、harbor、独立备份和其他不确定的文件。旧版 v2 文件夹请用「V2 测试版数据」单独检测。"
        >
          <Btn disabled={disabled || busy} onClick={openLegacy}>
            打开数据文件夹
          </Btn>
        </Row>
      )}
    </Card>
  )
}

export function MaintenanceActions({ toast }) {
  const [task, setTask] = useState(null)
  const [confirming, setConfirming] = useState(false)
  const [verified, setVerified] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const locked = submitting || task?.busy || task?.restart
  useEffect(() => {
    let live = true
    get('/panel/v1/rollback').then(({ rollback }) => {
      if (live && rollback) setTask({ ...rollback, busy: rollback.busy || rollback.pendingReload })
    })
    return () => {
      live = false
    }
  }, [])
  useRollbackProgress(!!task?.busy, setTask)
  const submit = async () => {
    if (!confirming || !verified || locked) return
    setSubmitting(true)
    try {
      const r = await post('/panel/v1/rollback', { confirm: true, verify: 'rollback' })
      if (!r.ok || !r.rollback) {
        setTask({ message: r.message || '未能启动回退，请检查插件状态。' })
        return
      }
      setTask(r.rollback)
      setConfirming(false)
      setVerified(false)
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <div className="ab-maintenance">
      <ResetData toast={toast} disabled={!!locked} />
      <Card
        title="回退到 V1 版本"
        desc="如果升级后无法正常使用，可安装 V1 最新正式版。保留两个版本各自的数据，V2 新增的记忆和设置不会同步到 V1。"
      >
        {task && <RollbackProgress task={task} />}
        {!task?.busy && !task?.restart && (
          <>
            {confirming ? (
              <div className="ab-grid">
                <p className="ab-note warn">
                  请先备份重要数据。回退会重载插件并打开 V1 概览。若原 V1
                  数据已清除，回退无法恢复这些数据。
                </p>
                <label className="ab-flex">
                  <input
                    type="checkbox"
                    checked={verified}
                    disabled={submitting}
                    onChange={(e) => setVerified(e.target.checked)}
                  />
                  我已了解数据范围，确认安装 V1 最新正式版
                </label>
                <div className="ab-flex">
                  <Btn
                    kind="ghost"
                    disabled={submitting}
                    onClick={() => {
                      setConfirming(false)
                      setVerified(false)
                    }}
                  >
                    取消
                  </Btn>
                  <Btn kind="danger" disabled={submitting || !verified} onClick={submit}>
                    确认回退
                  </Btn>
                </div>
              </div>
            ) : (
              <Btn onClick={() => setConfirming(true)}>回退到 V1 版本</Btn>
            )}
          </>
        )}
      </Card>
    </div>
  )
}
