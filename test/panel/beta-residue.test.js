import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  renameSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { bindHostPeer } from '../../src/core/runtime/host-owner.ts'
import { registerBetaResidue } from '../../packages/app/panel/system/beta-residue.ts'
import { cleanupDir } from '../helpers/cleanup.js'

const linkDir = (from, to) => symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir')
function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'aurabot-beta-check-'))
  const saved = { DSH_HOME: process.env.DSH_HOME, AURABOT_DATA_DIR: process.env.AURABOT_DATA_DIR }
  process.env.DSH_HOME = home
  delete process.env.AURABOT_DATA_DIR
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    cleanupDir(home)
  })
  const base = join(home, 'plugins-data', 'aurabot')
  const path = join(base, 'v2')
  const workspace = join(home, 'chats')
  const settings = { workspaceDir: workspace }
  const workspaces = []
  const dirs = ['dive', 'canvas', 'harbor']
  mkdirSync(workspace)
  writeFileSync(join(workspace, 'keep'), 'user')
  for (const dir of dirs) {
    mkdirSync(join(base, dir, 'config'), { recursive: true })
    writeFileSync(join(base, dir, 'config/.layout-v2'), '2\n')
    writeFileSync(join(base, dir, 'config/global.json'), dir)
  }
  writeFileSync(join(base, 'config.json'), 'v1')
  const createBeta = (target = path) => {
    for (const name of ['config', 'data/framework', 'data/plugins/@example', 'logs', 'mappings', '.backup'])
      mkdirSync(join(target, name), { recursive: true })
    writeFileSync(join(target, 'config/.layout-v2'), '2\n')
    writeFileSync(join(target, 'config/global.json'), '{"sample":"private"}')
    writeFileSync(join(target, 'data/framework/example'), 'beta')
    writeFileSync(join(target, '.backup/retain'), 'backup')
  }
  let handle
  const state = { busy: false }
  registerBetaResidue({
    ctx: {}, getConfig: () => settings, busy: () => state.busy,
    workspaceList: () => workspaces,
    http: {
      route(name, handler) {
        assert.equal(name, '/data/v2-beta')
        handle = handler
      },
      readBody: async req => req.body,
    },
  })
  const request = (method, body, role = 'owner') => {
    const req = { method, body, headers: { 'content-type': 'application/json' } }
    bindHostPeer(req, { principal: { kind: role } })
    return handle(req)
  }
  const scan = () => request('GET')
  const archive = (ticket, overrides = {}, role = 'owner') => request('POST', {
    ticket, stopped: true, confirmation: '清理 V2 测试版数据', action: 'archive', ...overrides,
  }, role)
  const checkOther = () => {
    assert.equal(readFileSync(join(base, 'config.json'), 'utf8'), 'v1')
    assert.equal(readFileSync(join(workspace, 'keep'), 'utf8'), 'user')
    for (const dir of dirs)
      assert.equal(readFileSync(join(base, dir, 'config/global.json'), 'utf8'), dir)
  }
  return { home, base, path, scan, archive, createBeta, checkOther, settings, state, request, workspaces }
}

test('检测不初始化目录，旧混合数据只提示，独立 Beta 归档后可恢复', async t => {
  const { base, path, scan, archive, createBeta, checkOther } = fixture(t)
  const before = readdirSync(base)
  assert.equal((await scan()).status, 'absent')
  assert.deepEqual(readdirSync(base), before)
  mkdirSync(join(base, 'config'))
  writeFileSync(join(base, 'config/.layout-v2'), '2')
  const mixed = await scan()
  assert.equal(mixed.mixed, base)
  assert.equal(mixed.ticket, undefined)
  createBeta()
  const initial = readdirSync(base)
  const result = await scan()
  assert.equal(result.status, 'ready', result.message)
  assert.equal(result.path, path)
  assert.equal(JSON.stringify(result).includes('private'), false)
  assert.deepEqual(readdirSync(base), initial)
  assert.equal(existsSync(join(path, 'data/plugins/@example/rabot')), false)
  const done = await archive(result.ticket)
  assert.equal(done.ok, true, done.message)
  assert.equal(existsSync(path), false)
  assert.equal(readFileSync(join(done.archive, 'data/framework/example'), 'utf8'), 'beta')
  assert.equal(readFileSync(join(done.archive, '.backup/retain'), 'utf8'), 'backup')
  assert.equal(readFileSync(join(base, 'config/.layout-v2'), 'utf8'), '2')
  assert.equal((await archive(result.ticket)).ok, false)
  const next = await scan()
  assert.equal(next.status, 'absent')
  assert.deepEqual(next.archives, [done.archive])
  renameSync(done.archive, path)
  assert.equal((await scan()).status, 'ready')
  checkOther()
})

test('清理必须由所有者二次确认，拒绝客户端路径、过期检测和版本切换', async t => {
  const { base, path, createBeta, checkOther, scan, request, archive, state } = fixture(t)
  createBeta()
  assert.equal((await request('GET', null, 'guest')).ok, false)
  assert.equal((await archive('forged')).ok, false)
  const { ticket } = await scan()
  assert.equal((await archive(ticket, {}, 'guest')).ok, false)
  assert.equal((await archive(ticket, { confirmation: '' })).ok, false)
  assert.equal((await archive(ticket, { stopped: false })).ok, false)
  assert.equal((await archive(ticket, { path: join(base, 'harbor') })).ok, false)
  state.busy = true
  assert.equal((await archive(ticket)).ok, false)
  state.busy = false
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const expired = await scan()
  t.mock.timers.tick(300001)
  assert.equal((await archive(expired.ticket)).ok, false)
  const fresh = await scan()
  writeFileSync(join(path, 'config/global.json'), '{"changed":true}')
  assert.equal((await archive(fresh.ticket)).ok, false)
  assert.equal(existsSync(path), true)
  checkOther()
})

test('当前目录、自定义目录、未知文件、运行标志和分组配置均不可清理', async t => {
  const { base, path, home, createBeta, scan, checkOther } = fixture(t)
  createBeta()
  process.env.AURABOT_DATA_DIR = path
  assert.equal((await scan()).status, 'protected')
  const custom = join(home, 'custom')
  process.env.AURABOT_DATA_DIR = custom
  for (const name of ['dive', 'canvas', 'harbor']) mkdirSync(join(custom, name), { recursive: true })
  createBeta(join(custom, 'v2'))
  assert.equal((await scan()).status, 'protected')
  delete process.env.AURABOT_DATA_DIR
  for (const name of ['other', 'data/framework/dev-build.pid', 'data/framework/database.sqlite-wal',
    'config/root.json', 'config/.lock.sqlite-wal']) {
    const file = join(path, name)
    writeFileSync(file, 'keep')
    const result = await scan()
    assert.equal(result.status, 'protected', name)
    assert.equal(result.ticket, undefined)
    renameSync(file, join(base, 'keep-' + name.replaceAll('/', '-')))
  }
  writeFileSync(join(path, 'config/.layout-v2'), '3')
  assert.equal((await scan()).status, 'protected')
  checkOther()
})

test('V1 或正式版引用旧目录时禁止移出，链接到工作区的配置也不会被跟随', async t => {
  const { base, path, createBeta, checkOther, scan, settings } = fixture(t)
  createBeta()
  const alias = join(base, 'modules-data')
  linkDir(join(path, 'data'), alias)
  assert.equal((await scan()).status, 'protected')
  renameSync(alias, join(base, 'retired-link'))
  const stable = join(base, 'harbor/data')
  linkDir(join(path, 'data'), stable)
  assert.equal((await scan()).status, 'protected')
  renameSync(stable, join(base, 'old-stable-link'))
  assert.equal((await scan()).status, 'ready')
  renameSync(join(path, 'config'), join(base, 'saved-config'))
  linkDir(settings.workspaceDir, join(path, 'config'))
  assert.equal((await scan()).status, 'protected')
  checkOther()
})

test('拒绝嵌套工作区、工作区别名、目录替换和指向其他版本的链接', async t => {
  const { home, base, path, createBeta, checkOther, scan, archive, settings, workspaces } = fixture(t)
  createBeta()
  const root = settings.workspaceDir
  settings.workspaceDir = join(path, 'data/未来工作区')
  assert.equal((await scan()).status, 'protected')
  settings.workspaceDir = base
  assert.equal((await scan()).status, 'protected')
  settings.workspaceDir = root
  const alias = join(home, 'linked-workspace')
  linkDir(join(path, 'data'), alias)
  workspaces.push({ path: join(alias, 'nested') })
  assert.equal((await scan()).status, 'protected')
  workspaces.pop()
  const candidate = await scan()
  assert.equal(candidate.status, 'ready')
  renameSync(path, join(base, 'untouched'))
  linkDir(join(base, 'harbor'), path)
  assert.equal((await archive(candidate.ticket)).ok, false)
  assert.equal((await scan()).status, 'protected')
  assert.equal(readFileSync(join(base, 'untouched/data/framework/example'), 'utf8'), 'beta')
  checkOther()
})
