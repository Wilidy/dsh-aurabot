import {
  resetPending,
  cancelReset,
  scheduleReset,
  listHistorySnapshots,
  rollbackPending,
  scheduleRollback,
  cancelRollback,
} from '../../backup/reset.ts'

export function registerDataRoutes({
  versionBusy, bootId, resetError, archiveSessions, resumeSessions, restart, log, route, readBody,
}) {
  let archiving = false
  let restarting = false
  const dataBusy = () => archiving || restarting || resetPending() || rollbackPending()
  route('/data/reset', async (req, res) => {
    if (req.method === 'GET')
      return { ok: true, bootId, pending: resetPending(), restarting, resetError }
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const body = await readBody(req)
    if (restarting) return { ok: true, bootId, pending: true, restarting }
    if (versionBusy()) return { ok: false, message: '请先完成框架版本切换、备份读取或数据恢复。' }
    if (archiving) return { ok: false, message: '正在归档 Harness 会话，请稍候' }
    if (body?.cancel === true) {
      cancelReset()
      resumeSessions()
      resetError = ''
      log.info('已取消数据重置')
    } else {
      if (body?.confirmation !== '重置全部数据') return { ok: false, message: '请输入完整确认文字' }
      archiving = true
      try {
        await archiveSessions()
        scheduleReset(body.backup !== false)
      } catch (error) {
        if (!resetPending()) resumeSessions()
        return { ok: false, message: '重置前准备失败：' + error.message }
      } finally {
        archiving = false
      }
      resetError = ''
      if (restart) {
        restarting = true
        let started = false
        const run = () => {
          if (started) return
          started = true
          Promise.resolve()
            .then(restart)
            .catch((error) => {
              restarting = false
              resetError = String(error?.message || error)
              log.error('重载 AuraBot 失败：' + resetError)
            })
        }
        res.once('finish', run)
        res.once('close', run)
      }
      log.info(restarting ? '已确认重置，正在重新加载 AuraBot' : '已预约重置全部数据')
    }
    return { ok: true, bootId, pending: resetPending(), restarting }
  })

  route('/data/history', async () => ({
    ok: true,
    bootId,
    pending: rollbackPending(),
    restarting,
    snapshots: listHistorySnapshots(),
  }))

  route('/data/rollback', async (req, res) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const body = await readBody(req)
    if (restarting) return { ok: true, bootId, pending: true, restarting }
    if (versionBusy()) return { ok: false, message: '请先完成框架版本切换、备份读取或数据恢复。' }
    if (archiving) return { ok: false, message: '正在归档 Harness 会话，请稍候' }
    if (body?.cancel === true) {
      cancelRollback()
      resumeSessions()
      log.info('已取消历史回滚')
      return { ok: true, bootId, pending: rollbackPending(), restarting }
    }
    const snapshotId = String(body?.snapshotId || '').trim()
    if (!snapshotId) return { ok: false, message: '请选择要恢复的历史快照' }
    archiving = true
    try {
      await archiveSessions()
      scheduleRollback(snapshotId)
    } catch (error) {
      if (!rollbackPending()) resumeSessions()
      return { ok: false, message: '准备历史回滚失败：' + error.message }
    } finally {
      archiving = false
    }
    if (restart) {
      restarting = true
      let started = false
      const run = () => {
        if (started) return
        started = true
        Promise.resolve()
          .then(restart)
          .catch((error) => {
            restarting = false
            resetError = String(error?.message || error)
            log.error('历史回滚重载 AuraBot 失败：' + resetError)
          })
      }
      res.once('finish', run)
      res.once('close', run)
    }
    log.info(
      restarting
        ? `已确认回滚到 ${snapshotId}，正在重新加载 AuraBot`
        : `已预约回滚到 ${snapshotId}`,
    )
    return { ok: true, bootId, pending: rollbackPending(), restarting }
  })

  return dataBusy
}
