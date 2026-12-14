import test from 'node:test'
import assert from 'node:assert/strict'
import { runPermissionsCommand } from '../helpers/community-command-functions.js'

const owner = { kind: 'private', userId: '123456' }
const guest = { kind: 'private', userId: '10000002' }
function setup() {
  let config = {
    owners: [{ platform: 'qq', userId: String(owner.userId) }],
    allow: { private: [], groups: [] },
    capabilityAllow: { image: [], song: [], video: [] },
    commandAllow: {},
  }
  const deps = {
    getConfig: () => config,
    setConfig: (v) => {
      config = v
    },
    extraCommands: [{ name: 'hello', module: 'probe', aliases: [], description: '', authority: 1 }],
  }
  return {
    deps,
    config: () => config,
    call: (arg, msg = owner) => runPermissionsCommand(arg, msg, deps),
  }
}

test('owner can inspect and change independent permissions without implicitly granting chat', () => {
  const x = setup()
  assert.match(x.call('添加 生图 10000002'), /无法授予/)
  assert.deepEqual(x.config().allow.private, [])
  assert.match(x.call('授权 10000002 私聊 reset'), /已添加/)
  assert.match(x.call('授权 10000002 model ext:probe:admin'), /无法授予/)
  assert.equal(x.config().commandAllow.model, undefined)
  assert.match(x.call('添加 命令 ext:probe:hello 10000002'), /已添加/)
  assert.match(x.call('10000002'), /reset/)
  assert.match(x.call('列表 命令 reset'), /10000002/)
  assert.match(x.call('添加 群 1234567'), /已添加/)
  assert.match(x.call('档位 all'), /用法/)
  assert.match(x.call('档位 owner'), /设为 owner/)
  assert.equal(x.config().whitelistLevel, 'owner')
  assert.match(x.call('档位 off'), /用法/)
  assert.match(x.call('档位 invalid'), /用法/)
  assert.match(x.call('档位 off', guest), /主人私聊/)
  assert.match(x.call('移除 私聊 10000002'), /暂不生效/)
  assert.deepEqual(x.config().commandAllow.reset, ['10000002'])
  assert.match(x.call('移除 命令 reset 10000002'), /已移除/)
  assert.deepEqual(x.config().commandAllow.reset, [])
  assert.match(x.call('添加 命令 permissions 10000002'), /无法授予/)
  assert.match(x.call('添加 私聊 12/3'), /用户 ID 或群 ID/)
})

test('permission administration is reserved for the owner private chat', async () => {
  const x = setup()
  assert.match(x.call('添加 私聊 10000002', guest), /主人私聊/)
  assert.match(x.call('添加 私聊 10000002', { ...owner, kind: 'group' }), /主人私聊/)
  assert.deepEqual(x.config().allow.private, [])
})
