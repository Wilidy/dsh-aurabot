import test from 'node:test'
import assert from 'node:assert/strict'
import { copySecretFlags, maskSecretFields } from '../../client/core/api/api.ts'
import { isStoredSecret, readPanelSecret } from '../../client/core/api/secret.ts'
import { panelSecret } from '../../packages/app/panel/system/secret-field.ts'
import { findMissingRequiredFields } from '../../client/tabs/system/required-fields.ts'
import { publicPluginSettings } from '../../src/core/config/plugin-settings.ts'

const id = 'shangxueink/steam-friend-status'
const fields = [{ key: 'SteamApiKey', label: 'Steam Web API Key', type: 'password', required: true }]
const schemas = new Map([[id, fields]])
const snapshot = (settings) => ({ ext: publicPluginSettings({ [id]: settings }, schemas) })

test('首次保存密码后，提交路径只含密码本身也能同步启动校验标记', () => {
  const draft = snapshot({})
  const saved = draft.ext[id]
  assert.equal(findMissingRequiredFields(fields, saved).length, 1)
  for (const key of ['first', 'changed', '']) {
    const snap = snapshot({ SteamApiKey: key })
    saved.SteamApiKey = snap.ext[id].SteamApiKey
    copySecretFlags(draft, snap)
    maskSecretFields(draft)
    assert.deepEqual(saved, { SteamApiKey: '', SteamApiKeySet: Boolean(key) })
    assert.equal(findMissingRequiredFields(fields, saved).length, key ? 0 : 1)
  }
})

test('保存中继续编辑时只遮盖已提交的密码，保留新输入和主动清空', () => {
  const submitted = { ext: { [id]: { SteamApiKey: 'first' } } }
  const snap = snapshot(submitted.ext[id])
  for (const value of ['first', 'changed', null]) {
    const current = { ext: { [id]: { SteamApiKey: value, interval: 90 } } }
    copySecretFlags(current, snap)
    maskSecretFields(current, submitted)
    assert.deepEqual(current.ext[id], {
      SteamApiKey: value === 'first' ? '' : value,
      SteamApiKeySet: true,
      interval: 90,
    })
    assert.equal(findMissingRequiredFields(fields, current.ext[id]).length, value === null ? 1 : 0)
  }
})

test('实例的密码标记独立同步，保存期间新增的实例不会丢失输入', () => {
  const row = (id, key) => ({ id, config: { SteamApiKey: key } })
  const submitted = { instances: [row('a', 'first')] }
  const current = { instances: [row('a', 'first'), row('b', 'second')] }
  const snap = snapshot(submitted).ext[id]
  snap.otherSet = true
  copySecretFlags(current, snap)
  current.instances[1].config.SteamApiKeySet = false
  maskSecretFields(current, submitted)
  assert.equal(Object.hasOwn(current, 'otherSet'), false)
  assert.deepEqual(current.instances[0].config, { SteamApiKey: '', SteamApiKeySet: true })
  assert.deepEqual(current.instances[1].config, { SteamApiKey: 'second', SteamApiKeySet: false })
})

test('密码框和 JSON 编辑器只在已保存且当前仍是占位值时读取原值', async (t) => {
  assert.equal(isStoredSecret(true, ''), true)
  assert.equal(isStoredSecret(true, undefined), true)
  assert.equal(isStoredSecret(false, ''), false)
  assert.equal(isStoredSecret(true, 'new'), false)
  assert.equal(isStoredSecret(true, null), false)
  const ref = { module: id, key: 'SteamApiKey' }
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(url, '/aurabot/api/panel/secret')
    assert.equal(request.method, 'POST')
    assert.equal(request.cache, 'no-store')
    assert.equal(request.headers['x-aurabot-reveal'], '1')
    assert.deepEqual(JSON.parse(request.body), ref)
    return Response.json({ ok: true, value: 'first' })
  })
  assert.equal(await readPanelSecret(ref), 'first')
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ ok: false }, { status: 403 }))
  await assert.rejects(readPanelSecret(ref), /无法读取/)
})

test('查看密码按插件、实例或机器人隔离，找不到单独配置时不返回默认密码', () => {
  const ref = { module: id, key: 'SteamApiKey' }
  const config = (value) => ({ config: { SteamApiKey: value } })
  const cfg = {
    ext: { [id]: { SteamApiKey: 'base', instances: [{ id: 'a', ...config('instance') }] } },
    botOverrides: { [id]: { 'qq:1': config('one'), 'qq:2': config('two') } },
  }
  const read = (scope) => panelSecret(cfg, schemas, { ...ref, ...scope })
  assert.equal(read({}), 'base')
  assert.equal(read({ instance: 'a' }), 'instance')
  assert.equal(read({ botScope: 'qq:1' }), 'one')
  assert.equal(read({ botScope: 'qq:2' }), 'two')
  assert.throws(() => read({ botScope: 'qq:3' }), /未找到/)
  assert.throws(() => read({ instance: 'b' }), /未找到/)
  assert.throws(() => read({ key: 'other' }), /未找到/)
})
