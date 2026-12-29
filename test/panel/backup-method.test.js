import { test } from 'node:test'
import assert from 'node:assert/strict'
import { backupForm, backupMethod, backupPatch } from '../../client/tabs/system/backup/method.ts'

test('空配置优先本地备份，已使用的云备份沿用原方式', () => {
  assert.equal(backupMethod({ provider: 'gitee' }), 'local')
  assert.equal(backupMethod({ provider: 'gitee', enabled: true }), 'gitee')
  assert.equal(backupMethod({ owner: 'owner', repo: 'private' }), 'gitee')
  assert.equal(backupMethod({ provider: 'webdav' }), 'webdav')
  assert.equal(backupMethod({ provider: 'local', repo: 'private' }), 'local')
  assert.equal(backupForm().enabled, true)
  assert.equal(backupForm({ provider: 'local', enabled: false }).enabled, false)
  assert.equal(backupForm({ provider: 'webdav' }).enabled, false)
})

test('备份保存只提交选中方式的设置，不带上其他方式的密码或令牌', () => {
  const form = { ...backupForm(), enabled: true, webdavPassword: 'webdav-secret', token: 'gitee-secret' }
  assert.deepEqual(backupPatch(form), { enabled: true, provider: 'local', time: '03:30' })
  const gitee = backupPatch({ ...form, provider: 'gitee' })
  assert.equal(gitee.token, form.token)
  assert.equal(gitee.webdav, undefined)
  const webdav = backupPatch({ ...form, provider: 'webdav' })
  assert.equal(webdav.webdav.password, form.webdavPassword)
  assert.equal(webdav.token, undefined)
  assert.equal(backupPatch(backupForm({ provider: 'webdav' })).webdav.password, undefined)
})
