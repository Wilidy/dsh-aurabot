import { tempV2Dir } from '../helpers/v2-data.js'
import { test } from 'node:test'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { modelPreferences } from '../../packages/modules/llm/selection.ts'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { changePermissions } from '../../src/chat/policy/rules/permission.ts'
import { canDelegate, commandKey } from '../../src/chat/policy/rules/delegation.ts'
import { normalize } from '../../src/core/config/index.ts'

const owner = '10000001'
const guest = '10000002'
const guest2 = '10000003'

test('授权按私聊、命令和用户分别检查，扩展命令按模块身份成键', () => {
  const cfg = normalize({
    owners: [{ platform: 'alpha', userId: owner }],
    allow: { private: [guest] },
    commandAllow: { reset: [guest], 'ext:other:画图': [guest] },
  })
  const dm = { type: 'private', userId: guest, authority: 2 }
  assert.equal(canDelegate(cfg, dm, 'reset'), true)
  const scoped = normalize({
    inboundAccess: { privateUsers: [{ platform: 'alpha', botId: 'a', id: guest }] },
    commandAllow: { reset: [guest] },
  })
  assert.equal(canDelegate(scoped, { ...dm, bot: { platform: 'alpha', id: 'a' } }, 'reset'), true)
  assert.equal(canDelegate(scoped, { ...dm, bot: { platform: 'alpha', id: 'b' } }, 'reset'), false)
  assert.equal(canDelegate(cfg, dm, 'model'), false)
  assert.equal(canDelegate(cfg, { ...dm, authority: 1 }, 'reset'), false)
  assert.equal(
    commandKey({ name: 'hello', module: 'market-author/hello' }),
    'ext:market-author/hello:hello',
  )
  assert.equal(canDelegate(cfg, { ...dm, type: 'group' }, 'reset'), false)
  assert.equal(canDelegate(cfg, { ...dm, userId: guest2 }, 'reset'), false)
  assert.equal(commandKey({ name: 'reset', module: 'commands' }), 'reset')
  assert.equal(commandKey({ name: 'off', module: 'commands' }), '')
  assert.equal(commandKey({ name: '画图', module: 'other' }), 'ext:other:画图')
  assert.equal(commandKey({ name: '画图', module: '../other' }), '')
  assert.equal(canDelegate(cfg, dm, commandKey({ name: '画图', module: 'other' })), true)
  assert.equal(canDelegate(cfg, dm, commandKey({ name: '画图', module: 'another' })), false)
})

test('私聊扩展命令只在已授权的账号上执行；撤销与受限操作即时生效', async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-delegated-'))
  process.env.AURABOT_DATA_DIR = root
  const botId = 'alpha:debug'
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      enabled: true,
      owners: [{ platform: 'alpha', botId, userId: owner }],
      inboundAccess: {
        privateUsers: [{ platform: 'alpha', id: guest }],
        groups: [{ platform: 'alpha', id: '30000003' }],
      },
      modules: { probe: { enabled: true } },
    }),
  )
  const probe = join(root, 'modules', 'probe')
  mkdirSync(probe, { recursive: true })
  writeFileSync(
    join(probe, 'package.json'),
    JSON.stringify({
      name: 'probe',
      type: 'module',
      main: 'index.mjs',
      version: '1.0.0',
      aurabot: { api: 3 },
    }),
  )
  writeFileSync(
    join(probe, 'index.mjs'),
    `export function apply(ctx) {
    ctx.private().command('hello').authority(3).action(({session}) => session.send('probe ok'))
  }`,
  )
  const fake = createFakeDsh({ brain: async () => '' })
  const api = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  t.after(async () => {
    fake.dispose()
    await api.dispose?.()
  })
  await api.ready
  const headers = { 'content-type': 'application/json' }
  const request = async (path, body) => (await fake.call(path, body, headers)).json()
  const say = async (type = 'private') =>
    JSON.stringify(
      (
        await request('/debug/adapter', {
          platform: 'alpha',
          type,
          userId: guest,
          channelId: type === 'private' ? guest : '30000003',
          text: '/hello',
        })
      ).sent,
    )
  const edit = async (changes) => {
    const commands = (await request('/commands')).list
    const result = changePermissions(api.getConfig(), { id: guest, kind: 'private', changes }, commands)
    if (!result.ok) return result
    return request('/save', { commandAllow: result.config.commandAllow })
  }
  const grant = await request('/panel/identities/edit', {
    action: 'save',
    platform: 'alpha',
    botId,
    id: guest,
    kind: 'user',
    level: 2,
    alias: '',
  })
  assert.ok(grant.ok, grant.message)
  assert.doesNotMatch(await say(), /probe ok/)
  const key = 'ext:probe:hello'
  const oldRoute = await request('/permissions/subject', { id: guest, changes: { [key]: true } })
  assert.equal(oldRoute.ok, false)
  assert.doesNotMatch(await say(), /probe ok/)
  const enabled = await edit({ [key]: true })
  assert.ok(enabled.ok, enabled.message)
  assert.match(await say(), /probe ok/)
  assert.doesNotMatch(await say('group'), /probe ok/)
  assert.equal((await edit({ [key]: false, off: true })).ok, false)
  assert.match(await say(), /probe ok/)
  assert.ok((await edit({ [key]: false })).ok)
  assert.doesNotMatch(await say(), /probe ok/)
})

test('模型选择按登录身份与房间保存，重启后可单独清除', (t) => {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-models-'))
  t.after(() => cleanupDir(dir))
  const file = join(dir, 'models.json')
  const first = { platform: 'telegram', botId: 'a', type: 'private', id: '42' }
  const other = { ...first, botId: 'b' }
  const choice = { provider: 'vendor', model: 'scheduled' }
  const load = () => modelPreferences(file, async () => [])
  load().set(first, 'login', choice)
  const models = load()
  assert.deepEqual(models.get(first, 'login'), choice)
  for (const target of [other, { ...first, platform: 'qq' }, { ...first, type: 'group' }]) {
    assert.equal(models.get(target, 'login'), null)
  }
  assert.equal(models.get(first, 'replacement'), null)
  models.set(other, 'login', choice)
  models.set(first, 'login', null)
  assert.equal(load().get(first, 'login'), null)
  assert.deepEqual(load().get(other, 'login'), choice)
})

test('市场版主人命令沿用原有授权键和敏感指令限制', async () => {
  const { commandKey } = await import('../../src/chat/policy/rules/delegation.ts')
  assert.equal(commandKey({ module: 'shangxueink/commands', name: 'status' }), 'status')
  assert.equal(commandKey({ module: 'shangxueink/commands', name: 'permissions' }), '')
})
