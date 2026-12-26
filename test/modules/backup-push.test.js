import { registerCredentialsTests } from './backup-push-credentials.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { test, before, after } from 'node:test'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let push
const root = tempV2Dir(join(tmpdir(), 'aurabot-backup-push-'))

let commands = []
let failOn = null

const childOf = ({ code, out = '', err = '' }) => ({
  stdout: {
    on(ev, fn) {
      if (ev === 'data' && out) setImmediate(() => fn(Buffer.from(out)))
    },
  },
  stderr: {
    on(ev, fn) {
      if (ev === 'data' && err) setImmediate(() => fn(Buffer.from(err)))
    },
  },
  on(ev, fn) {
    if (ev === 'close') setImmediate(() => fn(code))
  },
})
const okChild = () => childOf({ code: 0 })
const failChild = (msg, code = 1) => childOf({ code, err: msg })
const fakeSpawn = (cmd, args, { cwd, env }) => {
  const name = args[0]
  commands.push({ cmd, args, cwd, env })
  if (failOn === name && name !== 'init') return failChild(`remote: fatal error on ${name}`)
  if (name === 'init') {
    mkdirSync(join(cwd, '.git'), { recursive: true })
    return okChild()
  }
  return okChild()
}

let apiRepo = { private: true }
let apiBodies = []
const okApi = async () => ({ ok: true, status: 200, json: async () => apiRepo })
const notFoundApi = async () => ({ ok: false, status: 404 })

before(async () => {
  process.env.AURABOT_DATA_DIR = root
  push = await import('../../packages/app/backup/backup-push.ts')
  push.pushHooks.spawn = fakeSpawn
  push.pushHooks.fetch = okApi
})

after(() => cleanupDir(root))

const remote = {
  owner: 'owner-x',
  repo: 'repo-x',
  token: 'SECRET_TOKEN_A1',
  branch: 'master',
  keep: 2,
  autoCreate: true,
}
const putZip = (name) => writeFileSync(join(root, 'backups', name), name)
const backup = (n) => {
  mkdirSync(join(root, 'backups'), { recursive: true })
  putZip(n)
}

const fresh = () => {
  rmSync(join(root, 'backups'), { recursive: true, force: true })
  commands = []
  failOn = null
  apiRepo = { private: true }
  push.pushHooks.fetch = okApi
  push.pushHooks.spawn = fakeSpawn
}

const readGitConfig = (wd) => {
  try {
    return readFileSync(join(wd, '.git', 'config'), 'utf8')
  } catch {
    return ''
  }
}

registerCredentialsTests({ fresh, backup, remote, root, okApi, readGitConfig, notFoundApi, fakeSpawn, failChild, childOf }, {
  get push() { return push },
  get commands() { return commands },
  get apiRepo() { return apiRepo },
  set apiRepo(value) { apiRepo = value },
  get apiBodies() { return apiBodies }
})

test('P1-5 force 保护：勾了「允许覆盖」后分叉会 --force 覆盖', async () => {
  fresh()
  backup('aurabot-backup-20261103-0330.zip')
  const realSpawn = push.pushHooks.spawn
  let pushes = 0
  push.pushHooks.spawn = (cmd, args, opts) => {
    if (args[0] === 'push') {
      pushes++
      if (pushes === 1) return failChild(' ! [rejected] master -> master (fetch first)')
    }
    return realSpawn(cmd, args, opts)
  }
  try {
    const r = await push.pushBackup({ ...remote, forceOverwrite: true }, { version: 'x' })
    assert.equal(r.ok, true)
    const forcePush = commands.filter((c) => c.args[0] === 'push' && c.args.includes('--force'))
    assert.equal(forcePush.length, 1)
  } finally {
    push.pushHooks.spawn = realSpawn
  }
})
test('P1-5 force 保护：远端已有内容时，pre-receive 拒收后的「重置历史重推」也不自动进行', async () => {
  fresh()
  backup('aurabot-backup-20261103-0330.zip')
  const realSpawn = push.pushHooks.spawn
  push.pushHooks.spawn = (cmd, args, opts) => {
    if (args[0] === 'ls-remote') return childOf({ code: 0, out: 'abc123\trefs/heads/master\n' })
    if (args[0] === 'push')
      return failChild(' ! [remote rejected] HEAD -> master (pre-receive hook declined)')
    return realSpawn(cmd, args, opts)
  }
  try {
    await assert.rejects(push.pushBackup(remote), (e) => {
      assert.ok(String(e.message).includes('允许覆盖'))
      return true
    })
    assert.equal(commands.filter((c) => c.args[0] === 'init').length, 1, '没有重置历史')
  } finally {
    push.pushHooks.spawn = realSpawn
  }
})
test('远端历史分叉时直接覆盖推送（备份仓以本地为准；autoCreate + 空仓场景）', async () => {
  fresh()
  backup('aurabot-backup-20261103-0330.zip')
  const realSpawn = push.pushHooks.spawn
  let pushes = 0
  push.pushHooks.spawn = (cmd, args, opts) => {
    if (args[0] === 'push') {
      pushes++
      if (pushes === 1) return failChild(' ! [rejected] master -> master (fetch first)')
    }
    return realSpawn(cmd, args, opts)
  }
  try {
    const r = await push.pushBackup(remote, { version: 'x' })
    assert.equal(r.ok, true)
    const pushesRecorded = commands.filter((c) => c.args[0] === 'push')
    assert.equal(pushesRecorded.length, 1)
    assert.ok(pushesRecorded[0].args.includes('--force'))
  } finally {
    push.pushHooks.spawn = realSpawn
  }
})

test('超过单文件上限自动分卷推送，卷放进日期文件夹，旧文件一起清', async () => {
  fresh()
  const zipName = 'aurabot-backup-20261103-0330.zip'
  const base = 'aurabot-backup-20261103-0330'
  const zipData = Buffer.alloc(2500, 7)
  mkdirSync(join(root, 'backups'), { recursive: true })
  writeFileSync(join(root, 'backups', zipName), zipData)
  commands = []
  push.pushHooks.splitMax = 1000
  try {
    const r = await push.pushBackup({ ...remote, keep: 3 }, { version: 'x' })
    assert.equal(r.parts, 3)
    assert.equal(r.folder, `backups/${base}`)
    assert.ok(r.message.includes('3 卷'))
    const outDir = join(root, 'backups', '.gitee', 'backups', base)
    assert.deepEqual(readdirSync(outDir).sort(), [
      `${zipName}.part01`,
      `${zipName}.part02`,
      `${zipName}.part03`,
    ])

    const full = Buffer.concat([
      readFileSync(join(outDir, `${zipName}.part01`)),
      readFileSync(join(outDir, `${zipName}.part02`)),
      readFileSync(join(outDir, `${zipName}.part03`)),
    ])
    assert.deepEqual([...full], [...zipData])
  } finally {
    push.pushHooks.splitMax = null
  }
})

test('旧版平铺的 zip/分卷自动迁进日期文件夹', async () => {
  fresh()
  const wd = join(root, 'backups', '.gitee')
  mkdirSync(wd, { recursive: true })
  writeFileSync(join(wd, 'aurabot-backup-20261102-0330.zip'), 'old-full')
  writeFileSync(join(wd, 'aurabot-backup-20261101-0330.zip.part01'), 'old-p1')
  backup('aurabot-backup-20261103-0330.zip')
  const r = await push.pushBackup({ ...remote, keep: 3 }, { version: 'x' })
  assert.equal(r.ok, true)
  const ar = join(wd, 'backups')
  assert.equal(
    existsSync(join(ar, 'aurabot-backup-20261102-0330', 'aurabot-backup-20261102-0330.zip')),
    true,
  )
  assert.equal(
    existsSync(join(ar, 'aurabot-backup-20261101-0330', 'aurabot-backup-20261101-0330.zip.part01')),
    true,
  )
  assert.equal(
    existsSync(join(ar, 'aurabot-backup-20261103-0330', 'aurabot-backup-20261103-0330.zip')),
    true,
  )
  assert.equal(
    readdirSync(wd).filter((n) => n.endsWith('.zip') || n.includes('.part')).length,
    0,
    '平铺文件都挪走了',
  )
})
