import { tempV2Dir } from '../helpers/v2-data.js'
import { test } from 'node:test'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { loadConfig, ownerAuthorizationRevision, saveConfig } from '../../src/core/config/index.ts'

export function registerRecoveryTests({ put, root, read }, fixture) {
  test('备份、暂存、启动时换上：内容一致，旧文件留底，排除项不进备份', async () => {
    put(
      'config.json',
      JSON.stringify({
        owners: [{ platform: 'qq', userId: '1' }],
        song: { root: join(root, 'songs') },
      }),
    )
    const memory = { items: [{ id: '1', text: '记忆🤔' }] }
    put('memories.json', JSON.stringify(memory))
    put('personas/鱼.md', '人设')
    put('stickers/a.png', Buffer.alloc(5000, 7))
    put('modules/pet/module.json', '{}')
    put('logs/a.log', 'x')
    put('sessions.json', '{}')
    put('douyin/im/db', 'keep')
    put('modules-data/pet/app/node_modules/electron/a', 'x')

    const b = await fixture.api.createBackup({ version: '1.2.0-beta.1' })
    assert.equal(b.files, 7)
    assert.deepEqual(b.skipped, [])
    assert.deepEqual(
      fixture.api.listBackups().map((x) => x.name),
      [b.name],
    )

    put('memories.json', JSON.stringify({ items: [] }))
    put('config.json', '{"ownerQQ":"2"}')
    put('only-here.json', '留着')

    const r = await fixture.api.stageRestore(b.file)
    assert.equal(r.ok, true)
    assert.equal(read('memories.json'), JSON.stringify({ items: [] }), '运行中不替换')
    assert.equal(fixture.api.pendingRestore().files, 7)

    const pending = join(root, '.restore-pending.json')
    const oldRoot = join(tmpdir(), 'old', 'aurabot')
    const stageConfig = join(root, '.restore', 'config.json')
    writeFileSync(
      stageConfig,
      JSON.stringify({
        owners: [{ platform: 'qq', userId: '1' }],
        dir: join(oldRoot, 'songs'),
        ownerAuthorization: { owner: '1', revision: 'previous' },
      }),
    )
    writeFileSync(
      pending,
      JSON.stringify({ ...JSON.parse(readFileSync(pending, 'utf8')), dataDir: oldRoot }),
    )

    assert.equal(fixture.api.applyPendingRestore(123), 7)
    assert.deepEqual(JSON.parse(read('memory-restore.json')), memory)
    assert.equal(read('personas/鱼.md'), '人设')
    assert.equal(readFileSync(join(root, 'stickers/a.png')).length, 5000)
    assert.equal(JSON.parse(read('config.json')).dir, join(root, 'songs'))
    assert.equal(JSON.parse(read('config.json')).ownerAuthorization, undefined)
    assert.equal(read('only-here.json'), '留着')
    assert.equal(
      read('backups/pre-restore-123/memories.json'),
      JSON.stringify({ items: [] }),
      '旧文件留底',
    )
    assert.equal(fixture.api.pendingRestore(), null)
    assert.equal(existsSync(join(root, '.restore')), false)
    assert.equal(fixture.api.applyPendingRestore(), 0, '没有待恢复时什么都不做')
  })

  test('坏文件和别的 zip 都拒绝，且不留待恢复', async () => {
    const bad = join(root, 'bad.zip')
    writeFileSync(bad, 'not a zip at all, sorry about that friend')
    await assert.rejects(fixture.api.stageRestore(bad), /不是有效的备份/)
    assert.equal(fixture.api.pendingRestore(), null)
  })

  test('恢复整机备份后，同一主人的旧模块授权代次失效', async (t) => {
    fixture.isolatedBackup(t)
    const cfg = saveConfig({ owners: [{ platform: 'qq', userId: '10000001' }] })
    const revision = ownerAuthorizationRevision(cfg)
    assert.ok(revision)
    saveConfig(
      {
        ...cfg,
        ext: { 'life-advance': { weatherOwnerRevision: revision, newsOwnerRevision: revision } },
      },
      cfg,
    )
    const backup = await fixture.api.createBackup()
    await fixture.api.stageRestore(backup.file)
    fixture.api.applyPendingRestore(124)

    const restored = loadConfig()
    assert.deepEqual(restored.owners, cfg.owners)
    assert.equal(ownerAuthorizationRevision(restored), '')
    const renewed = ownerAuthorizationRevision(saveConfig(restored, restored))
    assert.ok(renewed)
    assert.notEqual(restored.ext['life-advance'].weatherOwnerRevision, renewed)
    assert.notEqual(restored.ext['life-advance'].newsOwnerRevision, renewed)
  })

  test('内容被改动过的备份过不了校验', async () => {
    const b = await fixture.api.createBackup({ version: 'x', now: new Date(Date.now() + 60000) })
    const buf = readFileSync(b.file)
    const at = buf.indexOf(Buffer.from('data/config.json')) + 16
    buf[at + 2] ^= 0xff
    const broken = join(root, 'broken.zip')
    writeFileSync(broken, buf)
    await assert.rejects(fixture.api.stageRestore(broken))
    assert.equal(fixture.api.pendingRestore(), null)
  })

  test('取消恢复清掉暂存', async () => {
    const b = fixture.api.listBackups()[0]
    await fixture.api.stageRestore(join(root, 'backups', b.name))
    assert.ok(fixture.api.pendingRestore())
    fixture.api.cancelRestore()
    assert.equal(fixture.api.pendingRestore(), null)
    assert.ok(readdirSync(root).every((n) => n !== '.restore'))
  })

  test('会话目录名和 DSH 的规则一致', () => {
    assert.equal(fixture.api.sessionDirName('C:\\Aurabot\\qq-chats'), '--C-Aurabot-qq-chats--')
    assert.equal(
      fixture.api.sessionDirName('C:\\Users\\17018\\.dsh\\profiles\\desktop'),
      '--C-Users-17018-.dsh-profiles-desktop--',
    )
    assert.equal(fixture.api.sessionDirName('D:\\dsh插件开发'), '--D-dsh~63D2~4EF6~5F00~53D1--')
    assert.equal(fixture.api.sessionDirName('D:\\knorvia studio开发'), '--D-knorvia~0020studio~5F00~53D1--')
  })

  test('市场模块只记名字，会话带上并放回工作区目录，已有的不覆盖', async () => {
    const home = mkdtempSync(join(tmpdir(), 'aurabot-home-'))
    process.env.DSH_HOME = home
    const ws = join(home, 'qq-chats')
    const sess = join(home, 'sessions', fixture.api.sessionDirName(ws))
    mkdirSync(join(sess, 'session-a'), { recursive: true })
    mkdirSync(join(sess, 'session-b'), { recursive: true })
    writeFileSync(join(sess, 'session-a', 'session.v4.jsonl.zstd'), 'A')
    writeFileSync(join(sess, 'session-b', 'session.v4.jsonl.zstd'), 'B')
    put('modules/heybox/.aurabot-source.json', '{}')
    put('modules/heybox/index.mjs', 'x')
    put('modules/mine/index.mjs', 'mine')

    const b = await fixture.api.createBackup({
      version: 'x',
      workspaceDir: ws,
      now: new Date(Date.now() + 120000),
    })
    assert.deepEqual(b.market, ['heybox'])
    assert.equal(b.sessions, 2)

    rmSync(join(root, 'modules'), { recursive: true, force: true })
    rmSync(join(sess, 'session-a'), { recursive: true, force: true })
    writeFileSync(join(sess, 'session-b', 'session.v4.jsonl.zstd'), '这台电脑的')
    const r = await fixture.api.stageRestore(b.file)
    assert.deepEqual(r.market, ['heybox'])
    fixture.api.applyPendingRestore(456)

    assert.equal(read('modules/mine/index.mjs'), 'mine')
    assert.equal(existsSync(join(root, 'modules/heybox')), false, '市场模块不打包')
    assert.deepEqual(fixture.api.pendingModules(), ['heybox'])
    assert.equal(readFileSync(join(sess, 'session-a', 'session.v4.jsonl.zstd'), 'utf8'), 'A')
    assert.equal(readFileSync(join(sess, 'session-b', 'session.v4.jsonl.zstd'), 'utf8'), '这台电脑的')
    assert.equal(JSON.parse(read('config.json')).workspaceDir, ws)
    fixture.api.setPendingModules([])
    assert.deepEqual(fixture.api.pendingModules(), [])
    delete process.env.DSH_HOME
  })

  test('仅配置备份：只带配置/人格，排除画作、表情、截图、聊天流水', async () => {
    const prev = process.env.AURABOT_DATA_DIR
    const dir = tempV2Dir(join(tmpdir(), 'aurabot-config-only-'))
    try {
      process.env.AURABOT_DATA_DIR = dir
      const w = (rel, text) => {
        const f = join(dir, rel)
        mkdirSync(dirname(f), { recursive: true })
        writeFileSync(f, text)
      }
      const config = {
        security: { downloadMaxMB: 12 },
        modules: { sample: { enabled: true } },
        ext: { sample: { mode: 'quiet', instances: { second: { volume: 8 } } } },
      }
      w('config.json', JSON.stringify(config))
      w('module-homes/chat/models/debouncer-small/model.onnx', 'local model')
      w('personas/鱼.md', '人设')
      w('imagegen/a.png', 'p')
      w('stickers/a.png', 'p')
      w('bili-shots/a.jpg', 'p')
      w('chatlog/2026-11-07.jsonl', 'p')
      const b = await fixture.api.createBackup({ version: 'x', configOnly: true })
      assert.match(b.name, /^aurabot-config-\d{8}-\d{4}\.zip$/)
      assert.equal(b.configOnly, true)
      assert.equal(b.files, 3, '只打包 config、人格和轻量聊天流水')
      w('config.json', '{}')
      assert.equal((await fixture.api.stageRestore(b.file)).ok, true)
      fixture.api.applyPendingRestore()
      assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')), config)
    } finally {
      process.env.AURABOT_DATA_DIR = prev
      cleanupDir(dir)
    }
  })

  test('整机和配置备份仅排除已知的生活推进旧暂存，保留正式状态及备份', async () => {
    const previous = process.env.AURABOT_DATA_DIR
    const base = realpathSync(tmpdir())
    const dir = tempV2Dir(join(base, 'aurabot-life-backup-'))
    process.env.AURABOT_DATA_DIR = dir
    const id = 'ffffffff-ffff-4fff-bfff-ffffffffffff'
    const old = 'modules-data/life-advance/state-v2.json'
    const oldBackup = old + '.before-restore.1700000000000-' + id + '.bak'
    const stage = 'life-advance.state-v2.stage.' + id + '.' + 'a'.repeat(64) + '.' + 'b'.repeat(64)
    const excluded = [
      old + '.tmp-' + id,
      oldBackup + '.tmp-' + id,
      old + '.before-restore.seq-1-' + id + '.bak.tmp-' + id,
      stage,
      'life-advance.state-v2.aborted',
      'life-advance.state-v2.aborted.tmp',
      'life-advance.state-v2.import.tmp',
    ]
    const kept = [
      'config.json',
      'life-advance.state-v2.json',
      old,
      oldBackup,
      'life-advance.state-v2.before-restore.seq-2-' + id + '.bak',
      'life-advance.state-v2.before-restore.seq-3-' + id + '.pending-' + 'a'.repeat(64),
      'modules-data/other/state-v2.json.tmp-' + id,
      old + '.tmp-not-a-uuid',
    ]
    try {
      for (const rel of [...excluded, ...kept]) {
        const file = join(dir, rel)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, rel)
      }
      for (const configOnly of [false, true]) {
        const archive = await fixture.api.createBackup({ configOnly })
        assert.equal(archive.files, kept.length)
        assert.equal((await fixture.api.stageRestore(archive.file)).ok, true)
        for (const rel of excluded) assert.equal(existsSync(join(dir, '.restore', rel)), false, rel)
        for (const rel of kept) assert.equal(readFileSync(join(dir, '.restore', rel), 'utf8'), rel)
      }
    } finally {
      process.env.AURABOT_DATA_DIR = previous
      const resolved = realpathSync(dir)
      if (dirname(resolved) === base) cleanupDir(resolved)
    }
  })
}
