import { canvasTree } from '../../src/core/config/state/files.ts'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { tempV2Dir } from '../helpers/v2-data.js'

const id = 'adapter-sandbox'
const token = 'fixture-local-token'
const asset = Buffer.from('fixture attachment')
const attachment = '/_sandbox/assets/legacy-file'

function writeLegacySandbox(root) {
  const dir = join(root, 'modules-data', 'sandbox')
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'chat.sqlite'))
  try {
    db.exec(`
      CREATE TABLE messages(id TEXT PRIMARY KEY, seq INTEGER, channel TEXT, body TEXT);
      CREATE TABLE channels(id TEXT PRIMARY KEY, body TEXT);
      CREATE TABLE users(id TEXT PRIMARY KEY, body TEXT);
      CREATE TABLE assets(id TEXT PRIMARY KEY, name TEXT, mime TEXT, bytes BLOB);
      CREATE TABLE message_assets(message TEXT, asset TEXT);
    `)
    const channel = {
      id: 'legacy-direct',
      name: '与 Andy 的私聊',
      type: 1,
      directUser: 'guest-andy',
    }
    db.prepare('INSERT INTO channels VALUES (?,?)').run(channel.id, JSON.stringify(channel))
    db.prepare('INSERT INTO users VALUES (?,?)').run(
      'guest-andy',
      JSON.stringify({ id: 'guest-andy', name: 'Andy' }),
    )
    const row = db.prepare('INSERT INTO messages VALUES (?,?,?,?)')
    for (const [seq, mid, kind, channelId, content] of [
      [1, 'g-older', 'group', 'sandbox-1', '旧群消息'],
      [2, 'p-old', 'private', channel.id, '旧私聊'],
      [3, 'g-file', 'group', 'sandbox-1', '<file src="' + attachment + '" title="旧附件.txt"/>'],
    ]) {
      row.run(
        mid,
        seq,
        channelId,
        JSON.stringify({
          id: mid,
          channelId,
          kind,
          at: 1700000000000 + seq,
          channelName: kind,
          direction: 'out',
          userId: 'legacy-bot',
          userName: '老昵称',
          content,
        }),
      )
    }
    db.prepare('INSERT INTO assets VALUES (?,?,?,?)').run(
      'legacy-file',
      '旧附件.txt',
      'text/plain',
      asset,
    )
    db.prepare('INSERT INTO message_assets VALUES (?,?)').run('g-file', 'legacy-file')
  } finally {
    db.close()
  }
}

async function until(check) {
  for (let i = 0; i < 150; i++) {
    const value = await check()
    if (value) return value
    await delay(20)
  }
  assert.fail('等待沙盒就绪超时')
}

test('正式宿主升级旧沙盒后保留开关、群聊、私聊和附件，保存和重启后仍可访问', async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-sandbox-upgrade-'))
  const original = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  let fixture, app
  t.after(() => {
    fixture?.dispose()
    if (original === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = original
  })
  writeLegacySandbox(root)
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      workspaceDir: join(root, 'workspace'),
      modules: { sandbox: { enabled: false } },
      ext: {
        sandbox: { selfId: 'legacy-bot', selfName: '老昵称', token, autoConnect: false },
        [id]: { selfName: '新配置昵称' },
      },
    }),
  )
  const { apply } = await import('../../packages/app/index.ts')
  async function boot() {
    fixture = createFakeDsh({ brain: async () => '' })
    app = apply(fixture.ctx)
    await app.ready
  }
  const call = async (route, patch) => (await fixture.call(route, patch)).json()
  const save = async (patch) => assert.equal((await call('/save', patch)).ok, true)
  const localBots = () => app.bots.list().filter((bot) => bot.platform === 'sandbox')
  const ready = (connected) =>
    until(async () => {
      const { ok, running, connected: actual, url } = await call('/sandbox/status')
      return ok && running && actual === connected && url
    })
  const read = async (url, path) => (await fetch(url + path)).json()
  async function history(url) {
    const page = async (query) => (await read(url, '/_sandbox/history?' + query)).messages
    assert.deepEqual(
      (await page('kind=group')).map((m) => m.id),
      ['g-older', 'g-file'],
    )
    assert.deepEqual(
      (await page('kind=group&before=g-file')).map((m) => m.id),
      ['g-older'],
    )
    const [dm] = await page('kind=private&userId=guest-andy')
    assert.equal(dm.id, 'p-old')
    assert.equal(dm.channelId, 'legacy-direct')
    assert.equal(dm.content, '旧私聊')
    const file = (await page('kind=group')).at(-1).elements[0]
    assert.equal(file.attrs.url, attachment)
    const res = await fetch(url + file.attrs.url)
    assert.equal(res.status, 200)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), asset)
  }

  await boot()

  assert.equal(app.getConfig().modules[id].enabled, true)
  assert.equal(app.modules.has(id), true)
  assert.equal(localBots().length, 0)
  assert.equal(app.getConfig().ext[id].selfName, '新配置昵称')
  assert.equal(app.getConfig().ext[id].token, token)
  assert.equal(Object.hasOwn(app.getConfig().ext, 'sandbox'), false)
  assert.equal(Object.hasOwn(app.getConfig().modules, 'sandbox'), false)
  assert.equal((await call('/panel/adapters')).adapters.filter((a) => a.id === id).length, 1)

  let url = await ready(false)
  assert.equal(localBots().length, 0)
  assert.equal((await read(url, '/_sandbox/state')).self.name, '新配置昵称')
  await history(url)
  const auth = (secret) =>
    fetch(url + '/v1/message.get', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + secret,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ channel_id: 'sandbox-1', message_id: 'g-file' }),
    })
  assert.equal((await auth('wrong')).status, 401)
  assert.equal((await (await auth(token)).json()).data.id, 'g-file')

  await save({ ext: { [id]: { autoConnect: true, selfName: '保存后的昵称' } } })
  url = await ready(true)
  const validateOnline = async () => {
    const bots = localBots()
    assert.equal(bots.length, 1)
    assert.equal(bots[0].selfId, 'legacy-bot')
    assert.deepEqual(Object.keys(bots[0].replyElements), ['sandbox:markdown'])
    const { pages } = await call('/panel/bootstrap')
    const sandboxPages = pages.filter((p) => p.path === '/sandbox')
    assert.deepEqual(
      sandboxPages.map((p) => [p.moduleId, p.name]),
      [[id, '聊天沙盒']],
    )
    assert.equal(new URL(sandboxPages[0].url).origin, url)
    const html = await (await fetch(sandboxPages[0].url)).text()
    assert.match(html, /<script type="module" src="\/chat\.js">/)
    assert.equal((await read(url, '/_sandbox/state')).self.name, '保存后的昵称')
    await history(url)
  }
  await validateOnline()
  assert.equal((await call('/modules/reload', { id })).ok, true)
  url = await ready(true)
  await validateOnline()

  const disableRes = await call('/save', { modules: { [id]: { enabled: false } } })
  assert.equal(disableRes.ok, true)
  assert.equal(app.getConfig().modules[id].enabled, false)
  assert.equal(app.modules.has(id), false)
  assert.ok((await call('/save', { modules: { [id]: { enabled: true } } })).ok)
  await ready(true)
  assert.equal(app.getConfig().modules[id].enabled, true)
  assert.equal(app.modules.has(id), true)
  fixture.dispose()
  await boot()
  assert.equal(app.getConfig().modules[id].enabled, true)
  assert.equal(app.modules.has(id), true)
  assert.equal(app.getConfig().ext[id].selfName, '保存后的昵称')
  assert.equal(app.getConfig().ext[id].autoConnect, true)
  assert.equal(app.getConfig().ext[id].token, token)
  url = await ready(true)
  await validateOnline()

  const initial = canvasTree()
  const nested = await app.modules.changeGroup({ type: 'add', parentId: initial.rootId, label: '暂停测试' }, initial.revision)
  const group = nested.groups.find(row => row.label === '暂停测试')
  const sandbox = initial.instances.find(row => row.moduleId === id)
  await assert.rejects(async () => app.modules.changeGroup({ type: 'move', id: sandbox.id, groupId: group.id }, nested.revision), /根分组/)
  const moved = canvasTree()
  assert.equal(moved.instances.find(row => row.id === sandbox.id).groupId, moved.rootId)
  url = await ready(true)
  await validateOnline()
  const preview = app.modules.cloneGroup({ id: group.id, revision: moved.revision, preview: true })
  assert.ok(!preview.skipped.some(item => item.id === sandbox.id))
  const copy = app.modules.cloneGroup({ id: group.id, revision: moved.revision })
  assert.equal(copy.instances, 0)
  assert.equal(canvasTree().groups.find(item => item.id === copy.groupId).enabled, false)
  assert.equal(canvasTree().instances.filter(item => item.moduleId === id).length, 1)
  assert.equal(localBots().length, 1)
  assert.equal(app.getConfig().ext[id].token, token)
  const frozen = await app.modules.changeGroup({ type: 'update', id: group.id, enabled: false }, copy.revision)
  assert.equal(app.modules.has(id), true)
  assert.equal(app.getConfig().modules[id].enabled, true)
  assert.equal(localBots().length, 1)
  await app.modules.changeGroup({ type: 'update', id: group.id, enabled: true }, frozen.revision)
  url = await ready(true)
  await validateOnline()

  fixture.dispose()
  const before = canvasTree()
  const row = before.instances.find(instance => instance.moduleId === id)
  canvasTree({ type: 'disable', id: row.id }, before.revision)
  await boot()
  assert.equal(app.getConfig().modules[id].enabled, false)
  assert.equal(app.modules.has(id), false)
  assert.equal(localBots().length, 0)
  assert.equal(app.getConfig().ext[id].token, token)
  assert.equal(canvasTree().instances.find(instance => instance.moduleId === id).id, row.id)
})
