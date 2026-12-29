import { tempV2Dir } from '../helpers/v2-data.js'

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

const OWNER = '10000001'
const BOT = '20000002'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 10000) => {
  const t = Date.now()
  while (Date.now() - t < ms) {
    if (await fn()) return true
    await sleep(20)
  }
  return false
}

let mock
let fake
const seen = {}

before(async () => {
  const dataDir = tempV2Dir(join(tmpdir(), 'aurabot-dup-command-'))
  process.env.AURABOT_DATA_DIR = dataDir
  process.env.AURABOT_WORKSPACE = join(dataDir, 'ws')
  mock = await startMockOneBot({ selfId: BOT })
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      gateway: 'onebot',
      owners: [{ platform: 'qq', userId: String(OWNER) }],
      inboundAccess: { privateUsers: [{ platform: 'qq', id: OWNER }] },
      ext: {
        'owner-commands': { help: true },
        'adapter-onebot': {
          selfId: BOT,
          httpEnabled: true,
          httpUrl: mock.httpUrl,
          wsUrl: mock.wsUrl,
          httpToken: mock.token,
          wsToken: mock.token,
        },
      },
      voice: { enabled: false },
      stickers: { autoChance: 0, collect: false },
      merge: { enabled: false },

      modules: { 'adapter-onebot': { enabled: true }, 'owner-commands': { enabled: true } },
    }),
  )
  fake = createFakeDsh({ brain: async () => '收到啦' })
  const host = await import('../../packages/app/index.ts')
  await host.apply(fake.ctx).ready
  const reconnect = await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })
  assert.equal(reconnect.json().ok, true, '应该连上假网关')
})

after(async () => {
  fake?.dispose()
  await mock?.close()
  setTimeout(() => process.exit(0), 200).unref()
})

const helpEvent = (id) => ({
  post_type: 'message',
  message_type: 'private',
  sub_type: 'friend',
  self_id: Number(BOT),
  user_id: Number(OWNER),
  time: Math.floor(Date.now() / 1000),
  message_id: id,
  message: [{ type: 'text', data: { text: '/help' } }],
  sender: { user_id: Number(OWNER), nickname: '主人' },
})
const helpSends = () =>
  mock.calls.filter(
    (c) => c.action === 'send_private_msg' && String(c.params.user_id) === String(OWNER),
  )

test('同一条命令被重复投递：只执行一次、只回一条', { timeout: 15000 }, async () => {
  const ev = helpEvent(7001)
  mock.push(ev)
  mock.push(ev)
  assert.equal(await until(() => helpSends().length >= 1), true, '应该执行命令并回复')
  await sleep(400)
  seen.first = helpSends().length
  assert.equal(seen.first, 1, '同 message_id 的命令只能回一条')
})

test('不同 message_id 的命令照常执行', { timeout: 15000 }, async () => {
  const before = helpSends().length
  mock.push(helpEvent(7002))
  assert.equal(await until(() => helpSends().length > before), true, '新消息应该正常执行')
  await sleep(200)
  assert.equal(helpSends().length, before + 1)
})

test('未放行群收到重复的主人指令，内置插件只回复一次', { timeout: 15000 }, async () => {
  const event = {
    ...helpEvent(7003),
    message_type: 'group',
    sub_type: 'normal',
    group_id: 30000003,
    message: [
      { type: 'at', data: { qq: BOT } },
      { type: 'text', data: { text: ' /help' } },
    ],
  }
  const replies = () =>
    mock.calls.filter(
      (c) => c.action === 'send_group_msg' && Number(c.params.group_id) === event.group_id,
    )
  mock.push(event)
  mock.push(event)
  assert.equal(await until(() => replies().length > 0), true)
  await sleep(400)
  assert.equal(replies().length, 1)
  assert.match(JSON.stringify(replies()[0].params.message), /将此群添加至白名单/)
})

test('未准入频道可用口语别名放行并直接临时授权、查询和撤销', async () => {
  const group = 30000004
  const replies = () => mock.calls.filter(c => c.action === 'send_group_msg' && +c.params.group_id === group)
  const invoke = async (id, text) => {
    const before = replies().length
    mock.push({...helpEvent(id), message_type:'group',sub_type:'normal',group_id:group,
      message:[{type:'at',data:{qq:BOT}},{type:'text',data:{text:' '+text}}]})
    assert.ok(await until(()=>replies().length > before), text)
    return JSON.stringify(replies().at(-1).params.message)
  }
  assert.match(await invoke(7004,'我想要把这个群加到白名单里面'),/已将此群添加至白名单/)
  assert.match(await invoke(7005,'/权限 允许 101 视频生成 30'),/30 分钟/)
  assert.match(await invoke(7006,'/权限 查询 101'),/视频生成 允许 · 用户规则/)
  assert.match(await invoke(7007,'/权限 继承 101 视频生成'),/已更新/)
  assert.match(await invoke(7008,'/权限 查询 101'),/视频生成 禁止 · 1 级权限矩阵/)
})
