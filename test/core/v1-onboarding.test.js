import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

test('新安装尚未接入 QQ，通过宿主后台导入人格、记忆、聊天记录和本地表情', async t => {
  const home = dirname(tempV2Dir(join(tmpdir(), 'aurabot-v1-onboard-')))
  const root = join(home, 'plugins-data', 'aurabot')
  const directory = join(home, '自选 目录')
  for (const [key, value] of Object.entries({
    DSH_HOME: home, AURABOT_DATA_DIR: '', AURABOT_WORKSPACE: join(home, 'workspace'), AURABOT_DEV: '0',
  })) {
    const old = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (old == null) delete process.env[key]
      else process.env[key] = old
    })
  }
  function put(file, contents) {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof contents === 'string' || Buffer.isBuffer(contents) ? contents : JSON.stringify(contents))
  }
  put('config.json', { persona: { current: 'lan' } })
  put('personas/lan.md', '---\nname: 岚\n---\n自定义人格')
  put('memories.json', { items: [], profiles: { 123: { text: '人物印象' } }, chats: { 'group:222': { impression: '群印象' } } })
  put('chatlog/2026-01-02.jsonl', { chatId: 'private:123', t: 120, who: '小兰', text: '你好' })
  put('stickers/index.json', { items: [{ file: 'one.png', name: '收到' }] })
  put('stickers/one.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64'))
  const fake = createFakeDsh({})
  t.after(() => fake.dispose())
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  const bootstrap = async () => (await fake.call('/panel/bootstrap')).json()
  assert.equal((await bootstrap()).storageSetup.directory, root)
  await assert.rejects(fake.call('/panel/v1/detected'), /no route/)
  assert.equal(existsSync(join(root, 'dive')), false)
  const select = async directory => (await fake.call('/panel/storage/select', { directory },
    { 'content-type': 'application/json' })).json()
  assert.match((await select(directory)).message, /所有者/)
  assert.equal(existsSync(directory), false)
  fake.ctx.connection = { admit: () => ({ peer: { principal: { kind: 'owner' } } }) }
  const crossSite = await fake.call('/panel/storage/select', { directory },
    { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' })
  assert.equal(crossSite.status, 403)
  assert.match((await select('relative')).message, /绝对路径/)
  assert.match((await select(join(root, 'personas'))).message, /旧数据/)
  const other = join(home, '另一个窗口')
  const [chosen, stale] = await Promise.all([select(directory), select(other)])
  assert.equal(chosen.ok, true, chosen.message)
  assert.equal(stale.ok, false)
  assert.equal(existsSync(other), false)
  assert.equal(fake.routes.has('/aurabot/api/panel/storage/select'), false)
  assert.equal(fake.routes.has('/aurabot/api/panel/storage/pick'), false)
  await app.ready
  assert.equal((await bootstrap()).storageSetup, undefined)
  assert.equal(existsSync(join(directory, 'dive/config/.layout-v2')), true)
  assert.equal(existsSync(join(root, 'dive')), false)
  const call = async (name, body) =>
    (await fake.call('/panel/v1/' + name, body, { 'content-type': 'application/json' })).json()
  assert.equal((await call('detected')).detected, true)
  const view = await call('preview')
  const botId = 'adapter-onebot'
  assert.equal(view.bots[0].id, botId)
  const reply = await call('import', {
    action: 'import', background: true, confirm: true, revision: view.revision,
    include: ['card:lan', 'people', 'groups', 'days', 'stickers'], activate: true, persona: 'lan', botId,
  })
  assert.ok(reply.jobId, reply.message)
  let job
  for (let i = 0; i < 500; i++) {
    job = (await call('import-status')).job
    if (!job.running) break
    await delay(10)
  }
  assert.equal(job.id, reply.jobId)
  assert.equal(job.running, false)
  assert.deepEqual(job.issues, [])
  assert.match(job.summary, /人格卡 1.*人物档案 1.*群印象 1.*聊天记录 1.*表情包 1/)
  const data = app.modules.use('memory').forBot({ platform: 'qq', botId }).inheritState()
  assert.equal(data.profiles['123'].text, '人物印象')
  assert.equal(existsSync(join(root, 'personas/lan.md')), true)
  assert.equal(data.chats['group:222#qq/adapter-onebot'].impression, '群印象')
})
