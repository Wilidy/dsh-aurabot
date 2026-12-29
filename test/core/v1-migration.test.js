import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { scanV1 } from '../../src/core/store/migrations/v1.ts'
import { registerV1Migration } from '../../packages/app/panel/system/v1-migration.ts'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { normalize } from '../../src/core/config/index.ts'
import { dataDir } from '../../src/core/store/index.ts'
import { readPersona } from '../../src/persona/personas.ts'
import { testDatabase } from '../helpers/database.js'
import { publicConfig } from '../../src/core/config/panel.ts'
import { journalSnapshot } from '../../src/core/store/messages.ts'
import { installMemory } from '../helpers/memory-plugin.js'
import { cleanupDir } from '../helpers/cleanup.js'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'aura-v1-'))
  const dir = join(home, 'plugins-data', 'aurabot')
  mkdirSync(dir, { recursive: true })
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    cleanupDir(home)
  })
  const put = (file, data) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), typeof data === 'string' ? data : JSON.stringify(data))
  }
  return { dir, put }
}

test('引导只读 V1 的 SQLite 快照，包含 WAL，优先使用标记过的 JSON 回退', async (t) => {
  const { dir, put } = fixture(t)
  const db = new DatabaseSync(join(dir, 'memory.sqlite'))
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA user_version=1;
      CREATE TABLE kv (key TEXT PRIMARY KEY,json TEXT);
      CREATE TABLE items (id TEXT PRIMARY KEY,json TEXT);
      CREATE TABLE gists (id TEXT PRIMARY KEY,json TEXT);
      INSERT INTO kv VALUES ('profiles','{"111":{"text":"新印象"}}'), ('assoc','ignored');
      INSERT INTO items VALUES ('1','{"id":"1","source":"abstract","about":"111","text":"很准时"}');
      INSERT INTO gists VALUES ('2','{"id":"2","kind":"gist","level":2,"about":"111","text":"很友善"}');`)
    put('memories.json', { items: [], profiles: { 111: { text: '回退档案' } } })
    const before = readdirSync(dir)
    const { memories } = await scanV1()
    assert.equal(memories[0].data.people['111'].text, '新印象\n长期印象：很准时\n长期印象：很友善')
    assert.deepEqual(readdirSync(dir), before)
  } finally {
    db.close()
  }
  const before = readdirSync(dir)
  await scanV1()
  assert.deepEqual(readdirSync(dir), before)
  put('memory-json-fallback.json', {})
  assert.equal((await scanV1()).memories[0].data.people['111'].text, '回退档案')
})

test('V1 记忆的 pin/cls/pinOrder 在迁移后原样保留', async (t) => {
  const { dir } = fixture(t)
  const db = new DatabaseSync(join(dir, 'memory.sqlite'))
  try {
    db.exec(`PRAGMA user_version=1;
      CREATE TABLE kv (key TEXT PRIMARY KEY,json TEXT);
      CREATE TABLE items (id TEXT PRIMARY KEY,json TEXT);
      CREATE TABLE gists (id TEXT PRIMARY KEY,json TEXT);
      INSERT INTO items VALUES
        ('p1','{"id":"p1","source":"tool","text":"置顶机密","cls":"secret","pin":true,"pinOrder":3,"importance":1,"tags":["家"]}'),
        ('n1','{"id":"n1","source":"auto","text":"普通记忆","cls":"internal","importance":0.5,"pin":false,"pinOrder":0}');`)
    const { memories } = await scanV1()
    const items = memories[0].data.items
    const pinned = items.find((m) => m.id === 'p1')
    const normal = items.find((m) => m.id === 'n1')
    assert.ok(pinned, '置顶条目应被迁移')
    assert.equal(pinned.pin, true)
    assert.equal(pinned.pinOrder, 3)
    assert.equal(pinned.cls, 'secret')
    assert.equal(pinned.importance, 1)
    assert.ok(normal, '普通条目应被迁移')
    assert.equal(normal.cls, 'internal')
    assert.equal(normal.pin, false)
    assert.equal(normal.pinOrder, 0)
  } finally {
    db.close()
  }
})

test('重复迁移只补同一来源的缺失字段，秘密记忆不进入人物卡或模型检索', async (t) => {
  fixture(t)
  prepareStorage()
  const cfg = normalize({ memory: { profileOnlyAcquainted: false } })
  const memory = await installMemory(t, { cfg, log: { info() {}, warn() {}, debug() {} } })
  const botId = 'adapter-onebot'
  const store = memory.forBot({ platform: 'qq', botId })
  const item = { id: 'a', source: 'auto', chatId: 'private:111', about: '111' }
  const run = items => store.importImpressions({ people: {}, groups: {}, items }, botId)
  await run([{ ...item, text: '本地修改的秘密', pin: false }])
  const extra = { ...item, text: '旧内容', cls: 'secret', pin: true, pinOrder: 0 }
  assert.equal((await run([{ ...extra, chatId: 'private:222' }])).entries, 0)
  assert.equal((await run([extra])).entries, 1)
  assert.equal((await run([extra])).entries, 0)
  const saved = store.inheritState().items[0]
  assert.equal(saved.text, '本地修改的秘密')
  assert.equal(saved.pin, false)
  assert.equal(saved.pinOrder, 0)
  assert.equal(saved.cls, 'secret')
  const { collectImpressions } = await import('../../src/core/store/migrations/v1-impressions.ts')
  const data = collectImpressions({
    items: [{ ...extra, source: 'abstract', cls: ' SECRET ' }],
    gists: [{ ...extra, kind: 'gist', level: 2 }],
  }, new Set())
  assert.equal(data.items[0].cls, 'SECRET')
  assert.deepEqual(data.people, {})
  const { memoryVisible } = await import('../../packages/modules/memory/engine/query/query.ts')
  assert.equal(memoryVisible(saved, { ownerScope: true }), false)
  assert.equal(memoryVisible({ ...saved, cls: 'internal' }, { ownerScope: true }), true)
  await store.setProfile('111', '普通印象')
  assert.doesNotMatch(readFileSync(join(store.cardsDir, '111.md'), 'utf8'), /本地修改的秘密/)
})

test('V1 选定人格写入指定 QQ 机器人，保留自定义卡和 V2 冲突项，重复提交不重复写入', async (t) => {
  const { dir, put } = fixture(t)
  put('config.json', { persona: { current: 'alice', dataOwner: 'dafeiyu' }, token: 'secret' })
  put('personas/alice.md', '---\nname: 小艾\ntags: [音乐]\n---\n\n自定义正文')
  put('personas/dafeiyu.md', '编辑过的默认卡')
  put('personas/another.md', '另一张卡')
  put('memories.json', {
    items: [],
    profiles: { 111: { text: '另一人格' }, 222: { noMemory: true } },
  })
  const state = {
    items: [
      { id: 'a', about: '111', source: 'abstract', text: '长期 A' },
      { id: 'b', about: '111', source: 'auto', chatId: 'private:111', text: '记得买花' },
      { id: 'c', about: '111', source: 'owner-binding', text: '不导入' },
      { id: 'd', about: '111', source: 'abstract', invalidAt: 1, text: '不导入' },
      { id: 'e', source: 'abstract', chatId: 'group:888', scope: 'group', text: '群 A' },
      { id: 'f', source: 'gist', tier: 0, chatId: 'private:333', text: '结晶' },
    ],
    profiles: {
      111: {
        text: '整体',
        style: '简短',
        alias: '小一',
        persona: '细心',
        handle: '先打招呼',
        tags: ['摄影'],
        private: '不导入',
      },
      222: { text: '不导入' },
      444: { text: '不导入' },
      555: { noMemory: true, text: '不导入' },
    },
    gists: [{ id: 'one', level: 1, kind: 'gist', about: '111', text: '不导入' }],
    insights: {
      'qq:111': [{ text: '经验' }, { text: '经验' }],
      'qq:222': [{ text: '不导入' }],
      'group:888': [{ text: '群经验' }],
      self: [{ text: '不导入' }],
    },
    chats: {
      'group:888': { topics: '聊天', vibe: '轻松', impression: '群总结' },
      'group:999': { impression: '不导入' },
    },
    insightNames: { 'group:888': '摄影社' },
    shortTerm: { one: '不导入' },
  }
  put('persona-data/alice/memories.json', state)
  const db = await testDatabase(t)
  const message = { chatId: 'private:111', t: 100, who: '小一', uid: '111', text: '拍照' }
  put(
    'persona-data/alice/chatlog/2026-12-01.jsonl',
    [
      message,
      message,
      { ...message, chatId: 'group:888', text: '群聊' },
      { ...message, t: 5 },
      { ...message, text: '忘记这条' },
      { ...message, forgottenAt: 120 },
      { ...message, chatId: 'private:222', uid: '222' },
      { ...message, chatId: 'private:555', uid: '555' },
    ]
      .map((r) => JSON.stringify(r))
      .join('\n') + '\n{',
  )
  put('persona-data/alice/sessions.json', { memoryCutoffs: { 111: 10 } })
  put('conversation-context/forgotten.json', [{ qq: '111', query: '忘记这条', at: 101 }])
  prepareStorage()
  let cfg = normalize({ memory: { profileOnlyAcquainted: false } })
  const routes = {}
  const memory = await installMemory(t, { cfg, log: { info() {}, warn() {}, debug() {} } })
  const botId = 'adapter-onebot@second'
  const store = memory.forBot({ platform: 'qq', botId })
  assert.notEqual(await store.setProfile('444', 'V2 已有'), false)
  await store.saveChat('group:999#qq/' + botId, { impression: 'V2 群' })
  registerV1Migration({
    http: { route: (p, f) => (routes[p] = f), readBody: async (req) => req.body },
    use: () => memory,
    database: () => db,
    connections: () => [
      { platform: 'qq', id: botId },
      { platform: 'sandbox', id: 'other' },
    ],
    getConfig: () => cfg,
    setConfig: (next) => (cfg = next),
    hub: { busy: () => false },
    bridge: { refresh() {} },
  })
  const preview = await routes['/panel/v1/preview']()
  assert.equal(preview.current, 'alice')
  assert.equal(preview.memories.length, 2)
  assert.deepEqual(
    preview.bots.map((b) => b.id),
    [botId],
  )
  assert.doesNotMatch(JSON.stringify(preview), /secret|自定义正文|长期 A|不导入/)
  assert.equal(readPersona('alice'), null)
  const run = (patch = {}) =>
    routes['/panel/v1/import']({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: {
        confirm: true,
        revision: preview.revision,
        persona: 'alice',
        botId,
        activate: true,
        ...patch,
      },
    })
  await assert.rejects(run({ confirm: false }), /确认/)
  await assert.rejects(run({ persona: '../' }), /人格/)
  await assert.rejects(run({ botId: 'other' }), /机器人/)
  await assert.rejects(run({ revision: 'old' }), /变化/)
  const result = await run()
  assert.deepEqual(result, {
    ok: true,
    people: 2,
    groups: 1,
    cards: 3,
    synced: 2,
    skipped: 2,
    entries: 1,
    services: 0,
    scripts: 0,
    messages: 3,
    invalid: 1,
  })
  const rows = await db.get('chat_journal', {})
  assert.equal(rows.length, 3)
  assert.equal(rows[0].day, '2026-12-01')
  assert.equal(rows[0].payload.chatId, 'private:111#qq/' + botId)
  assert.equal(rows[2].payload.chatId, 'group:888#qq/' + botId)
  assert.equal(journalSnapshot(db, rows[0].scope).snapshot(rows[0].day).length, 3)
  assert.equal(cfg.persona.current, 'alice')
  assert.equal(readPersona('alice').body, '自定义正文')
  assert.deepEqual(readPersona('alice').tags, ['音乐'])
  assert.equal(readPersona('dafeiyu-v1').body, '编辑过的默认卡')
  assert.equal(readPersona('another').body, '另一张卡')
  const saved = store.inheritState()
  assert.equal(saved.items.length, 1)
  assert.equal(saved.items[0].text, '记得买花')
  assert.equal(saved.items[0].chatId, 'private:111#qq/' + botId)
  assert.equal(saved.profiles['111'].text, '整体\n长期印象：长期 A\n相处经验：经验')
  assert.equal(saved.profiles['444'].text, 'V2 已有')
  assert.equal(saved.chats['group:999#qq/' + botId].impression, 'V2 群')
  assert.equal(
    saved.chats['group:888#qq/' + botId].impression,
    '群总结\n长期印象：群 A\n相处经验：群经验',
  )
  assert.doesNotMatch(JSON.stringify(saved), /不导入|另一人格/)
  assert.match(readFileSync(join(store.cardsDir, '111.md'), 'utf8'), /长期 A\n相处经验：经验/)
  assert.equal(memory.profiles().length, 0)
  assert.equal((await run()).skipped, 12)
  assert.deepEqual(await db.get('chat_journal', {}), rows)
  assert.deepEqual(store.inheritState(), saved)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'persona-data/alice/memories.json'))), state)
  assert.ok(dataDir().startsWith(join(dir, 'dive')))
})

test('无数据时跳过，不沿人格目录链接读取；损坏的记忆不覆盖或降级', async (t) => {
  const { dir, put } = fixture(t)
  process.env.AURABOT_DATA_DIR = join(dir, 'v2')
  assert.deepEqual((await scanV1()).memories, [])
  put('elsewhere/card.md', '外部文件')
  symlinkSync(
    join(dir, 'elsewhere'),
    join(dir, 'personas'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  await assert.rejects(scanV1(), /链接/)
  const { rmSync } = await import('node:fs')
  rmSync(join(dir, 'personas'), { recursive: true })
  put('memory.sqlite', 'bad')
  put('memories.json', { items: [], profiles: { 123: { text: '旧快照' } } })
  await assert.rejects(scanV1())
})

test('服务和脚本可单独迁移，绑定地址、拒绝同名扩展字段，预览和面板均不返回密钥', async (t) => {
  const { put } = fixture(t)
  put('config.json', {
    voice: {
      engine: 'minimax',
      minimax: { apiKey: 'secret-voice', baseUrl: 'http://localhost:1234', voiceId: '花' },
      http: {
        urlTemplate: 'https://speech.test/tts',
        method: 'POST',
        headers: 'Authorization: Bearer secret-http\nCookie: login-private',
        body: '{"text":"{text}"}',
      },
      breeze: { key: 'secret-breeze', password: 'login-private', email: 'login-private' },
      asrApi: { provider: 'openai', apiKey: 'secret-asr', prefer: 'cloud' },
      keyPools: { minimax: { accounts: [{ id: 'a', apiKey: 'secret-second' }] } },
    },
    song: { root: 'D:/rvc', voice: 'my.pth', neteaseCookie: 'login-private', enabled: true },
    snowLuma: { wsToken: 'login-private' },
    backup: { remote: { token: 'login-private' } },
    ext: { song: { apiKey: 'login-private' }, voice: { url: 'login-private' } },
    imageGen: {
      apiKey: 'secret-image',
      baseUrl: 'https://example.org/v1',
      fallbacks: [{ id: 'test', baseUrl: 'https://another.test/v1', apiKey: 'secret-fallback' }],
    },
    memory: { vector: { apiKey: 'secret-vector', baseUrl: 'https://embedding.test' } },
  })
  put('local/TTS.mjs', 'throw Error("script-private")')
  put('local/song-convert.mjs', 'throw Error("other-script")')
  put('local/unknown.mjs', 'throw Error("unknown")')
  put('local/out/file', 'discard')
  prepareStorage()
  const routes = {},
    installed = {}
  let cfg = normalize({
    imageGen: { baseUrl: 'https://original.test/v1' },
    voice: { breeze: { key: 'existing' } },
  })
  registerV1Migration({
    http: { route: (p, f) => (routes[p] = f), readBody: async (req) => req.body },
    getConfig: () => cfg,
    setConfig: (c) => (cfg = normalize(c)),
    bridge: { refresh() {} },
    local: { active: (id) => !!installed[id], install: (id, text) => (installed[id] = text) },
  })
  const preview = await routes['/panel/v1/preview']()
  assert.equal(preview.memories.length, 0)
  assert.equal(preview.scripts.length, 2)
  assert.doesNotMatch(JSON.stringify(preview), /secret-|private|localhost|D:|other-script/)
  const run = (patch) =>
    routes['/panel/v1/import']({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { persona: '', revision: preview.revision, confirm: true, ...patch },
    })
  await assert.rejects(run({ scripts: ['unknown'] }), /没有可导入/)
  const scripted = await run({ scripts: ['tts'] })
  assert.equal(scripted.scripts, 1)
  assert.deepEqual(installed, { tts: 'throw Error("script-private")' })
  assert.equal(cfg.voice.minimax.apiKey, '')
  const result = await run({ services: true })
  assert.equal(result.scripts, 0)
  assert.equal(cfg.voice.minimax.baseUrl, 'http://localhost:1234')
  assert.equal(cfg.voice.minimax.apiKey, 'secret-voice')
  assert.equal(cfg.voice.keyPools.minimax.accounts[0].apiKey, 'secret-second')
  assert.equal(cfg.voice.http.headers, 'Authorization: Bearer {apiKey}')
  assert.equal(cfg.voice.keyPools.http.accounts[0].origin, 'https://speech.test')
  assert.equal(cfg.voice.keyPools.http.accounts[0].apiKey, 'secret-http')
  assert.equal(cfg.voice.asrApi.provider, 'openai')
  assert.equal(cfg.voice.asrApi.prefer, 'cloud')
  assert.equal(cfg.voice.asrApi.apiKey, 'secret-asr')
  assert.equal(cfg.song.root, 'D:/rvc')
  assert.equal(cfg.song.voice, 'my.pth')
  assert.equal(cfg.song.enabled, false)
  assert.equal(cfg.imageGen.apiKey, '')
  assert.equal(cfg.imageGen.baseUrl, 'https://original.test/v1')
  assert.equal(cfg.voice.breeze.key, 'existing')
  assert.equal(cfg.memory.vector.apiKey, 'secret-vector')
  assert.equal(cfg.imageGen.fallbacks[0].apiKey, 'secret-fallback')
  assert.doesNotMatch(JSON.stringify(cfg), /login-private|secret-image|secret-breeze/)
  assert.doesNotMatch(
    JSON.stringify([result, publicConfig(cfg)]),
    /secret-|login-private|script-private/,
  )
  assert.equal((await run({ services: true, scripts: ['tts'] })).services, 0)
  put('local/TTS.mjs', 'throw Error("changed")')
  await assert.rejects(run({ scripts: ['tts'] }), /变化/)
})

test('仅有聊天流水的旧人格仍可被发现，不读取其他分区和脚本子目录', async (t) => {
  const { put } = fixture(t)
  put('persona-data/hello/chatlog/2025-02-01.jsonl', '{}')
  put('local/out/tts.mjs', 'ignored')
  const preview = await scanV1()
  assert.deepEqual(
    preview.memories.map((m) => [m.id, m.days, m.entries]),
    [['hello', 1, 0]],
  )
  assert.deepEqual(preview.scripts, [])
  assert.deepEqual(preview.services, [])
})

test('V1 火山声音复刻配置可迁入空白 V2 配置，不覆盖已有音色', async () => {
  const { applyServices, serviceSettings } = await import('../../src/core/store/migrations/v1-services.ts')
  const { normalize } = await import('../../src/core/config/index.ts')
  const services = serviceSettings({ voice: { engine: 'volcano', volcano: {
    apiKey: 'fixture', customVoiceType: 'S_Migrated', customResourceId: 'seed-icl-1.0-concurr',
  } } })
  const { cfg, added } = applyServices(normalize({}), services)
  assert.equal(added, 1)
  assert.equal(cfg.voice.volcano.customVoiceType, 'S_Migrated')
  assert.equal(cfg.voice.volcano.customResourceId, 'seed-icl-1.0-concurr')
  const existing = normalize({ voice: { volcano: { customVoiceType: 'S_Existing' } } })
  assert.equal(applyServices(existing, services).cfg.voice.volcano.customVoiceType, 'S_Existing')
})
