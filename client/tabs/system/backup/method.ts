export const methods = [
  { value: 'local', label: '自动本地备份' },
  { value: 'gitee', label: 'Gitee 云备份' },
  { value: 'webdav', label: 'WebDAV 云备份' },
]

type State = Record<string, any>
export function backupMethod(remote: State = {}) {
  if (remote.provider === 'local' || remote.provider === 'webdav') return remote.provider
  return remote.enabled || remote.owner || remote.repo || remote.hasToken ? 'gitee' : 'local'
}

export function backupForm(remote: State = {}) {
  return {
    provider: backupMethod(remote),
    enabled: remote.enabled ?? (backupMethod(remote) === 'local'),
    owner: remote.owner || '',
    repo: remote.repo || '',
    token: '',
    branch: remote.branch || 'master',
    time: remote.time || '03:30',
    keep: remote.keep || 7,
    autoCreate: remote.autoCreate !== false,
    forceOverwrite: !!remote.forceOverwrite,
    webdavUrl: remote.webdav?.url || '',
    webdavUsername: remote.webdav?.username || '',
    webdavPassword: '',
    webdavConfigOnly: (remote.webdav?.configOnly ?? remote.configOnly) !== false,
  }
}

export function backupPatch(form: ReturnType<typeof backupForm>) {
  const common = { provider: form.provider, enabled: form.enabled, time: form.time }
  if (form.provider === 'local') return common
  if (form.provider === 'webdav') return {
    ...common, keep: form.keep,
    webdav: {
      url: form.webdavUrl.trim(), username: form.webdavUsername.trim(),
      configOnly: form.webdavConfigOnly,
      ...(form.webdavPassword !== '' && { password: form.webdavPassword }),
    },
  }
  return {
    ...common, keep: form.keep, owner: form.owner.trim(), repo: form.repo.trim(),
    branch: form.branch.trim() || 'master', autoCreate: form.autoCreate,
    forceOverwrite: form.forceOverwrite, ...(form.token !== '' && { token: form.token }),
  }
}
