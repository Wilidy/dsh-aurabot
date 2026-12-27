import React, { useEffect, useState } from '../../../core/ui/react.ts'
import { confirmAction } from '../../../core/ui/dialog.ts'
import { Btn } from '../../../core/ui/ui.ts'

export function GitRollback({ source, blocked, pending, call, toast, onRestored, setBusy }) {
  const [records, setRecords] = useState(null)
  const [working, setWorking] = useState('')
  const [error, setError] = useState('')
  const label = source === 'local' ? '本地 Git' : 'Gitee 云端 Git'
  const run = async (row?) => {
    if (working || blocked || (row && pending)) return
    if (row && !(await confirmAction(
      '确定回滚到' + label + ' 备份「' + row.name + '」（' + row.revision.slice(0, 10) + '）？\n\n' +
      '重启 DSH 后，备份中的配置、记忆和会话等将替换当前数据。被替换的文件会留存，重启前可在「恢复」中取消。',
    ))) return
    setWorking(row?.revision || 'list')
    setBusy(true)
    setError('')
    try {
      const result = row
        ? await call('/backup/git/rollback', { source, revision: row.revision, confirmed: true })
        : await call('/backup/git/history', { source })
      if (!result?.ok) throw Error(result?.message || '无法读取备份。')
      if (!row) return setRecords(result.list)
      toast(result.message, 'ok')
      await onRestored()
    } catch (e) {
      setError(e.message || '网络异常，请刷新后重试。')
    } finally {
      setBusy(false)
      setWorking('')
    }
  }
  useEffect(() => {
    if (source === 'local' && !blocked && records === null && !error) void run()
  }, [source, blocked])
  return (
    <div style={{ marginTop: 14 }}>
      <div className="ab-section-title">{label} 数据回滚</div>
      <p className="ab-small ab-muted">
        仅显示最近 5 条提交。{source === 'gitee' && '读取记录时会从私有仓库下载备份数据，回滚时自动合并分卷。'}
        {pending && '已有待恢复的任务，请先完成或取消。'}
      </p>
      <Btn small disabled={blocked || !!working} trackBusy={false} onClick={() => run()}>
        <span className="backup-record-label" aria-live="polite">
          {working === 'list' ? '读取中…' : records || source === 'local' ? '刷新记录' : '读取备份记录'}
        </span>
      </Btn>
      {error && <div role="alert" className="ab-note err">{error}</div>}
      {records?.length === 0 && <p className="ab-small ab-muted">还没有 Git 备份记录。</p>}
      {records?.map(row => (
        <div className="ab-flex" key={row.revision}
          style={{ padding: '8px 0', alignItems: 'center', borderBottom: '1px solid var(--ab-line)' }}>
          <div className="ab-small" style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            {row.name}
            <div className="ab-muted">{new Date(row.timestamp).toLocaleString('zh-CN')} · {row.revision.slice(0, 10)}</div>
          </div>
          <Btn small disabled={blocked || pending} onClick={() => run(row)}>
            {working === row.revision ? '校验中…' : '回滚'}
          </Btn>
        </div>
      ))}
    </div>
  )
}
