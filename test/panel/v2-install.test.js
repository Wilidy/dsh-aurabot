import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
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
import { find, findAll, loadPanel, text } from '../helpers/panel-render.js'
import { registerV2Install } from '../../packages/app/panel/system/v2-install.ts'
import { runningInstallation } from '../../packages/app/panel/system/v1-rollback.ts'
import { installError } from '../../packages/app/panel/system/install-error.ts'

function setup(t, version = '2.0.0-beta.36', currentVersion = version) {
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
  const commit = 'a'.repeat(40)
  const payload = 'abcdefgh'
  const sha256 = createHash('sha256').update(payload).digest('hex')
  const root = join(dir, 'profiles/desktop/node_modules/dsh-aurabot-qq')
  mkdirSync(join(root, 'dist'), { recursive: true })
  const write = (file, text) => writeFileSync(join(root, file), text)
  write('package.json', JSON.stringify({ name: 'dsh-aurabot-qq', version }))
  write('dist/client.js', 'stale')
  mkdirSync(join(root, 'lib/packages/app'), { recursive: true })
  write('lib/packages/app/index.js', 'export {}')
  write('index.mjs', 'export {}')
  write('cordis.patch.yml', '[]')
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
    address.includes('https://api.github.com/') || address.endsWith('/v2/releases.json')
      ? Response.json(listing)
      : fetcher.download(init.signal),
  )
  const busy = registerV2Install({
    currentVersion,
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
    root, write, clients, version, apply, profile, ctx,
  }
}

test('开发模式要求源码升级，生产预览走安装流程并提示重启加载配置档', async t => {
  const { start, finish, manager } = setup(t)
  const before = process.env.AURABOT_SOURCE_PREVIEW
  t.after(() => {
    if (before === undefined) delete process.env.AURABOT_SOURCE_PREVIEW
    else process.env.AURABOT_SOURCE_PREVIEW = before
  })
  process.env.AURABOT_DEV = '1'
  await assert.rejects(start(), /pnpm run upgrade/)
  assert.equal(manager.installBundle.mock.callCount(), 0)
  process.env.AURABOT_DEV = '0'
  process.env.AURABOT_SOURCE_PREVIEW = '1'
  await start()
  const task = await finish()
  assert.equal(manager.installBundle.mock.callCount(), 1)
  assert.equal(task.phase, 'done')
  assert.equal(task.restart, true)
  assert.match(task.message, /pnpm start/)
})

test('开发版多线路下载展示真实字节，禁止访客和旧任务取消，取消后没有缓存和安装', async (t) => {
  const { settings, dir, manager, fetcher, call, start, poll, finish, commit, busy } = setup(t)
  Object.assign(settings, { proxyEnabled: true, proxies: ['hk', 'edgeone'] })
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
    done = undefined
    if (supported) manager.cancelInstall = async () => assert.fail('不得调用取消')
    const { task } = await start()
    await poll((t) => t.phase === 'install' && typeof done === 'function')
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
  assert.match(installError({ error: { diagnostic: 'ERR_OSSL_ENTROPY_SOURCE_STRENGTH_TOO_WEAK' } }), /预编译/)
})

test('同版重装直接使用发行包前端，缺少有效文件时不通知宿主', async (t) => {
  const { root, write, clients, manager, call, version, apply } = setup(t)
  mkdirSync(join(root, 'scripts'))
  write('scripts/source-runtime.mjs', 'throw Error("不应重新编译")')
  const install = () => call('install', { version, confirm: true })
  const read = () => readFileSync(join(root, 'dist/client.js'), 'utf8')
  manager.installBundle = (file) => apply(file, 'applied')
  write('dist/client.js', 'fresh')
  assert.equal((await install()).ok, true)
  assert.equal(read(), 'fresh')
  assert.deepEqual(clients.rebuilt.mock.calls[0].arguments, ['dsh-aurabot-qq'])
  write('dist/client.js', '')
  const failed = await install()
  assert.equal(failed.ok, false)
  assert.match(failed.message, /dist\/client.js/)
  assert.equal(clients.rebuilt.mock.callCount(), 1)
  manager.installBundle = (file) => apply(file)
  write('dist/client.js', 'upgraded')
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

test('同版本安装不能只看宿主 applied，旧后台提示重启，重连核对安装标识和提交', async (t) => {
  const { manager, apply, start, finish, ctx, root, write, commit, version, call, busy } = setup(t)
  mkdirSync(join(root, 'lib/packages/app'), { recursive: true })
  write('lib/packages/app/index.js', 'export {}')
  write('lib/revision.txt', commit)
  manager.installBundle = (file) => apply(file, 'applied')
  await start()
  const task = await finish()
  assert.equal(task.restart, false)
  assert.equal(task.pendingReload, true)
  assert.equal(busy(), false)
  assert.match(task.message, /尚未确认后台/)
  assert.match(task.message, /aaaaaaaa/)
  assert.equal((await call('install')).active, undefined)
  const active = runningInstallation(ctx, root)
  assert.deepEqual(active, { id: task.id, version, commit })
  assert.equal(runningInstallation(ctx, ROOT), undefined)
  const { panelTest } = loadPanel(['reconnectedInstall'])
  const check = panelTest.reconnectedInstall
  assert.equal(check(task, active).phase, 'done')
  assert.equal(check(task, { ...active, runtimeVersion: '2.0.0-beta.48' }).phase, 'failed')
  assert.equal(check(task, { ...active, booting: true }).phase, 'reload')
  const broken = check(task, { ...active, sdkError: 'BV 号解析' })
  assert.equal(broken.phase, 'failed')
  assert.equal(broken.restart, true)
  assert.match(broken.message, /BV 号解析.*公共接口.*重启/)
  for (const patch of [{ id: 'old' }, { version: '2.0.0' }, { commit: '' }])
    assert.equal(check(task, { ...active, ...patch }).phase, 'failed')
  assert.equal(check(task, null).phase, 'failed')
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

test('桌面配置档拥有热重载服务时，核验通过后重新加载，明确要求重启时保留原因', async (t) => {
  const { manager, ctx, apply, start, finish } = setup(t)
  const reconcileProfile = t.mock.fn(() => ({ pending: [] }))
  const get = ctx.get
  ctx.get = (key) => key === 'hmr' ? { runExclusive: (fn) => fn(), reconcileProfile } : get(key)
  manager.installBundle = async (file) => ({ ...apply(file), restartReason: 'no-hmr' })
  await start()
  assert.equal((await finish()).pendingReload, true)
  assert.deepEqual(reconcileProfile.mock.calls[0].arguments, [['aurabot']])
  manager.installBundle = async (file) => ({ ...apply(file), restartReason: 'module-comparison' })
  await start()
  const task = await finish()
  assert.equal(task.restart, true)
  assert.match(task.message, /module-comparison/)
  assert.equal(reconcileProfile.mock.callCount(), 1)
})

test('安装失败展示镜像下载入口，进度和取消界面复用', () => {
  const { render } = loadPanel(['FrameworkUpdate'])
  const manualUrl = 'https://hk.gh-proxy.com/https://github.com/example/repo/releases/download/v1.3.4/aurabot-1.3.4.tgz'
  const task = { phase: 'failed', manualUrl, message: '安装结果与目标版本不符' }
  const { tree } = render('FrameworkUpdate', { update: { task } })
  assert.equal(find(tree, (n) => n.type === 'a').props.href, manualUrl)
  assert.ok(find(tree, (n) => n.props.role === 'alert'))
})

test('概览忽略当前提交，刷新后仍隐藏，手动检查或新提交时恢复', async () => {
  const st = { sourceCheckout: true, version: '2.0.0-beta.47' }
  const renderUpdate = async (commit, ignored) => {
    const ui = loadPanel(['useUpdateNotes'])
    ui.env.AbortController = AbortController
    ui.env.fetch = async () => Response.json({
      ok: true, newer: true, channel: 'source', latest: '2.0.0-beta.48', commit,
    })
    if (ignored) ui.store.set('aurabot.ignoredUpdate', ignored)
    const draw = (visible = true) => {
      ui.React.reset()
      ui.React.beginRender()
      return ui.panelTest.useUpdateNotes({ st, toast() {} }, visible)
    }
    assert.equal(draw(false), null, '普通概览页预先检查更新，详情内容仍保持隐藏')
    ui.React.commit()
    await delay(0)
    return { draw, store: ui.store }
  }
  const button = (node, name) => find(node, n => n.props.onClick && text(n) === name)
  const first = await renderUpdate('aaa')
  button(first.draw(), '忽略此版本').props.onClick()
  assert.ok(!button(first.draw(), '忽略此版本'))
  const key = first.store.get('aurabot.ignoredUpdate')
  assert.ok(key)
  const again = await renderUpdate('aaa', key)
  const hidden = again.draw()
  assert.ok(!button(hidden, '忽略此版本'))
  await button(hidden, '检查更新').props.onClick()
  assert.ok(button(again.draw(), '忽略此版本'))
  assert.ok(button((await renderUpdate('bbb', key)).draw(), '忽略此版本'))
})

for (const current of ['2.0.0-canvas.1', '2.0.0-canvas.2', '2.0.0-dive.1']) {
  test('预览版拒绝非规范版本，支持重装或回退，当前 ' + current, async t => {
    const { start, finish, manager, commit, version } = setup(t, '2.0.0-canvas.1', current)
    await assert.rejects(start({ version: '2.0.0-beta.067' }), /通道/)
    await assert.rejects(start({ version: '2.0.0-dive.01', commit }), /通道/)
    await assert.rejects(start({ version: '2.0.0-canvas.01', commit }), /通道/)
    assert.equal(manager.installBundle.mock.callCount(), 0)
    await start()
    const task = await finish()
    assert.equal(task.phase, 'done', task.message)
    assert.equal(task.version, version)
    assert.equal(manager.installBundle.mock.callCount(), 1)
  })
}

test('Beta 经开发版提交复核后可升级 Canvas，手动安装也需真实发行包', async t => {
  const { start, finish, manager, commit, write } = setup(t, '2.0.0-canvas.6', '2.0.0-beta.67')
  write('lib/revision.txt', commit)
  await start({ version: '2.0.0-canvas.7', commit })
  assert.equal((await finish()).phase, 'failed')
  await start({ version: '2.0.0-canvas.7' })
  assert.equal((await finish()).phase, 'failed')
  assert.equal(manager.installBundle.mock.callCount(), 0)
  await start({ commit })
  const task = await finish()
  assert.equal(task.phase, 'done', task.message)
  assert.equal(manager.installBundle.mock.callCount(), 1)
})
