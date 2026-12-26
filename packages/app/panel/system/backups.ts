import { mkdirSync } from 'node:fs'
import {
  listBackups,
  pendingRestore,
  pendingModules,
  createBackup,
  stageReceivedBackup,
  stageRestore,
  cancelRestore,
} from '../../backup/backup.ts'
import { dataDir } from '../../../../src/core/store/index.ts'
import { workspaceDirOf } from '../../../../src/core/config/workspace.ts'
import { mergeFromPanel } from '../../../../src/core/config/index.ts'
import {
  pushBackup,
  hasLocalGit,
  recordLocalBackup,
  listWebdavBackups,
  downloadWebdavBackup,
} from '../../backup/backup-push.ts'
import {
  createFullSnapshot,
  listHistorySnapshots,
  rollbackPending,
  snapshotsParentDir,
} from '../../backup/reset.ts'

export function registerBackups({
  database,
  http,
  VERSION,
  getConfig,
  log,
  openFolder,
  isUnloaded,
  setConfig,
}) {
  const { route, readRaw, readBody } = http
  let gitProbe: Promise<boolean> | undefined
  const localGit = () => (gitProbe ??= hasLocalGit())
  let backupJob = null,
    zipJob = null,
    pushJob = null,
    pushTimer: ReturnType<typeof setTimeout> | undefined
  const dispose = () => {
    if (pushTimer) clearTimeout(pushTimer)
    pushTimer = undefined
  }

  const backupAction = (run) => async (req) => {
    if (req.method !== 'POST' || req.headers?.['x-aurabot-backup'] !== '1')
      return { ok: false, message: '请从面板发起操作' }
    return run(req)
  }
  route('/backup/state', async () => {
    let snapshotsDir = dataDir('backups')
    try {
      snapshotsDir = snapshotsParentDir()
    } catch {}
    return {
      ok: true,
      job: backupJob,
      zipJob,
      snapshots: listHistorySnapshots(),
      snapshotsDir,
      rollbackPending: rollbackPending(),
      list: listBackups(),
      localGit: await localGit(),
      pending: pendingRestore(),
      modules: pendingModules(),
      dir: snapshotsDir,
      zipDir: dataDir('backups'),
    }
  })
  route(
    '/backup/create',
    backupAction(async () => {
      if (backupJob?.running || zipJob?.running) return { ok: false, message: '上一个备份还在进行' }
      zipJob = null
      backupJob = { running: true, kind: 'snapshot', done: 0, total: 0 }
      Promise.resolve()
        .then(() =>
          createFullSnapshot({
            kind: 'backup',
            onProgress: (p) => {
              backupJob = { ...backupJob, ...p }
            },
          }),
        )
        .then((snapshot) => {
          backupJob = { running: false, kind: 'snapshot', snapshot }
          log.info(`完整数据备份完成：${snapshot.id}，${snapshot.files} 个文件`)
          startZip()
        })
        .catch((error) => {
          backupJob = { running: false, kind: 'snapshot', error: error.message }
          log.error('完整数据备份失败：', error.message)
        })
      return { ok: true, message: '开始创建完整备份…' }
    }),
  )
  function startZip() {
    zipJob = { running: true, kind: 'zip', done: 0, total: 0 }
    createBackup({
      database: database?.(),
      version: VERSION,
      workspaceDir: workspaceDirOf(getConfig()),
      onProgress: (p) => {
        zipJob = { ...zipJob, ...p }
      },
    })
      .then(async (result) => {
        let revision = '',
          gitError = ''
        if (await localGit()) {
          try {
            revision = await recordLocalBackup(result)
          } catch (error) {
            gitError = String(error?.message || error)
          }
        }
        zipJob = { running: false, kind: 'zip', result, revision, gitError }
        log.info(`ZIP 备份完成：${result.name}，${result.files} 个文件`)
      })
      .catch((error) => {
        zipJob = { running: false, kind: 'zip', error: error.message }
        log.error('ZIP 备份失败：', error.message)
      })
  }
  route('/backup/create-zip', backupAction(async () => {
    if (backupJob?.running || zipJob?.running) return { ok: false, message: '上一个备份还在进行' }
    startZip()
    return { ok: true, message: '开始打包 ZIP 备份…' }
  }))
  route(
    '/backup/open',
    backupAction(async (req) => {
      const body = await readBody(req).catch(() => ({}))
      if (body?.target === 'zip') {
        const dir = dataDir('backups')
        try {
          mkdirSync(dir, { recursive: true })
        } catch {}
        return openFolder(dir)
      }
      try {
        const dir = snapshotsParentDir()
        mkdirSync(dir, { recursive: true })
        return openFolder(dir)
      } catch {
        return openFolder(dataDir('backups'))
      }
    }),
  )
  route(
    '/backup/upload',
    backupAction(async (req) => {
      const buf = await readRaw(req, 2 * 1024 * 1024 * 1024 - 1)
      if (!buf.length) return { ok: false, message: '文件是空的' }
      try {
        return await stageReceivedBackup(buf)
      } catch (error) {
        return { ok: false, message: error.message }
      }
    }),
  )
  route(
    '/backup/restore-path',
    backupAction(async (req) => {
      const path = String((await readBody(req)).path || '')
        .trim()
        .replace(/^"|"$/g, '')
      if (!path) return { ok: false, message: '填备份文件的完整路径' }
      try {
        return await stageRestore(path)
      } catch (error) {
        return { ok: false, message: error.message }
      }
    }),
  )
  route(
    '/backup/cancel',
    backupAction(async () => {
      try {
        cancelRestore()
        return { ok: true, message: '取消了' }
      } catch (error) {
        return { ok: false, message: error.message }
      }
    }),
  )

  const alive = () => {
    try {
      return getConfig().enabled !== false && !isUnloaded()
    } catch {
      return true
    }
  }
  const nextRemoteAt = () => {
    const r = getConfig().backup?.remote
    if (!r?.enabled || !alive()) return null
    const [hh, mm] = String(r.time || '03:30')
      .split(':')
      .map(Number)
    const next = new Date()
    next.setHours(hh, mm, 0, 0)
    if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1)
    return next.toISOString()
  }
  const remoteView = (r: Record<string, any> = getConfig().backup?.remote || {}) => ({
    enabled: !!r.enabled,
    provider: r.provider === 'local' || r.provider === 'webdav' ? r.provider : 'gitee',
    owner: r.owner,
    repo: r.repo,
    branch: r.branch,
    time: r.time,
    keep: r.keep,
    autoCreate: r.autoCreate !== false,
    forceOverwrite: !!r.forceOverwrite,
    hasToken: Boolean(r.token),
    configOnly: r.webdav?.configOnly === true,
    webdav: {
      url: r.webdav?.url || '',
      username: r.webdav?.username || '',
      hasPassword: Boolean(r.webdav?.password),
      configOnly: r.webdav?.configOnly === true,
    },
  })
  route('/backup/remote/state', async () => ({
    ok: true,
    remote: remoteView(),
    job: pushJob,
    nextAt: nextRemoteAt(),
  }))
  route(
    '/backup/remote/config',
    backupAction(async (req) => {
      const patch = { ...(await readBody(req)) }
      if (patch.provider !== undefined && !['local', 'gitee', 'webdav'].includes(patch.provider))
        return { ok: false, message: '请选择可用的备份方式' }
      if (patch.time !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(patch.time))
        return { ok: false, message: '请用 24 小时制填写时间，例如 03:30' }
      if (pushJob?.running) return { ok: false, message: '备份正在推送，请在结束后保存' }
      if (patch.token === '') delete patch.token
      if (patch.webdav?.password === '') delete patch.webdav.password
      setConfig(mergeFromPanel(getConfig(), { backup: { remote: patch } }))
      const r = getConfig().backup.remote
      const where = r.provider === 'local' ? '本地' : r.provider === 'webdav' ? 'WebDAV' : 'Gitee'
      log.info(`备份设置已更新｜${where}，${r.enabled ? '每天 ' + r.time : '自动备份已关闭'}`)
      return { ok: true, message: '备份设置已保存', remote: remoteView() }
    }),
  )
  const doPush = async (pack) => {
    if (getConfig().backup?.remote?.provider === 'local') return { ok: false, message: '本地备份不会上传到云端' }
    if (pushJob?.running) return { ok: false, message: '上一次推送还没跑完' }
    if (backupJob?.running || zipJob?.running) return { ok: false, message: '正在打包，等这轮打包完再推' }
    pushJob = { running: true, pack: !!pack, at: Date.now() }
    try {
      const remote: Record<string, any> = getConfig().backup?.remote || {}
      const configOnly = remote.provider === 'webdav' && remote.webdav?.configOnly === true
      let sourceName = ''
      if (pack || configOnly) {
        const result = await createBackup({
          database: database?.(),
          version: VERSION,
          workspaceDir: workspaceDirOf(getConfig()),
          configOnly,
        })
        sourceName = result.name
        log.info(
          `${configOnly ? '仅配置' : ''}云备份打包完成：${result.name}，${result.files} 个文件`,
        )
      }
      const r = await pushBackup(remote, { version: VERSION, sourceName })
      pushJob = { running: false, ok: true, result: r, at: Date.now() }
      log.info(`云备份推送完成：${r.message}`)
    } catch (error) {
      pushJob = { running: false, ok: false, error: error.message, at: Date.now() }
      log.error('云备份推送失败：', error.message)
    }
    return { ok: !pushJob.error, message: pushJob.error || pushJob.result?.message || '已完成推送' }
  }
  route(
    '/backup/push',
    backupAction(async req => {
      const input = await readBody(req)
      if (input?.provider && input.provider !== getConfig().backup?.remote?.provider)
        return { ok: false, message: '备份方式已改变，请刷新后再推送' }
      return doPush(input?.pack === true)
    }),
  )
  route(
    '/backup/remote/list',
    backupAction(async () => {
      const r: any = getConfig().backup?.remote || {}
      if (r.provider !== 'webdav') return { ok: false, message: '先把云备份方式切到 WebDAV' }
      try {
        return await listWebdavBackups(r)
      } catch (error) {
        return { ok: false, message: error.message }
      }
    }),
  )
  route(
    '/backup/remote/restore',
    backupAction(async (req) => {
      const r: any = getConfig().backup?.remote || {}
      if (r.provider !== 'webdav') return { ok: false, message: '先把云备份方式切到 WebDAV' }
      const name = String((await readBody(req)).name || '')
      if (!/^aurabot-(?:backup|config)-\d{8}-\d{4}\.zip$/.test(name))
        return { ok: false, message: '备份文件名不对' }
      try {
        const got = await downloadWebdavBackup(r, name)
        const result = await stageReceivedBackup(got.buffer, name)
        log.info(`已从 WebDAV 拉回备份：${name}（${got.buffer.length} 字节）`)
        return result
      } catch (error) {
        return { ok: false, message: error.message }
      }
    }),
  )
  const scheduleRemoteBackup = () => {
    if (pushTimer) {
      clearTimeout(pushTimer)
      pushTimer = null
    }
    const next = nextRemoteAt()
    if (!next) return
    pushTimer = setTimeout(() => {
      pushTimer = undefined
      const config = getConfig().backup?.remote
      if (!config?.enabled || !alive()) return
      scheduleRemoteBackup()
      if (config.provider === 'local') {
        if (!backupJob?.running && !zipJob?.running && !pushJob?.running) startZip()
      } else void doPush(true)
    }, Math.max(1, Date.parse(next) - Date.now()))
    pushTimer.unref?.()
  }
  return { scheduleRemoteBackup, dispose }
}
