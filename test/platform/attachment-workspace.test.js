import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { attachmentTools } from '../../packages/modules/chat-tools/attachments.ts'
import { createEnvironmentReview } from '../../packages/modules/chat-tools/environment-review.ts'
import { buildWav, parseWav } from '../../src/core/message/media/wav.ts'
import { h } from '../../src/core/message/element/element.ts'

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'aura-file-test-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const config = {
    workspaceDir: dir,
    files: { enabled: true, maxMB: 10 },
    owners: [{ platform: 'qq', botId: 'bot', userId: '123', role: 5 }],
  }
  const session = { userId: '456', authority: 1, platformTurn: true }
  const target = { type: 'group', id: '9', platform: 'qq', botId: 'bot' }
  const chat = { kind: 'group', chatId: 'group:9' }
  const notes = []
  const sent = []
  const files = []
  const bot = {
    id: 'bot',
    platform: 'qq',
    selfId: '100',
    status: 'online',
    supports: () => true,
    sendMessage: (id, els) => notes.push(els),
    sendPrivateMessage: (id, el) => notes.push([el]),
    readAsset: async (url) =>
      url === 'https://platform/voice'
        ? buildWav(new Int16Array(16000 * 41), 16000)
        : Buffer.from('test'),
  }
  const hub = {
    recentFiles: (room) => (room === 'group:9' ? files : []),
    sendFile: async (room, path, title) => sent.push({ room, title, bytes: await readFile(path) }),
  }
  let review
  const source = { read: async (id) => '转发内容 ' + id }
  const ctx = {
    root: { config },
    scope: { run: (fn) => fn(new AbortController().signal) },
    get: (k) => (k.startsWith('forward-source/') ? source : undefined),
    bots: { get: () => bot },
    dataDir: (key) => join(dir, key),
    middleware: (fn) => (review = fn),
  }
  const make = () =>
    attachmentTools(ctx, {
      bot,
      hub,
      chat,
      target,
      session,
      environmentReview: createEnvironmentReview(ctx),
    })
  let tools = make()
  const run = (key, args) => tools.find((tool) => tool.name === 'aura-tool-' + key).execute(args)
  const answer = (content, opts = {}) =>
    review(
      {
        content,
        userId: '123',
        authority: 5,
        bot,
        target,
        send: (body) => notes.push(body),
        ...opts,
      },
      () => false,
    )
  return {
    run,
    answer,
    session,
    target,
    chat,
    dir,
    config,
    notes,
    sent,
    files,
    bot,
    refresh: () => (tools = make()),
  }
}

test('群友仅能处理本人附件，41 秒语音剪成 40 秒返回原群并清理副本', async (t) => {
  const { files, run, sent, dir, session } = await setup(t)
  const clip = () => run('workspace_attachment', { seconds: 40, send: true })
  files.push({ at: Date.now(), name: '语音.mp3', userId: 'someone', url: 'https://platform/voice' })
  assert.equal((await clip()).ok, false)
  files.push({ ...files[0], userId: session.userId })
  assert.equal((await run('workspace_attachment', { seconds: 601, send: true })).ok, false)
  assert.equal((await clip()).ok, true)
  assert.equal(sent[0].room, 'group:9')
  assert.equal(parseWav(sent[0].bytes).data.length, 40 * 16000 * 2)
  assert.deepEqual((await readdir(dir)).sort(), ['outputs', 'uploads'])
  for (const bucket of ['outputs', 'uploads']) {
    const folders = await readdir(join(dir, bucket))
    assert.equal(folders.length, 1)
    assert.deepEqual(await readdir(join(dir, bucket, folders[0])), [])
  }
})

test('私聊管理员能导入、重名不覆盖，普通用户不能要求读取本机路径', async (t) => {
  const { files, run, dir, session, target, chat } = await setup(t)
  target.type = chat.kind = 'private'
  files.push({
    at: Date.now(),
    name: '../../a.txt',
    userId: session.userId,
    url: 'file:///etc/passwd',
  })
  assert.equal((await run('workspace_attachment', { send: true })).ok, false)
  files[0].url = 'https://platform/file'
  assert.equal((await run('workspace_attachment', {})).ok, false)
  session.authority = 4
  const first = await run('workspace_attachment', {})
  assert.ok(first.path.startsWith(join(dir, 'uploads')))
  assert.equal(await readFile(first.path, 'utf8'), 'test')
  assert.notEqual((await run('workspace_attachment', {})).path, first.path)
  session.platformTurn = false
  assert.equal((await run('workspace_attachment', {})).ok, false)
})

test('语音条使用当前会话的语音资源，不接收用户指定的文件路径', async (t) => {
  const { files, run, session, sent } = await setup(t)
  const wav = buildWav(new Int16Array(32000), 16000)
  const element = h('voice', { url: 'data:audio/wav;base64,' + wav.toString('base64') })
  files.push({ at: Date.now(), kind: 'voice', element, name: '语音', userId: session.userId })
  assert.equal((await run('workspace_attachment', { send: true, seconds: 1 })).ok, true)
  assert.equal(parseWav(sent[0].bytes).data.length, 32000)
})

test('环境审批验证主人、群号、一次性口令和持久授权边界；4 级免审', async (t) => {
  const { run, answer, session, target, refresh, notes } = await setup(t)
  const ask = () => run('workspace_environment', {})
  assert.equal((await ask()).ok, false)
  assert.equal(notes[0][0].attrs.id, '123')
  const code = () =>
    notes
      .at(-1)
      .at(-1)
      .attrs.content.match(/同意 ([0-9a-f]{10})/)[1]
  const once = '同意 ' + code()
  assert.equal(await answer(once, { userId: '456' }), false)
  assert.equal(await answer(once, { target: { ...target, id: '10' } }), false)
  assert.equal(await answer(once), true)
  assert.match(notes.at(-1), /Node.js/)
  assert.equal(await answer(once), false)
  assert.equal((await ask()).ok, false)
  assert.equal(await answer('总是允许 ' + code()), true)
  refresh()
  assert.equal((await ask()).ok, true)
  session.userId = '999'
  assert.equal((await ask()).ok, false)
  assert.equal(await answer('拒绝 ' + code()), true)
  session.userId = '456'
  assert.equal(await answer('撤销环境授权'), true)
  assert.equal((await ask()).ok, false)
  session.authority = 4
  assert.equal((await ask()).ok, true)
})

test('读取合并转发只允许当前会话收到的有效 ID', async (t) => {
  const { files, run, chat, bot } = await setup(t)
  files.push({ kind: 'forward', at: Date.now(), id: 'record' })
  assert.equal((await run('read_forward', { id: 'other' })).ok, false)
  assert.equal((await run('read_forward', { id: 'record' })).message, '转发内容 record')
  chat.chatId = 'group:10'
  assert.equal((await run('read_forward', { id: 'record' })).ok, false)
  chat.chatId = 'group:9'
  bot.selfId = 'other-account'
  assert.equal((await run('read_forward', { id: 'record' })).ok, false)
  bot.selfId = '100'
  files[0].at -= 31 * 60000
  assert.equal((await run('read_forward', { id: 'record' })).ok, false)
})

test('权限等级、群主身份不能替代绑定主人，私聊审批不接受群内回复', async (t) => {
  const { run, answer, session, notes, target, bot } = await setup(t)
  target.type = 'private'
  target.id = session.userId
  const ask = () => run('workspace_environment', {})
  session.authority = 0
  assert.equal((await ask()).ok, false)
  assert.equal(notes.length, 0)
  session.authority = 1
  assert.equal((await ask()).ok, false)
  const code = notes[0][0].attrs.content.match(/同意 ([0-9a-f]{10})/)[1]
  const reply = '同意 ' + code
  assert.equal(await answer(reply, { userId: '999', authority: 5, role: 'owner' }), false)
  assert.equal(await answer(reply, { authority: 4 }), false)
  assert.equal(await answer(reply, { target: { ...target, type: 'group' } }), false)
  assert.equal(await answer(reply, { target: { ...target, id: '123' }, bot: { ...bot } }), true)
  assert.match(notes.at(-1)[0].attrs.content, /Node.js/)
})

test('OneBot 文件名不会当作下载地址，私聊和群聊都能通过文件 ID 导入，过期 URL 只刷新一次', async (t) => {
  const { inboundOf } = await import('../../packages/adapters/qq/onebot-v11/src/inbound.ts')
  const { parseInbound } = await import('../../packages/modules/chat/events/parse.ts')
  const { OneBotBot } = await import('../../packages/adapters/qq/onebot-v11/src/bot.ts')
  const { bot, files, chat, session, target, run } = await setup(t)
  const calls = []
  const gateway = new OneBotBot({
    id: 'bot',
    selfId: '100',
    isConnected: () => true,
    call: async (a, p) => {
      calls.push([a, p])
      return { url: 'https://platform/fresh' }
    },
  })
  bot.getFileUrl = gateway.getFileUrl.bind(gateway)
  bot.readAsset = async (url) => {
    if (url === 'https://platform/expired') throw Error('HTTP 403')
    assert.equal(url, 'https://platform/fresh')
    return Buffer.from('hello')
  }
  session.authority = 5
  for (const kind of ['private', 'group']) {
    const message = inboundOf({
      user_id: 456,
      group_id: 9,
      message_id: 123,
      message_type: kind,
      message: [
        {
          type: 'file',
          data: {
            file: 'doc.txt',
            file_id: 'f-1',
            file_hash: 'h',
            file_size: '5',
            busid: 102,
            ...(kind === 'group' ? { url: 'https://platform/expired' } : {}),
          },
        },
      ],
    })
    const f = parseInbound({ ...message, bot }).files[0]
    assert.equal(f.name, 'doc.txt')
    assert.equal(f.size, 5)
    files.push({ ...f, at: Date.now(), userId: '456' })
    target.type = chat.kind = kind
    chat.userId = '456'
    chat.channelId = message.channelId
    const result = await run('workspace_attachment', {})
    assert.equal(result.ok, true, result.message)
    assert.equal(await readFile(result.path, 'utf8'), 'hello')
  }
  assert.deepEqual(calls, [
    ['get_private_file_url', { user_id: 456, file_id: 'f-1', file_hash: 'h' }],
    ['get_group_file_url', { group_id: 9, file_id: 'f-1', busid: 102 }],
  ])
})
