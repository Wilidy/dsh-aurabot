import { testDatabase } from '../helpers/database.js'

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSandboxServer } from '../../packages/adapters/sandbox/server.ts'
import { schemaDefaults } from '../../src/core/config/shape/schema.ts'
import { openHistory, PAGE_SIZE } from '../../packages/adapters/sandbox/history.ts'
import { startAdapter } from '../../src/core/bot/adapter/contract.ts'
import { BotRegistry } from '../../src/core/bot/instance/registry.ts'
import { satoriAdapter } from '../../packages/adapters/satori/src/index.ts'
import { readAudio } from '../../src/core/message/media/audio-input.ts'
import { elementBytes } from '../../src/core/net/index.ts'
import { parseReply } from '../../src/chat/reply/format/parse.ts'
import { findBrowser } from '../../src/core/runtime/browser.ts'
test('清空聊天分批删除当前频道，保留跨频道引用的附件和其他实例', async t => {
  const db = await testDatabase(t)
  const history = await openHistory(db, 'clear')
  const shared = await history.putAsset(Buffer.from('shared'), 'text/plain', 'shared.txt')
  const own = await history.putAsset(Buffer.from('private'), 'text/plain', 'private.txt')
  const message = { id: '1', channelId: 'dm', direction: 'out', content: '<file src="' + shared + '"/><file src="' + own + '"/>' }
  await history.save(message)
  await history.save({ ...message, id: '2', channelId: 'group', content: '<file src="' + shared + '"/>' })
  await db.upsert('sandbox_message', Array.from({ length: 105 }, (_, i) => ({
    scope: 'clear', channel: 'dm', id: String(i + 3), seq: i + 3, body: { id: String(i + 3) },
  })))
  await db.create('sandbox_message', { scope: 'other', channel: 'dm', id: '1', seq: 1, body: message })
  await history.clearChannel('dm')
  assert.deepEqual((await history.page(10, '', 'dm')).messages, [])
  assert.ok(await history.get('group', '2'))
  assert.ok(await history.asset(shared))
  assert.ok(!await history.asset(own))
  assert.equal((await db.get('sandbox_message', { scope: 'other' })).length, 1)
})

test('沙盒跨会话只保留最新 500 条，清除失效附件并保留共享引用', async t => {
  const db = await testDatabase(t)
  const history = await openHistory(db, 'limited')
  const put = () => history.putAsset(Buffer.from('asset'), 'text/plain', 'a.txt')
  const shared = await put()
  const old = await put()
  const save = (id, content) => history.save({ id, channelId: 'dm', direction: 'out', content })
  await save('first', '<file src="' + shared + '"/><file src="' + old + '"/>')
  await db.upsert('sandbox_message', Array.from({ length: 499 }, (_, i) => ({
    scope: 'limited', id: String(i), channel: 'group', seq: i + 2, body: { id: String(i) },
  })))
  await save('last', '<file src="' + shared + '"/>')
  assert.equal((await history.page(501)).messages.length, 500)
  assert.equal(await history.get('dm', 'first'), undefined)
  assert.ok(await history.asset(shared))
  assert.equal(await history.asset(old), undefined)
  assert.equal((await db.get('sandbox_asset_chunk', { scope: 'limited' })).length, 1)
})

import * as sandboxModule from '../../packages/adapters/sandbox/index.ts'

async function waitFor(check, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('等待超时')
}

const postJson = (url, body) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

test('沙盒只公布自身已绑定的地址，端口占用或启动取消后可以重试', async (t) => {
  const occupied = createServer()
  occupied.listen(0, '127.0.0.1')
  await once(occupied, 'listening')
  const port = occupied.address().port
  t.after(() => {
    if (occupied.listening) occupied.close()
  })
  const storage = await testDatabase(t)
  const server = createSandboxServer({ storage, port })
  t.after(() => server.close())
  const pending = server.start()
  assert.equal(server.start(), pending)
  assert.equal(server.url, '')
  assert.equal(server.running, false)
  await assert.rejects(pending, { code: 'EADDRINUSE' })
  assert.equal(server.url, '')
  await new Promise((resolve) => occupied.close(resolve))
  const interrupted = server.start()
  const stopped = server.close()
  await assert.rejects(interrupted, /取消/)
  await stopped
  assert.equal(server.url, '')
  const ready = await server.start()
  assert.equal(ready.port, port)
  assert.equal(server.running, true)
  assert.equal((await fetch(server.url + '/_sandbox/state')).status, 200)
  await server.close()
  assert.equal(server.running, false)
  assert.equal(server.url, '')
})

test('聊天沙盒：网页发消息进适配器，机器人回复回到网页', async (t) => {
  const server = createSandboxServer({
    storage: await testDatabase(t),
    port: 0,
    token: 'sandbox-token',
    platform: 'sandbox',
  })
  await server.start()
  const registry = new BotRegistry()
  const notices = []
  const inbound = []
  let handle = null
  t.after(async () => {
    await handle?.dispose().catch(() => {})
    await server.close()
  })

  handle = await startAdapter(
    registry,
    sandboxModule.sandboxAdapter(server.prepareMedia),
    { endpoint: server.url, token: 'sandbox-token', platform: 'sandbox' },
    {
      platform: 'sandbox',
      log: () => {},
      emitMessage: (message) => inbound.push(message),
      emitEvent: (type, data) => notices.push({ type, data }),
    },
  )
  assert.equal(handle.bot.id, 'sandbox-bot')
  assert.equal(handle.bot.status, 'online')

  const marked =
    '<message>**普通文字**<sandbox:markdown># 标题\n\n**加粗**</sandbox:markdown></message>'
  for (const modelReply of [true, false]) {
    const { items } = parseReply(marked, { modelReply, replyElements: handle.bot.replyElements })
    assert.deepEqual(items[0].value, [
      { type: 'text', attrs: { content: '**普通文字**' } },
      {
        type: 'sandbox:markdown',
        attrs: {},
        children: [{ type: 'text', attrs: { content: '# 标题\n\n**加粗**' } }],
      },
    ])
  }
  assert.equal(parseReply(marked, { modelReply: true }).items[0].value, '**普通文字**')

  const sent = await postJson(`${server.url}/_sandbox/send`, {
    text: '你好',
    kind: 'group',
    userName: '小明',
    userId: 'u1',
  })
  assert.equal(sent.status, 200)
  const message = await waitFor(() => inbound[0])
  assert.equal(message.type, 'group')
  assert.equal(message.channelId, 'sandbox-1')
  assert.equal(message.userId, 'u1')
  assert.equal(message.content, '你好')
  assert.deepEqual(
    notices.map((n) => n.type),
    ['login-added', 'guild-member-added'],
  )
  assert.equal(notices[0].data.login.user.id, handle.bot.selfId)
  assert.equal(notices[1].data.member.user.id, 'u1')
  assert.equal(message.sn, notices[1].data.sn + 1)

  await handle.bot.sendMessage('sandbox-1', '<text>收到啦</text>')
  const state = await waitFor(async () => {
    const data = await fetch(`${server.url}/_sandbox/state`).then((r) => r.json())
    return data.messages.some((m) => m.direction === 'out' && m.content.includes('收到啦'))
      ? data
      : null
  })
  assert.ok(state.messages.length >= 2)
  const out = state.messages.find((m) => m.direction === 'out')
  assert.equal(handle.bot.supports('sandbox:markdown'), true)
  assert.equal(handle.bot.supports('image'), true)
  assert.equal(handle.bot.supports('forward'), false)
  assert.equal(handle.bot.supports('button'), false)
  assert.equal(handle.bot.supportsApi('editMessage'), true)
  assert.equal(handle.bot.supportsApi('createReaction'), false)
  await handle.bot.editMessage('sandbox-1', out.id, '已修改')
  assert.equal((await handle.bot.getMessage('sandbox-1', out.id)).content, '已修改')
  await handle.bot.deleteMessage('sandbox-1', out.id)
  const afterRecall = await fetch(server.url + '/_sandbox/state').then((r) => r.json())
  assert.equal(
    afterRecall.messages.some((m) => m.id === out.id),
    false,
  )

  await postJson(`${server.url}/_sandbox/send`, {
    text: '私聊你',
    kind: 'private',
    userName: '小红',
    userId: 'u9',
  })
  const dm = await waitFor(() => inbound[1])
  assert.equal(dm.type, 'private')
  assert.equal(dm.channelId, 'dm-u9')
  assert.equal(dm.content, '私聊你')

  await postJson(server.url + '/_sandbox/send', {
    kind: 'group',
    channelId: 'dm-new',
    userId: 'u1',
    text: '这是群',
  })
  await handle.bot.sendPrivateMessage('new', '首次联系')
  const snapshot = await (await fetch(server.url + '/_sandbox/state')).json()
  const first = snapshot.messages.find((m) => m.content.includes('首次联系'))
  assert.equal(first.kind, 'private')
  assert.notEqual(first.channelId, 'dm-new')
  assert.equal(snapshot.messages.find((m) => m.content === '这是群').kind, 'group')
  await handle.bot.sendPrivateMessage('u9', '私聊回复')
  await waitFor(async () => {
    const data = await fetch(`${server.url}/_sandbox/state`).then((r) => r.json())
    return data.messages.some((m) => m.direction === 'out' && m.channelId === 'dm-u9')
  })

  const wav = readFileSync(new URL('../../data/assets/service-probe.wav', import.meta.url))
  const upload = await postJson(server.url + '/_sandbox/send', {
    kind: 'private',
    userId: 'u9',
    files: [{ name: '录音.wav', data: 'data:audio/wav;base64,' + wav.toString('base64') }],
  })
  assert.equal(upload.status, 200)
  const voice = await waitFor(() =>
    inbound.flatMap((message) => message.elements).find((el) => el.type === 'voice'),
  )
  assert.deepEqual(await readAudio(voice.attrs.url || voice.attrs.src, ''), wav)
})

test('聊天沙盒：令牌不对就连不上', async (t) => {
  const server = createSandboxServer({ storage: await testDatabase(t), port: 0, token: 'right' })
  await server.start()
  t.after(() => server.close())
  const registry = new BotRegistry()
  await assert.rejects(
    () =>
      startAdapter(
        registry,
        satoriAdapter(),
        { endpoint: server.url, token: 'wrong' },
        { platform: 'sandbox', log: () => {}, emitMessage: () => {} },
      ),
    /code=1008 沙盒登录令牌不正确/,
  )
})

test('沙盒网页实时及历史 Markdown、语音录制与附件回放', async (t) => {
  const executablePath = findBrowser()
  if (!executablePath) return t.skip('需要本地 Chromium 验证页面渲染')
  const { launch } = await import('puppeteer-core')
  const server = createSandboxServer({ storage: await testDatabase(t), port: 0 })
  await server.start()
  let handle, browser
  t.after(async () => {
    await browser?.close()
    await handle?.dispose()
    await server.close()
  })
  handle = await startAdapter(
    new BotRegistry(),
    sandboxModule.sandboxAdapter(server.prepareMedia),
    { endpoint: server.url, platform: 'sandbox' },
    { platform: 'sandbox', log() {}, emitMessage() {} },
  )
  const { replyElements } = handle.bot
  const example = replyElements['sandbox:markdown'].example
  const send = async (xml, modelReply) => {
    const [item] = parseReply(xml, { modelReply, replyElements }).items
    assert.equal(item.kind, 'elements')
    await handle.bot.sendMessage('sandbox-1', item.value)
  }
  browser = await launch({
    executablePath,
    headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  const page = await browser.newPage()
  await page.goto(server.url)
  await page.waitForSelector('#status[data-connected="true"]')
  await send(example, true)
  const mixed = '<message>**块外**<sandbox:markdown>**块内**</sandbox:markdown>**后文**</message>'
  await send(mixed, false)
  const typed = '<sandbox:markdown>**用户输入**</sandbox:markdown>'
  assert.equal(
    (await postJson(server.url + '/_sandbox/send', { kind: 'group', text: typed })).status,
    200,
  )
  async function assertBubbles() {
    await page.waitForSelector('#log article:nth-child(3)')
    const result = await page.$$eval('#log .bubble', (bubbles) =>
      bubbles.map((bubble) => ({
        text: bubble.textContent,
        title: bubble.querySelector('h2')?.textContent,
        list: [...bubble.querySelectorAll('li')].map((li) => li.textContent),
        bold: [...bubble.querySelectorAll('strong')].map((el) => el.textContent),
      })),
    )
    assert.equal(result[0].title, '今日安排')
    assert.deepEqual(result[0].list, ['读书', '散步'])
    assert.deepEqual(result[1].bold, ['块内'])
    assert.match(result[1].text, /^\*\*块外\*\*[\s\S]*\*\*后文\*\*$/)
    assert.equal(result[2].text, typed)
    assert.deepEqual(result[2].bold, [])
  }
  await assertBubbles()
  await page.reload()
  await assertBubbles()

  await page.click('#record')
  await page.waitForSelector('#record[aria-pressed="true"]')
  await new Promise((resolve) => setTimeout(resolve, 300))
  await page.click('#record')
  await page.waitForSelector('#attachments button')
  await page.click('#send button[type=submit]')
  const recording = await page.waitForSelector('#log audio')
  const audioSrc = await recording.evaluate((audio) => audio.src)
  assert.equal(new URL(audioSrc).origin, server.url)
  const wav = Buffer.from(await (await fetch(audioSrc)).arrayBuffer())
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.ok(wav.length > 44)

  for (let i = 0; i < PAGE_SIZE; i++)
    await handle.bot.sendMessage('sandbox-1', '用于翻页的消息 ' + i)
  await page.reload()
  await page.waitForSelector('#earlier:not([hidden])')
  assert.equal(await page.$('#log audio'), null)
  await page.click('#earlier')
  await page.waitForSelector('#log audio')
  assert.equal(await page.$eval('#log audio', (audio) => audio.src), audioSrc)
  assert.equal(await page.$eval('#log .bubble h2', (title) => title.textContent), '今日安排')
})

test('聊天沙盒：网页能拿到状态', async (t) => {
  assert.equal(sandboxModule.name, 'adapter-sandbox')
  assert.equal(schemaDefaults(sandboxModule.Config).sandbox, undefined)
  assert.equal(schemaDefaults(sandboxModule.Config).portStart, undefined)
  assert.equal(schemaDefaults(sandboxModule.Config).portEnd, undefined)
  const server = createSandboxServer({ storage: await testDatabase(t), port: 0 })
  await server.start()
  t.after(() => server.close())
  const page = await fetch(`${server.url}/`)
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /聊天沙盒/)
  assert.match(html, /data-adaptive-schemes="default mono"/)
  const script = await fetch(new URL('/chat.js', page.url))
  assert.equal(script.status, 200)
  assert.match(html, /<script src="\/markdown-it\.js"><\/script>/)
  assert.equal((await fetch(new URL('/markdown-it.js', page.url))).status, 200)
  const entry = await script.text()
  for (const [, path] of entry.matchAll(/^\s*import .*? from ['"]([^'"]+)['"]/gm)) {
    const asset = await fetch(new URL(path, script.url))
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get('content-type'), /javascript/)
  }
  assert.equal((await fetch(new URL('/microphone-worklet.mjs', page.url))).status, 200)
  const state = await fetch(`${server.url}/_sandbox/state`).then((r) => r.json())
  assert.equal(state.ok, true)
  assert.ok(state.channels.some((c) => c.id === 'sandbox-1'))
})

test('沙盒重启后按原会话读取消息、附件和翻页游标', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-sandbox-'))
  const options = { storage: await testDatabase(t), database: join(dir, 'chat.sqlite'), port: 0 }
  let server = createSandboxServer(options)
  t.after(async () => {
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await server.start()
  const upload = (body) => postJson(server.url + '/_sandbox/send', body)
  const rpc = async (method, body) => {
    const res = await postJson(server.url + '/v1/' + method, body)
    assert.equal(res.status, 200)
    return (await res.json()).data
  }
  const first = await (await upload({ text: '群消息' })).json()
  const privateRow = await (await upload({ text: '私聊记录', kind: 'private' })).json()
  const img = new URL('../../data/assets/dafeiyu.jpg', import.meta.url)
  const wav = readFileSync(new URL('../../data/assets/service-probe.wav', import.meta.url))
  const mp4Header = Buffer.from('000000186674797069736f6d00000200', 'hex')
  const prepared = await server.prepareMedia(
    '<img src="' +
      img.href +
      '"/><audio src="base64://' +
      wav.toString('base64') +
      '"/><file title="clip" src="base64://' +
      mp4Header.toString('base64') +
      '"/>',
  )
  const [sent] = await rpc('message.create', { channel_id: 'sandbox-1', content: prepared })
  const oversized = Buffer.alloc(1120000)
  readFileSync(img).copy(oversized)
  const [large] = await rpc('message.create', {
    channel_id: 'sandbox-1',
    content: '<img src="base64://' + oversized.toString('base64') + '"/>',
  })
  assert.ok(large.content.length < 200)
  await server.close()
  server = createSandboxServer(options)
  await server.start()
  const page = (kind) => fetch(server.url + '/_sandbox/history?kind=' + kind).then((r) => r.json())
  assert.deepEqual(
    (await page('private')).messages.map((m) => m.id),
    [privateRow.id],
  )
  const group = (await page('group')).messages
  assert.deepEqual(
    group.map((m) => m.id),
    [first.id, sent.id, large.id],
  )
  assert.equal(
    group.find((m) => m.id === sent.id).elements.find((e) => e.type === 'file').attrs.mime,
    'video/mp4',
  )
  const props = { channel_id: 'sandbox-1', message_id: sent.id }
  const message = await rpc('message.get', props)
  const urls = [...message.content.matchAll(/src="([^"]+)"/g)].map((m) => m[1])
  assert.equal(urls.length, 3)
  assert.equal(new URL(urls[0]).origin, server.url)
  assert.deepEqual(Buffer.from(await (await fetch(urls[0])).arrayBuffer()), readFileSync(img))
  assert.deepEqual(
    await elementBytes({ type: 'image', attrs: { url: urls[0] } }, server),
    readFileSync(img),
  )
  assert.equal(await server.readAsset(urls[0].replace('/_sandbox/', '/elsewhere/'), 10), undefined)
  await assert.rejects(server.readAsset(urls[0], 1), /大小限制/)
  const inline = 'data:image/jpeg;base64,' + readFileSync(img).toString('base64')
  assert.deepEqual(await elementBytes({ type: 'image', attrs: { url: inline } }), readFileSync(img))
  const partial = await fetch(urls[1], { headers: { Range: 'bytes=0-11' } })
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get('content-type'), 'audio/wav')
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), wav.subarray(0, 12))
  assert.deepEqual(
    (await rpc('message.list', { channel_id: 'sandbox-1', next: sent.id, limit: 1 })).data.map(
      (m) => m.id,
    ),
    [first.id],
  )
  const latest = await rpc('message.list', { channel_id: 'sandbox-1', limit: 1 })
  assert.deepEqual(
    latest.data.map((row) => row.id),
    [large.id],
  )
  assert.equal(latest.prev, large.id)
  const after = await rpc('message.list', {
    channel_id: 'sandbox-1',
    next: first.id,
    direction: 'after',
    limit: 1,
  })
  assert.deepEqual(
    after.data.map((row) => row.id),
    [sent.id],
  )
  await rpc('message.update', { ...props, content: '<text>修改后的消息</text>' })
  assert.equal((await fetch(urls[0])).status, 404)
  await rpc('message.delete', props)
  await server.close()
  server = createSandboxServer(options)
  await server.start()
  assert.deepEqual(await rpc('message.get', props), {})
})
