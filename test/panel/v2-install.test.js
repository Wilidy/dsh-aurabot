import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, relative } from 'node:path'
import { ROOT } from '../../scripts/client-options.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { cleanupDir } from '../helpers/cleanup.js'
import { find, findAll, loadPanel } from '../helpers/panel-render.js'
import { registerV2Install } from '../../packages/app/panel/system/v2-install.ts'
import { installError } from '../../packages/app/panel/system/install-error.ts'

function setup(t) {
  mkdirSync(join(ROOT, '.build'), { recursive: true })
  const dir = mkdtempSync(join(ROOT, '.build', 'aurabot-v2-install-'))
  for (const [key, value] of Object.entries({ DSH_HOME: dir, AURABOT_DEV: '0' })) {
    const before = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (before === undefined) delete process.env[key]
      else process.env[key] = before
    })
  }
  t.after(() => cleanupDir(dir))
  const version = '2.0.0-beta.36'
  const commit = 'a'.repeat(40)
  const payload = 'abcdefgh'
  const sha256 = createHash('sha256').update(payload).digest('hex')
  const root = join(dir, 'profiles/desktop/node_modules/dsh-aurabot-qq')
  mkdirSync(join(root, 'dist'), { recursive: true })
  const write = (file, text) => writeFileSync(join(root, file), text)
  write('package.json', JSON.stringify({ name: 'dsh-aurabot-qq', version }))
  write('dist/client.js', 'stale')
  write('index.mjs', '')
  write('cordis.patch.yml', '')
  const profile = join(dir, 'profiles/desktop')
  const manifest = join(profile, 'package.json')
  writeFileSync(manifest, '{}')
  function apply(file, application = 'restart-required') {
    const spec = 'file:' + relative(profile, file).replaceAll('\\', '/')
    writeFileSync(manifest, JSON.stringify({ dependencies: { 'dsh-aurabot-qq': spec } }))
    return { application }
  }
  const clients = { rebuilt: t.mock.fn() }
  const manager = {
    listBundles: () => [
      { name: 'dsh-aurabot-qq', version, installed: true, availability: 'profile' },
    ],
    installBundle: t.mock.fn((file) => apply(file)),
  }
  const handlers = {}
  const settings = { proxyEnabled: false }
  const controls = {}
  const ctx = {
    get: (k) =>
      ({ pluginManager: manager, profileContext: { name: 'desktop' }, clientModules: clients })[k],
    on: (key, fn) => {
      controls[key] = fn
      return () => delete controls[key]
    },
  }
  const url =
    'https://github.com/aureth-labs/dsh-aurabot/releases/download/v' +
    version +
    '/aurabot-' +
    version +
    '.tgz'
  const listing = [
    {
      tag_name: 'v' + version,
      assets: [
        {
          name: 'aurabot-' + version + '.tgz',
          size: payload.length,
          digest: 'sha256:' + sha256,
          state: 'uploaded',
          browser_download_url: url,
        },
      ],
    },
  ]
  const fetcher = { download: () => new Response(payload) }
  t.mock.method(globalThis, 'fetch', async (address, init) =>
    address.startsWith('https://api.github.com/')
      ? Response.json(listing)
      : fetcher.download(init.signal),
  )
  const busy = registerV2Install({
    http: {
      route: (url, fn) => {
        handlers[url] = fn
      },
      readBody: async (req) => req.body,
    },
    ctx,
    owner: (r) => r.owner,
    getConfig: () => ({ github: settings }),
    busy: () => false,
    checkUpdate: async () => ({
      channel: 'development',
      ok: true,
      newer: true,
      latest: version,
      commit,
      sha256,
      size: 8,
      download: url,
    }),
  })
  const call = (route, body, owner = true) =>
    handlers['/panel/v2/' + route]({ owner, method: body ? 'POST' : 'GET', body })
  const start = (options = {}) =>
    call('install', { version, confirm: true, background: true, ...options })
  const poll = async (predicate) => {
    for (let i = 0; i < 200; i++) {
      const { task } = await call('install')
      if (predicate(task)) return task
      await delay(5)
    }
    assert.fail('更新状态超时 ' + JSON.stringify(await call('install')))
  }
  const finish = () => poll((t) => !t.busy)
  return {
    settings, dir, manager, controls, fetcher, call, start, poll, finish, commit, busy,
    root, write, clients, version, apply, profile,
  }
}

test('开发版多线路下载展示真实字节，禁止访客和旧任务取消，取消后没有缓存和安装', async (t) => {
  const { settings, dir, manager, fetcher, call, start, poll, finish, commit, busy } = setup(t)
  Object.assign(settings, { proxyEnabled: true, proxies: ['hk'] })
  const signals = []
  fetcher.download = (signal) =>
    new Response(
      new ReadableStream({
        start(controller) {
          signals.push(signal)
          controller.enqueue(Buffer.from('abcd'))
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
        },
      }),
    )
  const { task } = await start({ commit })
  const status = await poll((t) => t.received === 4)
  assert.equal(status.total, 8)
  assert.equal(status.cancellable, true)
  assert.equal(signals.length, 2)
  await assert.rejects(start(), /任务/)
  await assert.rejects(call('install', null, false), /所有者/)
  await assert.rejects(call('cancel', { id: task.id }, false), /所有者/)
  await assert.rejects(call('cancel', { id: 'stale' }), /结束/)
  await call('cancel', { id: task.id })
  assert.equal((await finish()).phase, 'cancelled')
  assert.ok(signals.every((s) => s.aborted))
  assert.equal(manager.installBundle.mock.callCount(), 0)
  assert.equal(existsSync(join(dir, 'cache', 'aurabot')), false)
  assert.equal(busy(), false)
  fetcher.download = () => new Response('abcdefgh')
  await start()
  assert.equal((await finish()).restart, true)
  assert.equal(manager.installBundle.mock.callCount(), 1)
})

test('下载重试期间取消立即停止，不会再发起安装', async (t) => {
  const { start, call, fetcher, finish, poll } = setup(t)
  fetcher.download = t.mock.fn(() => {
    throw Error('fetch failed')
  })
  const { task } = await start()
  await poll((t) => t.retry === 2)
  await call('cancel', { id: task.id })
  assert.equal((await finish()).phase, 'cancelled')
  assert.equal(fetcher.download.mock.callCount(), 1)
})

test('DSH 支持安全取消时沿用同一请求 ID，等待恢复结果后才解除互斥', async (t) => {
  const { manager, call, start, poll, finish, busy } = setup(t)
  let done, requestId, archive
  manager.installBundle = (file, opts) =>
    new Promise((resolve) => {
      done = resolve
      archive = file
      requestId = opts.requestId
    })
  manager.cancelInstall = async (id) => {
    assert.equal(id, requestId)
    assert.ok(busy())
    done({ application: 'cancelled' })
    return { status: 'cancelled' }
  }
  const { task } = await start()
  await poll((t) => t.phase === 'install' && t.cancellable)
  await call('cancel', { id: task.id })
  assert.equal((await finish()).phase, 'cancelled')
  assert.equal(existsSync(archive), false)
  assert.equal(busy(), false)
})

test('宿主正在应用或无取消能力时禁止打断，失败能定位安装日志并隐藏凭据', async (t) => {
  const { manager, controls, call, start, poll, finish } = setup(t)
  let done
  manager.installBundle = () =>
    new Promise((resolve) => {
      done = resolve
    })
  for (const supported of [false, true]) {
    if (supported) manager.cancelInstall = async () => assert.fail('不得调用取消')
    const { task } = await start()
    await poll((t) => t.phase === 'install')
    if (supported)
      controls['plugin-manager/install-state']({ requestId: task.id, phase: 'applying' })
    await assert.rejects(call('cancel', { id: task.id }), /无法取消/)
    done({
      application: 'failed',
      error: { code: 'operation-error', diagnostic: 'EPERM rename token=secret1234' },
      packageResult: { logPath: 'pnpm.log' },
    })
    const result = await finish()
    assert.equal(result.phase, 'failed')
    assert.match(result.message, /文件被占用/)
    assert.match(result.message, /EPERM/)
    assert.match(result.message, /pnpm.log/)
    assert.doesNotMatch(result.message, /secret1234/)
  }
  assert.match(
    installError({ packageResult: { kind: 'network', output: 'fetch failed' } }),
    /npm 源/,
  )
  assert.match(installError({ packageResult: { timedOut: true } }), /超时/)
})

test('同版重装按目标源码重编译并刷新宿主，失败保留可用前端，不通知宿主', async (t) => {
  const { root, write, clients, manager, call, version, apply } = setup(t)
  for (const dir of ['client', 'scripts']) mkdirSync(join(root, dir))
  for (const file of ['client-options.mjs', 'source-runtime.mjs', 'builtin-imports.mjs'])
    copyFileSync(join(ROOT, 'scripts', file), join(root, 'scripts', file))
  const install = () => call('install', { version, confirm: true })
  const read = () => readFileSync(join(root, 'dist/client.js'), 'utf8')
  manager.installBundle = (file) => apply(file, 'applied')
  write('client/index.ts', 'export default "fresh"')
  assert.equal((await install()).ok, true)
  assert.match(read(), /fresh/)
  assert.deepEqual(clients.rebuilt.mock.calls[0].arguments, ['dsh-aurabot-qq'])
  const valid = read()
  write('client/index.ts', 'export const =')
  const failed = await install()
  assert.equal(failed.ok, false)
  assert.match(failed.message, /前端重新编译失败/)
  assert.equal(read(), valid)
  assert.equal(clients.rebuilt.mock.callCount(), 1)
  manager.installBundle = (file) => apply(file)
  write('client/index.ts', 'export default "upgraded"')
  const restart = await install()
  assert.equal(restart.ok, true)
  assert.match(restart.message, /系统托盘/)
  assert.ok(restart.message.includes(version))
  assert.match(read(), /upgraded/)
  assert.equal(clients.rebuilt.mock.callCount(), 1)
})

test('同版重装复用校验过的下载内容，每次交给 DSH 新路径，只回收已替换的安装包', async (t) => {
  const { manager, call, version, apply, fetcher, clients } = setup(t)
  const files = []
  const install = () => call('install', { version, confirm: true })
  manager.installBundle = (file) => {
    files.push(file)
    assert.equal(readFileSync(file, 'utf8'), 'abcdefgh')
    return apply(file, 'applied')
  }
  assert.ok((await install()).ok)
  fetcher.download = () => assert.fail('已校验缓存不应重复下载')
  assert.ok((await install()).ok)
  assert.notEqual(files[0], files[1])
  assert.equal(existsSync(files[0]), false)
  assert.ok(existsSync(files[1]))
  manager.installBundle = (file) => {
    files.push(file)
    return { application: 'restart-required', changed: false }
  }
  const result = await install()
  assert.equal(result.ok, false)
  assert.match(result.message, /旧安装目录/)
  assert.ok(existsSync(files[1]))
  assert.equal(existsSync(files[2]), false)
  assert.equal(clients.rebuilt.mock.callCount(), 2)
})

test('DSH 更新了依赖记录但仍链接到旧目录时，不报成功也不删除正在引用的包', async (t) => {
  const { profile, root, manager, call, version, clients } = setup(t)
  const oldRoot = join(profile, 'old-install')
  renameSync(root, oldRoot)
  symlinkSync(oldRoot, root, 'junction')
  const result = await call('install', { version, confirm: true })
  assert.equal(result.ok, false)
  assert.match(result.message, /旧安装目录/)
  assert.ok(existsSync(manager.installBundle.mock.calls[0].arguments[0]))
  assert.equal(clients.rebuilt.mock.callCount(), 0)
})

test('宿主报告安装完成但磁盘上版本不符时不执行前端编译', async (t) => {
  const { root, write, clients, call, version } = setup(t)
  write('package.json', JSON.stringify({ name: 'dsh-aurabot-qq', version: '2.0.0-beta.31' }))
  mkdirSync(join(root, 'scripts'))
  write('scripts/source-runtime.mjs', 'throw Error("unexpected build")')
  const result = await call('install', { version, confirm: true })
  assert.equal(result.ok, false)
  assert.match(result.message, /安装结果与目标版本不符/)
  assert.equal(clients.rebuilt.mock.callCount(), 0)
})

test('概览检查更新使用不定进度，恢复安装任务时优先展示真实下载进度', () => {
  const { render } = loadPanel(['FrameworkUpdate'])
  const checkingSince = Date.now()
  const draw = (task, since = checkingSince) =>
    render('FrameworkUpdate', { update: { task }, checkingSince: since }).tree
  const bars = (tree) => findAll(tree, (el) => el.props.role === 'progressbar')
  const checking = draw(null)
  assert.equal(bars(checking).length, 1)
  assert.equal(bars(checking)[0].props['aria-label'], '正在检查更新')
  assert.equal(bars(checking)[0].props['aria-valuenow'], undefined)
  assert.equal(find(checking, (el) => el.type === 'button'), null)
  const active = draw({
    id: 'job', version: '2.0.0', phase: 'download', busy: true, cancellable: true,
    startedAt: checkingSince, received: 39, total: 100,
  })
  assert.equal(bars(active).length, 1)
  assert.equal(bars(active)[0].props['aria-valuenow'], 39)
  assert.ok(find(active, (el) => el.type === 'button' && !el.props.disabled))
  assert.equal(bars(draw(null, 0)).length, 0)
})
