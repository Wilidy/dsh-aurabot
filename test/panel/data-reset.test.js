import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { cleanupDir } from '../helpers/cleanup.js'

test('重置可撤销，重启后从默认配置启动并保留可恢复的完整原目录', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-reset-'))
  const dir = join(root, 'dive')
  mkdirSync(dir)
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  let host
  t.after(async () => {
    await host?.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(root)
  })
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({
      modelConfirmed: true,
      voice: { engine: 'auto' },
      owners: [{ platform: 'test', userId: 'example' }],
    }),
  )
  mkdirSync(join(dir, 'personal-notes'))
  writeFileSync(join(dir, 'personal-notes', 'record'), 'original')
  writeFileSync(join(root, 'external'), 'untouched')
  const { apply } = await import('../../packages/app/index.ts')
  const start = async () => {
    host = createFakeDsh({ brain: async () => '' })
    await apply(host.ctx).ready
  }
  await start()
  const reset = async (data) => (await host.call('/data/reset', data)).json()
  assert.equal((await reset()).pending, false)
  assert.equal((await reset({ confirmation: '重置' })).ok, false)
  writeFileSync(
    join(dir, 'mappings/sessions.json'),
    JSON.stringify({ chats: { room: { sessionId: 'owned' } } }),
  )
  const registry = host.ctx.workspaceRegistry
  const archiveNormally = registry.archiveSession
  registry.archiveSession = async () => {
    throw Error('归档服务离线')
  }
  assert.match((await reset({ confirmation: '重置全部数据' })).message, /归档服务离线/)
  assert.equal((await reset()).pending, false)
  assert.ok(existsSync(join(dir, 'config/global.json')))
  registry.archiveSession = archiveNormally
  assert.equal((await reset({ confirmation: '重置全部数据' })).pending, true)
  assert.equal((await reset({ cancel: true })).pending, false)
  assert.equal((await reset({ confirmation: '重置全部数据' })).pending, true)
  assert.equal(
    readFileSync(join(dir, 'data/framework/personal-notes', 'record'), 'utf8'),
    'original',
  )
  await host.dispose()
  host = undefined
  await start()
  const config = (await host.call('/panel/config')).json().config
  assert.deepEqual(
    config.owners,
    [],
    JSON.stringify(host.logs.filter((s) => String(s).includes('重置'))),
  )
  assert.equal(config.voice.engine, 'voxcpm')
  assert.equal(config.modelConfirmed, false)
  assert.equal((await reset()).pending, false)
  assert.equal(existsSync(join(dir, 'data/framework/personal-notes')), false)
  const backupDir = join(dir, '.backup')
  const archives = readdirSync(backupDir).filter((name) => name.startsWith('dive-before-reset-'))
  assert.equal(archives.length, 1)
  const archive = join(backupDir, archives[0])
  assert.equal(
    readFileSync(join(archive, 'data/framework/personal-notes', 'record'), 'utf8'),
    'original',
  )
  assert.equal(
    JSON.parse(readFileSync(join(archive, 'config/global.json'), 'utf8')).owners[0].userId,
    'example',
  )
  assert.equal(readFileSync(join(root, 'external'), 'utf8'), 'untouched')
})

test(
  '真实 HTTP 响应完成后自动重载一次，关闭旧实例句柄并从干净目录启动',
  { timeout: 20_000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'aurabot-reset-fiber-'))
    const dir = join(root, 'dive')
    const pluginDir = join(dir, 'modules', 'reset-probe')
    mkdirSync(pluginDir, { recursive: true })
    writeFileSync(
      join(pluginDir, 'package.json'),
      JSON.stringify({ name: 'reset-probe', main: 'index.mjs', aurabot: { api: 3 } }),
    )
    writeFileSync(
      join(pluginDir, 'index.mjs'),
      `
    import { openSync, closeSync, writeSync } from 'node:fs'
    export function apply(ctx) {
      const fd = openSync(ctx.dataDir('handle.txt'), 'w')
      writeSync(fd, 'old instance')
      ctx.on('dispose', () => closeSync(fd))
      return { fd }
    }
  `,
    )
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({
        modelConfirmed: true,
        modules: { 'reset-probe': { enabled: true } },
      }),
    )
    const previousDir = process.env.AURABOT_DATA_DIR
    process.env.AURABOT_DATA_DIR = dir
    let host
    let oldFd
    let server
    t.after(async () => {
      if (server?.listening) {
        const closed = once(server, 'close')
        server.close()
        server.closeAllConnections()
        await closed
      }
      host?.dispose()
      if (previousDir === undefined) delete process.env.AURABOT_DATA_DIR
      else process.env.AURABOT_DATA_DIR = previousDir
      cleanupDir(root)
    })
    const { apply } = await import('../../packages/app/index.ts')
    const order = []
    const reloaded = Promise.withResolvers()
    const mount = async () => {
      host = createFakeDsh({ brain: async () => '' })
      host.ctx.fiber = {
        async restart() {
          try {
            order.push('restart')
            await host.dispose()
            assert.throws(() => fstatSync(oldFd), { code: 'EBADF' })
            order.push('old instance disposed')
            await mount()
            reloaded.resolve()
          } catch (error) {
            reloaded.reject(error)
          }
        },
      }
      const app = apply(host.ctx)
      await app.ready
      return app
    }
    const initial = await mount()
    writeFileSync(
      join(dir, 'mappings/sessions.json'),
      JSON.stringify({ chats: { room: { sessionId: 'owned' } } }),
    )
    host.workspaces.push({ id: 'workspace', title: 'aurabot', sessionIds: ['session-owned', 'unrelated'] })
    host.ctx.workspaceRegistry.archiveSession = (sid, options) => {
      assert.equal(options.stopActivity, true)
      assert.ok(existsSync(join(dir, 'config/global.json')))
      assert.equal(existsSync(join(dir, '.aurabot-reset-request.json')), false)
      host.ctx.workspaceRegistry.archivedSessionIds.push(sid)
      order.push('archive ' + sid)
    }
    oldFd = initial.modules.use('reset-probe')?.fd
    assert.ok(Number.isInteger(oldFd), '旧插件确实持有文件句柄')
    assert.ok(fstatSync(oldFd).isFile())
    server = createServer((req, res) => {
      if (req.method === 'POST') res.once('finish', () => order.push('finish'))
      const route = host.routes.get(req.url)
      if (route) void route.handler(req, res)
      else {
        res.statusCode = 404
        res.end()
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = `http://127.0.0.1:${server.address().port}/aurabot/api/data/reset`
    const before = await (await fetch(url)).json()
    const receipt = await (
      await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirmation: '重置全部数据' }),
      })
    ).json()
    assert.equal(receipt.bootId, before.bootId)
    assert.equal(receipt.pending, true)
    assert.equal(receipt.restarting, true)
    await reloaded.promise
    assert.deepEqual(order, ['archive session-owned', 'finish', 'restart', 'old instance disposed'])
    const current = await (await fetch(url)).json()
    assert.ok(current.bootId)
    assert.notEqual(current.bootId, before.bootId)
    assert.equal(current.pending, false)
    assert.equal(current.resetError, '')
    assert.equal((await host.call('/panel/config')).json().config.modelConfirmed, false)
    assert.equal(existsSync(pluginDir), false)
    const backupDir = join(dir, '.backup')
    const archives = readdirSync(backupDir).filter((name) => name.startsWith('dive-before-reset-'))
    assert.equal(archives.length, 1)
    const archive = join(backupDir, archives[0])
    assert.ok(existsSync(join(archive, 'data/modules', 'reset-probe', 'index.mjs')))
    const index = JSON.parse(readFileSync(join(archive, 'mappings/plugin-instances.json'), 'utf8'))
    const probe = index.find(row => row.id === 'reset-probe' && !row.instance)
    assert.ok(probe)
    assert.equal(
      readFileSync(join(archive, 'data/instances', probe.uuid, 'data/handle.txt'), 'utf8'),
      'old instance',
    )
  },
)

test('原地归档中断后使用同一个 .backup 归档继续', async (t) => {
  const parent = mkdtempSync(join(tmpdir(), 'aurabot-reset-resume-'))
  const dir = join(parent, 'dive')
  mkdirSync(dir)
  const before = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (before === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = before
    cleanupDir(parent)
  })
  const { scheduleReset, applyPendingReset, resetPending } = await import(
    '../../packages/app/backup/reset.ts'
  )
  writeFileSync(join(dir, 'config.json'), '{}')
  scheduleReset()
  const { id } = JSON.parse(readFileSync(join(dir, '.aurabot-reset-request.json'), 'utf8'))
  const archive = join(dir, '.backup', 'dive-before-reset-' + id)
  mkdirSync(archive, { recursive: true })
  renameSync(join(dir, 'config.json'), join(archive, 'config.json'))
  writeFileSync(join(dir, 'note.txt'), 'remaining file')
  assert.equal(applyPendingReset(), archive)
  assert.equal(resetPending(), false)
  assert.equal(readFileSync(join(archive, 'note.txt'), 'utf8'), 'remaining file')
  assert.equal(readFileSync(join(archive, 'config.json'), 'utf8'), '{}')
  assert.deepEqual(readdirSync(dir), ['.backup'])
})

test('无备份重置清除本实例的数据和临时文件，不跟随插件目录联接', async (t) => {
  const parent = mkdtempSync(join(tmpdir(), 'aurabot-purge-'))
  const dir = join(parent, 'dive')
  mkdirSync(dir)
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(parent)
  })
  const { symlinkSync } = await import('node:fs')
  const { cacheDirectory } = await import('../../src/core/store/temp.ts')
  const { scheduleReset, applyPendingReset } = await import('../../packages/app/backup/reset.ts')
  const audio = join(cacheDirectory('voice'), 'sample.wav')
  writeFileSync(audio, 'cache')
  mkdirSync(join(parent, 'external'))
  writeFileSync(join(parent, 'external', 'keep'), 'keep')
  symlinkSync(join(parent, 'external'), join(dir, 'link'), 'junction')
  writeFileSync(join(dir, 'config.json'), '{}')
  scheduleReset(false)
  applyPendingReset()
  assert.deepEqual(readdirSync(dir), [])
  assert.deepEqual(readdirSync(parent).sort(), ['dive', 'external'])
  assert.ok(existsSync(join(parent, 'external', 'keep')))
  assert.equal(existsSync(audio), false)
})
