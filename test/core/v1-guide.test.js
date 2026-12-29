import { rollbackProfile, waitForRollback } from '../helpers/rollback-profile.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  readFileSync,
  symlinkSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { registerV1Migration } from '../../packages/app/panel/system/v1-migration.ts'
import { stickerLibraries } from '../../packages/modules/stickers/library.ts'
import { setImmediate as tick } from 'node:timers/promises'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { dataDir } from '../../src/core/store/index.ts'
import { normalize } from '../../src/core/config/index.ts'
import { readPersona } from '../../src/persona/personas.ts'
import { readLook, lookImage } from '../../src/persona/persona-look.ts'
import { createReminders } from '../../packages/modules/purpose/impl/module/reminders.ts'
import { installMemory } from '../helpers/memory-plugin.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { listVoices } from '../../packages/modules/song/studio/vocal/voice.ts'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'aura-v1-guide-'))
  const root = join(home, 'plugins-data', 'aurabot')
  const env = { ...process.env }
  process.env.DSH_HOME = home
  process.env.AURABOT_DATA_DIR = root
  process.env.AURABOT_DEV = '0'
  t.after(() => {
    for (const key of ['AURABOT_DATA_DIR', 'AURABOT_DEV', 'DSH_HOME']) {
      if (env[key] === undefined) delete process.env[key]
      else process.env[key] = env[key]
    }
    cleanupDir(home)
  })
  const put = (name, value) => {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(
      file,
      typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value),
    )
  }
  prepareStorage()
  const routes = {}
  let cfg = normalize({ memory: { profileOnlyAcquainted: false } })
  const app = { owner: true, installs: [], memory: null }
  const profile = rollbackProfile(t, '1.3.4')
  const manager = {
    listBundles: () => [
      { name: 'dsh-aurabot-qq', installed: true, version: '2.0.0', availability: 'profile' },
    ],
    installBundle: (...args) => {
      app.installs.push(args)
      if (app.failure) return app.failure
      if (app.wrongVersion) return { application: 'applied' }
      profile.install(args[0])
      return { application: 'restart-required' }
    },
  }
  registerV1Migration({
    openFolder: (dir) => dir,
    prepareV1: (...args) => (app.prepare || profile.prepareV1)(...args),
    dataBusy: () => app.resetting,
    http: { route: (path, fn) => (routes[path] = fn), readBody: async (r) => r.body },
    ctx: {
      get: (key) =>
        key === 'connection'
          ? { admit: () => ({ peer: { principal: { kind: app.owner ? 'owner' : 'guest' } } }) }
          : key === 'pluginManager'
            ? manager
            : profile[key],
    },
    getConfig: () => cfg,
    setConfig: (value) => (cfg = value),
    use: key => key === 'stickers' ? app.stickers : app.memory,
    connections: () => [{ platform: 'qq', id: 'adapter-onebot' }],
    hub: { busy: () => app.busy },
    bridge: { refresh() {} },
  })
  const preview = () => routes['/panel/v1/preview']()
  const run = (view, body) =>
    routes['/panel/v1/import']({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: {
        action: 'import',
        persona: '',
        botId: 'adapter-onebot',
        confirm: true,
        revision: view.revision,
        ...body,
      },
    })
  const progress = async () => (await routes['/panel/v1/rollback']({ method: 'GET' })).rollback
  const rollback = (body) =>
    routes['/panel/v1/rollback']({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
  const cancel = (id) => routes['/panel/v2/cancel']({ method: 'POST', body: { id } })
  return {
    detect: () => routes['/panel/v1/detected']({}),
    status: async () => (await routes['/panel/v1/import-status']({})).job,
    open: () =>
      routes['/panel/v1/open-folder']({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      }),
    root,
    put,
    preview,
    run,
    app,
    cancel,
    config: () => cfg,
    progress,
    rollback,
  }
}

test('备份包含未勾选的 V1 文件和自建内容，拒绝清除，保留 v2、备份、未知文件，保护旧版本快照', async (t) => {
  const { root, put, preview, run, app, open, detect } = fixture(t)
  assert.equal((await preview()).detected, false)
  put('logs/debug.txt', '无法识别归属')
  assert.equal((await detect()).detected, false)
  await assert.rejects(open(), /未检测/)
  put('douyin/video.txt', '旧视频')
  assert.equal((await detect()).detected, true)
  put('config.json', { persona: { current: 'lan' } })
  put('personas/lan.md', '---\nname: 岚\n---\n正文')
  put('personas/other.md', '未勾选')
  put('custom-v1/mine.json', '原文件')
  put('stickers/sticker.png', '不导入')
  put('local/.env', '不导入')
  put('v2/user.txt', 'V2')
  put('canvas/user.txt', 'Canvas')
  put('dive/user.txt', 'Dive')
  put('.v2-runtime.sqlite', '保留')
  const p = await preview()
  assert.equal(p.detected, true)
  await assert.rejects(run(p, { include: [] }), /没有可导入/)
  await assert.rejects(run(p, { action: 'clear' }), /无效/)
  assert.equal(await open(), root)
  app.owner = false
  assert.equal((await detect()).detected, false)
  await assert.rejects(open(), /所有者/)
  await assert.rejects(run(p, { action: 'clear', verify: 'clear' }), /所有者/)
  app.owner = true
  const result = await run(p, { include: ['card:lan'], backup: true })
  assert.equal(readPersona('lan').body, '正文')
  assert.equal(readPersona('other'), null)
  const names = execFileSync('tar', ['-tf', result.backup], { encoding: 'utf8' })
  assert.match(names, /v1\/personas\/other.md/)
  assert.match(names, /v1\/custom-v1\/mine.json/)
  assert.match(names, /v1\/local\/.env/)
  assert.doesNotMatch(names, /v2|canvas|dive|v1-backups/)
  assert.equal(readFileSync(join(dirname(result.backup), 'v1/personas/other.md'), 'utf8'), '未勾选')
  put('stickers/added.png', '已变化')
  await assert.rejects(run(p, { action: 'clear', verify: 'clear' }), /变化/)
  await assert.rejects(run(await preview(), { action: 'clear', verify: 'clear' }), /无效/)
  assert.equal(existsSync(join(root, 'personas')), true)
  assert.equal(existsSync(join(root, 'config.json')), true)
  assert.equal(readFileSync(join(root, 'v2/user.txt'), 'utf8'), 'V2')
  assert.equal(readFileSync(join(root, 'canvas/user.txt'), 'utf8'), 'Canvas')
  assert.equal(readFileSync(join(root, 'dive/user.txt'), 'utf8'), 'Dive')
  assert.equal(existsSync(join(root, '.v2-runtime.sqlite')), true)
  assert.equal(existsSync(join(root, 'custom-v1/mine.json')), true)
  assert.equal(existsSync(result.backup), true)
  assert.equal((await preview()).detected, true)
})

test('预览后日志、缓存和 SQLite 共享内存变化不阻塞迁移，完整备份使用最新文件', async (t) => {
  const { put, preview, run } = fixture(t)
  put('personas/lan.md', '测试人格')
  put('logs/runtime.log', '开始')
  const view = await preview()
  put('logs/runtime.log', '检测期间更新了日志')
  put('tmp/preview.jpg', '临时缓存')
  put('memory.sqlite-shm', '共享内存')
  await assert.rejects(run(view, { action: 'clear', verify: 'clear' }), /变化/)
  await assert.rejects(run(view, { action: 'backup' }), /变化/)
  const result = await run(view, { include: ['card:lan'], backup: true })
  assert.equal(readPersona('lan').body, '测试人格')
  const archived = join(dirname(result.backup), 'v1')
  assert.equal(readFileSync(join(archived, 'logs/runtime.log'), 'utf8'), '检测期间更新了日志')
  assert.equal(readFileSync(join(archived, 'tmp/preview.jpg'), 'utf8'), '临时缓存')
})

test('人格、记忆、脚本或同名作品内容变化时必须重新确认，不能用旧预览导入', async (t) => {
  const { put, preview, run } = fixture(t)
  put('personas/lan.md', '第一版')
  put('imagegen/one.png', '原图')
  for (const [file, data] of [
    ['personas/lan.md', '第二版'],
    ['memories.json', { items: [{ id: 'new', text: '新记忆' }] }],
    ['local/tts.mjs', 'export default 1'],
    ['imagegen/one.png', '新的图片内容'],
  ]) {
    const view = await preview()
    put(file, data)
    await assert.rejects(run(view, { include: ['card:lan'], backup: true }), /变化/, file)
    assert.equal(readPersona('lan'), null)
  }
})

test('备份路径是链接时停止，导入和回退互斥，回退只安装服务端确认的 V1', async (t) => {
  const { root, put, preview, run, app, progress } = fixture(t)
  put('personas/test.md', '测试')
  symlinkSync(join(root, 'dive'), join(root, 'v1-backups'), 'junction')
  const p = await preview()
  await assert.rejects(run(p, { include: ['card:test'], backup: true }), /备份目录/)
  assert.equal(readPersona('test'), null)
  await assert.rejects(run(p, { action: 'rollback' }), /确认/)
  assert.equal(app.installs.length, 0)
  const result = await run(p, {
    action: 'rollback',
    verify: 'rollback',
    include: ['card:test'],
    spec: 'untrusted',
  })
  assert.equal(result.rollback.busy, true)
  await waitForRollback(progress)
  assert.equal((await progress()).restart, true)
  assert.equal((await progress()).busy, false)
  assert.ok(app.installs[0][0].endsWith(app.installs[0][1].requestId + '.tgz'))
  await assert.rejects(run(p, { action: 'rollback', verify: 'rollback' }), /等待/)
  assert.equal(app.installs[0][1].expected.version, '1.3.4')
  assert.equal(readPersona('test'), null)
  assert.equal(existsSync(join(root, 'personas/test.md')), true)
})

test('人格形象、补全、作品、未来预约和外部音色按选项转换，省略私人密钥和缓存', async (t) => {
  const { root, put, preview, run, config } = fixture(t)
  put('config.json', {
    ownerQQ: '101',
    persona: { current: 'lan' },
    song: { root: join(root, 'studio'), voice: 'alice' },
    ext: { 'video-understand': { asrApiKey: 'NO', visualApiKey: 'NO', nativeApiKey: 'NO' } },
  })
  const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 42])
  put('personas/lan.md', '测试形象')
  put('personas/lan.look.json', { appearance: '短发' })
  put('personas/lan.look.img', image)
  put('modules-data/autotelic/skills/skills/a.md', '---\nscore: 0.6\n---\n读书')
  put('modules-data/autotelic/constraints.txt', '别熬夜')
  put('modules-data/autotelic/dreams/a.md', 'NO')
  put('imagegen/a.png', image)
  put('video-out/a.mp4', '视频')
  put('songs/cache/song.mp3', 'NO')
  put('studio/models/alice.pth', '模型')
  put('studio/models/alice.index', '索引')
  put('memories.json', { items: [], insights: { self: [{ text: '新经验' }] } })
  const at = Date.now() + 86400000
  put('purpose/reminders.json', [
    { id: 'a', at, note: '散步' },
    { id: 'b', at: 1, note: 'NO' },
    { id: 'c', at, note: 'NO', attempts: 1 },
  ])
  const p = await preview()
  assert.equal(p.memories[0].reminders, 1)
  assert.doesNotMatch(JSON.stringify(p), /NO|散步|短发|新经验/)
  const selection = {
    persona: 'lan',
    include: ['card:lan', 'extra:lan', 'reminders', 'service:翻唱环境', 'imagegen', 'video-out'],
  }
  const result = await run(p, selection)
  assert.equal(result.queued, 1)
  assert.equal(result.paintings, 1)
  assert.equal(result.movies, 1)
  assert.equal(readLook('lan').appearance, '短发')
  assert.deepEqual(lookImage('lan'), image)
  const extra = readPersona('lan').supplement
  for (const s of ['读书', '别熬夜', '新经验']) assert.ok(extra.includes(s))
  assert.doesNotMatch(extra, /NO|score/)
  assert.equal(readFileSync(dataDir('video-out', 'a.mp4'), 'utf8'), '视频')
  assert.equal(existsSync(dataDir('songs', 'cache', 'song.mp3')), false)
  assert.equal(config().song.voice, 'alice')
  const models = join(config().song.root, 'models')
  assert.deepEqual(listVoices(models), [
    { id: 'alice', pth: join(models, 'alice.pth'), index: join(models, 'alice.index') },
  ])
  const again = await run(p, selection)
  assert.equal(again.supplemented + again.cards + again.queued + again.paintings + again.movies, 0)
  const engine = (id, friend = false) =>
    createReminders({
      channel: { target: { platform: 'qq', botId: 'adapter-onebot', id }, friend },
      purposeDir: (f) => dataDir('purpose', 'rooms', id, f),
    })
  assert.deepEqual(engine('102').reminderList(), [])
  assert.deepEqual(engine('101', true).reminderList(), [])
  const [entry] = engine('101').reminderList()
  assert.equal(entry.note, '散步')
  assert.equal(entry.nextAt, at)
  assert.equal(entry.expiresAt, at + 900000)
  assert.equal(entry.owner, '101')
  assert.equal(entry.careReviewed, false)
})

test('只选人物档案时合入说话偏好与关系，保护手写内容，排除遗忘对象、群和普通记忆', async (t) => {
  const { put, preview, run, config, app } = fixture(t)
  put('memories.json', {
    items: [{ id: '1', text: 'NO', about: '123' }],
    profiles: {
      123: {
        text: '手写',
        tagsBy: 'owner',
        tags: ['重要'],
        ownerFields: ['text', 'style'],
        style: '慢',
      },
      999: { noMemory: true, text: 'NO' },
    },
    chats: { 'group:222': { impression: 'NO' } },
    styles: { 'qq:123': ['简洁'], 'qq:999': ['NO'] },
    relations: [
      { subj: '小明', subjQq: '123', pred: '的同事是', obj: '小李' },
      { subj: '小明', subjQq: '123', pred: '的同事是', obj: 'NO', objQq: '999' },
    ],
  })
  app.memory = await installMemory(t, { cfg: config(), log: { info() {}, warn() {}, debug() {} } })
  const p = await preview()
  const res = await run(p, { persona: p.current, include: ['people'] })
  assert.equal(res.people, 1)
  assert.equal(res.entries + res.groups, 0)
  const store = app.memory.forBot({ platform: 'qq', botId: 'adapter-onebot' })
  const state = store.inheritState()
  assert.deepEqual(state.profiles[123].ownerFields, ['text', 'style'])
  assert.equal(state.profiles[123].tagsBy, 'owner')
  assert.match(state.profiles[123].text, /手写\n交流偏好：简洁\n人物关系：小明的同事是小李/)
  assert.doesNotMatch(JSON.stringify(state), /NO|noMemory/)
  assert.equal(await store.buildProfile('123'), false)
})

test('引导不等待导入，图库按实例落盘，缺图和记忆失败逐项反馈，仍保留人格', async t => {
  const { put, root, preview, app, run, status, config } = fixture(t)
  put('personas/lan.md', '旧卡')
  put('memories.json', { profiles: { 123: { text: '原印象' } }, items: [] })
  put('stickers/index.json', { items: [
    { file: 'ok.png', name: '好', tags: ['收到'] }, { file: 'missing.png' }, { file: '../x.png' },
  ] })
  put('stickers/ok.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64'))
  const libraries = stickerLibraries({
    scope: { isActive: true }, root: { config: config() }, on() {},
    dataDir: (...parts) => join(root, 'dive', 'test-gallery', ...parts),
  })
  const pause = Promise.withResolvers()
  app.stickers = libraries
  app.memory = { forBot: () => ({
    async importImpressions() { await pause.promise; throw Error('private detail') },
  }) }
  const view = await preview()
  assert.equal(view.stickers, 3)
  const body = { background: true, include: ['card:lan', 'stickers', 'people'], persona: view.memories[0].id }
  const reply = await run(view, body)
  assert.ok(reply.jobId)
  assert.equal((await status()).running, true)
  await assert.rejects(run(view, body), /等待/)
  app.owner = false
  await assert.rejects(status(), /所有者/)
  app.owner = true
  pause.resolve()
  let job
  for (let i = 0; i < 2000; i++) {
    job = await status()
    if (!job.running) break
    await tick()
  }
  assert.equal(job.id, reply.jobId)
  assert.equal(job.running, false)
  assert.match(job.summary, /人格卡 1.*表情包 1/)
  assert.match(job.issues.join(' '), /2 张表情包.*人物档案/)
  assert.doesNotMatch(JSON.stringify(job), /private detail|原印象/)
  const items = libraries.of({ platform: 'qq', id: 'adapter-onebot', selfId: '77' }).library().items
  assert.equal(items.length, 1)
  assert.equal(items[0].name, '好')
  assert.deepEqual(items[0].tags, ['收到'])
  assert.ok(readPersona('lan'))
  for (const store of libraries.stores()) store.dispose()
})

test('损坏的表情索引单独提示，不阻止选择人格卡', async t => {
  const { put, preview, run } = fixture(t)
  put('stickers/index.json', '{')
  put('personas/lan.md', '一')
  const view = await preview()
  assert.equal(view.stickerIndexError, true)
  assert.equal(view.unreadable, false)
  assert.equal((await run(view, { include: ['card:lan'] })).cards, 1)
})

test('损坏的记忆库阻止导入，但可以单独备份原件', async (t) => {
  const { put, preview, run } = fixture(t)
  put('memories.json', '{bad json')
  put('personas/one.md', '一')
  const view = await preview()
  assert.equal(view.unreadable, true)
  await assert.rejects(run(view, { include: ['card:one'] }), /没有可导入/)
  const { backup } = await run(view, { action: 'backup' })
  assert.equal(readFileSync(join(dirname(backup), 'v1', 'memories.json'), 'utf8'), '{bad json')
  assert.equal(readPersona('one'), null)
})

test('补全超限时保留完整原文，重复导入不会叠加', async (t) => {
  const { put, preview, run } = fixture(t)
  put('personas/lan.md', '旧卡')
  put('config.json', { persona: { current: 'lan' } })
  const value = '约束'.repeat(6500)
  put('modules-data/autotelic/constraints.txt', value)
  const p = await preview()
  const choice = { include: ['card:lan', 'extra:lan'] }
  assert.equal((await run(p, choice)).overflow, 1)
  const text = readPersona('lan').supplement
  assert.ok(text.length <= 12000)
  const name = text.match(/supplement-v1-[a-f0-9]+\.txt/)[0]
  assert.ok(readFileSync(dataDir('personas', 'lan', name), 'utf8').includes(value))
  assert.equal((await run(p, choice)).supplemented, 0)
  assert.equal(readPersona('lan').supplement, text)
})

test('备份页可在没有 V1 旧文件时回退，限制所有者、明确确认和互斥执行', async (t) => {
  const { preview, app, rollback, progress, put, root } = fixture(t)
  put('v2/user.txt', 'V2 数据')
  assert.equal((await preview()).detected, false)
  const confirmation = { confirm: true, verify: 'rollback' }
  app.owner = false
  await assert.rejects(rollback(confirmation), /所有者/)
  app.owner = true
  await assert.rejects(rollback({ confirm: true }), /确认/)
  app.busy = true
  await assert.rejects(rollback(confirmation), /空闲/)
  app.busy = false
  app.resetting = true
  await assert.rejects(rollback(confirmation), /重置/)
  app.resetting = false
  assert.equal(await progress(), null)
  const response = await rollback(confirmation)
  assert.equal(response.rollback.busy, true)
  await assert.rejects(rollback(confirmation), /等待/)
  await waitForRollback(progress)
  assert.equal((await progress()).restart, true)
  assert.equal(app.installs.length, 1)
  assert.equal(app.installs[0][1].expected.version, '1.3.4')
  assert.equal(readFileSync(join(root, 'v2/user.txt'), 'utf8'), 'V2 数据')
})

test('回退沿用更新取消接口，下载中的信号立即中止，取消后可以重新发起', async (t) => {
  const { rollback, cancel, app, progress } = fixture(t)
  const confirm = { confirm: true, verify: 'rollback' }
  let ready
  const started = new Promise((resolve) => {
    ready = resolve
  })
  app.prepare = async (_, report, wait, signal) => {
    report({ phase: 'download', version: '1.3.4', received: 12, total: 20 })
    ready()
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  }
  const { rollback: task } = await rollback(confirm)
  await started
  assert.equal((await progress()).received, 12)
  assert.equal((await progress()).cancellable, true)
  await cancel(task.id)
  await waitForRollback(progress)
  assert.equal((await progress()).phase, 'cancelled')
  assert.equal(app.installs.length, 0)
  delete app.prepare
  app.wrongVersion = true
  await rollback(confirm)
  await waitForRollback(progress)
  assert.match((await progress()).message, /旧安装目录/)
  assert.equal((await progress()).phase, 'failed')
})

test('回退失败保留具体安装诊断和镜像下载地址', async (t) => {
  const { rollback, app, progress } = fixture(t)
  app.failure = {
    application: 'failed',
    error: { code: 'operation-error', diagnostic: 'ERR_PNPM_ENOSPC' },
  }
  await rollback({ confirm: true, verify: 'rollback' })
  await waitForRollback(progress)
  const task = await progress()
  assert.equal(task.phase, 'failed')
  assert.match(task.message, /ERR_PNPM_ENOSPC/)
  assert.match(
    task.manualUrl,
    /^https:\/\/edgeone\.gh-proxy\.com\/https:\/\/github\.com\/.+aurabot-1\.3\.4\.tgz$/,
  )
})
