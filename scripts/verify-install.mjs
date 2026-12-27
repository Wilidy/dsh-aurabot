import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createFakeDsh } from '../test/helpers/fake-dsh.js'
import { resolveHarnessRuntime } from './resolve-harness.mjs'

const input = process.argv[2]
assert.ok(input, '请提供 github: 仓库地址、HTTPS 安装地址或本地 .tgz 安装包')
const spec = /^(github:|https:\/\/)/.test(input) ? input : resolve(input)
const expectedKind = process.argv[3]
assert.ok(!expectedKind || ['source', 'release'].includes(expectedKind))
const expected = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const runtime = await resolveHarnessRuntime()
const harness = createRequire(runtime.bin)
const load = (name) => import(pathToFileURL(harness.resolve('@deepseek-ai/' + name)))
const home = mkdtempSync(join(tmpdir(), 'aurabot-install-'))
const dir = join(home, 'profiles', 'desktop')
process.env.DSH_HOME = home
process.env.AURABOT_DATA_DIR = join(home, 'plugins-data', 'aurabot')
delete process.env.AURABOT_DEV

async function install() {
  const { Context } = await load('cordis')
  const { PluginManager } = await load('dsh-plugin-manager')
  const ctx = new Context()
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'aurabot-verify', private: true }))
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'allowBuilds:\n  protobufjs: false\n')
  ctx.provide('loader', {})
  ctx.provide('profileContext', {
    name: 'desktop',
    dir,
    cwd: dir,
    home,
    patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: harness.resolve('@deepseek-ai/dsh/package.json'),
    startedBundles: [],
    overlays: [],
    overlayPaths: [],
  })
  const fiber = ctx.plugin(PluginManager, {
    registry: 'https://registry.npmjs.org',
    fallbackRegistries: [],
    githubConnectionTimeoutMs: 30000,
  })
  try {
    await fiber
    const result = await ctx.get('pluginManager').installBundle(spec)
    assert.ok(['applied', 'restart-required'].includes(result.application),
      JSON.stringify(result.error) + ' ' + (result.packageResult?.output || '').slice(-1200))
    assert.equal(result.bundle, expected.name)
    assert.equal(result.version, expected.version)
    console.log('Harness', runtime.version, spec, result.version, result.application)
    const root = join(dir, 'node_modules', expected.name)
    const kind = existsSync(join(root, 'lib/packages/app/index.js')) ? 'release' : 'source'
    if (expectedKind) assert.equal(kind, expectedKind, '安装内容与预期包类型不符')
    assert.doesNotMatch(readFileSync(join(root, 'cordis.patch.yml'), 'utf8'), /dev\.mjs|id: aurabot-dev/)
    if (kind === 'source') {
      for (const file of ['packages/app/index.ts', 'scripts/source-runtime.mjs', 'client/index.ts'])
        assert.ok(existsSync(join(root, file)), '源码包缺少 ' + file)
    } else {
      assert.ok(existsSync(join(root, 'lib/packages/modules/browser/puppeteer.mjs')))
      const installer = join(root, 'lib/packages/app/panel/system/v1-rollback.js')
      const { rollbackV1 } = await import(pathToFileURL(installer))
      const phases = []
      const before = realpathSync.native(root)
      const browser = join(root, 'lib/packages/modules/browser/driver.js')
      const pristine = readFileSync(browser)
      const client = join(root, 'dist/client.js')
      const bundle = readFileSync(client)
      const legacy = await import(pathToFileURL(join(root, 'scripts/source-runtime.mjs')))
      assert.equal(await legacy.buildClient({ force: true }), false, '旧更新器不应重编译发行包')
      assert.deepEqual(readFileSync(client), bundle)
      const archive = join(home, 'aurabot.tgz')
      if (/^https:\/\//.test(spec)) {
        const response = await fetch(spec, { signal: AbortSignal.timeout(90000) })
        assert.ok(response.ok)
        writeFileSync(archive, Buffer.from(await response.arrayBuffer()))
      }
      writeFileSync(client + '.stale', 'stale')
      renameSync(client + '.stale', client)
      writeFileSync(browser + '.stale', 'stale')
      renameSync(browser + '.stale', browser)
      await rollbackV1(
        ctx,
        {},
        ({ phase }) => phase && phases.push(phase),
        async () => ({ file: existsSync(archive) ? archive : spec, version: expected.version }),
        expected.version,
      )
      const after = realpathSync.native(root)
      assert.deepEqual(readFileSync(browser), pristine, '同版重装未还原浏览器驱动')
      assert.ok(!phases.includes('build'))
      assert.deepEqual(readFileSync(client), bundle, '同版重装未还原预编译控制台')
      console.log('Browser driver restored', before !== after ? 'new root' : 'in place')
      assert.ok(!existsSync(join(root, 'dist/client.js.inputs.json')))
      const driver = await import(pathToFileURL(join(after, 'lib/packages/modules/browser/puppeteer.mjs')))
      assert.equal(typeof driver.launch, 'function')
      console.log('Reinstalled', expected.version, phases.join(' → '))
    }
  } finally {
    await fiber.dispose()
  }
}

async function activate() {
  const profile = createRequire(join(dir, 'package.json'))
  const entry = profile.resolve(expected.name)
  const actualRoot = realpathSync.native(join(dir, 'node_modules', expected.name))
  assert.equal(realpathSync.native(entry), join(actualRoot, expected.main))
  const installed = createRequire(entry)
  if (process.env.EXPECTED_AURABOT_COMMIT) {
    const root = join(profile.resolve(expected.name + '/package.json'), '..')
    const file = existsSync(join(root, 'lib/packages/app/index.js')) ? 'lib/revision.txt' : 'src/core/runtime/revision.txt'
    const revision = readFileSync(join(root, file), 'utf8').trim()
    assert.equal(revision, process.env.EXPECTED_AURABOT_COMMIT)
    console.log('Installed commit', revision)
  }
  assert.equal(installed('cordis/package.json').version, expected.dependencies.cordis)
  const host = await import(pathToFileURL(entry))
  assert.ok(!host.inject.includes('timer'), '新版 DSH 不再提供 timer，入口将一直等待注入')
  const client = profile.resolve(expected.name + '/client')
  assert.match(readFileSync(client, 'utf8'), /window\.__ModuleLoader__\.load\(/)
  const { Context } = await load('cordis')
  const { WebServer } = await load('dsh-host-webserver')
  const ctx = new Context()
  const authorization = 'Bearer ' + randomUUID()
  let webAuthorized = false
  ctx.on('webserver/authorize', (request) => {
    if (request.socket?.remoteAddress !== '127.0.0.1' || request.method !== 'GET'
      || !(request.url.pathname.startsWith('/aurabot/api/panel/') || request.url.pathname === '/aurabot/api/models'))
      return { kind: 'deny', status: 403 }
    if (request.headers.authorization !== authorization) return { kind: 'deny', status: 401 }
    webAuthorized = true
    return { kind: 'allow', peer: { signal: request.signal, principal: { kind: 'owner' } } }
  })
  const server = ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  const fake = createFakeDsh({ brain: async () => assert.fail('启动检查不应调用模型') })
  try {
    await server
    fake.ctx.webServer = ctx.get('webServer')
    fake.ctx.provide('connection', {
      admit(request) {
        if (webAuthorized || request.headers.authorization !== authorization) return { rejection: 401 }
        return { peer: { principal: { kind: 'owner' } } }
      },
    })
    const listModels = fake.ctx.llm.listModels
    fake.ctx.llm.listModels = async () => []
    const origin = fake.ctx.webServer.getOrigin()
    const app = host.apply(fake.ctx)
    await app.ready
    const rows = app.modules.status()
    assert.deepEqual(rows.filter((m) => m.error).map((m) => [m.id, m.error]), [])
    for (const id of ['voice', 'database-sqlite', 'database', 'memory'])
      assert.equal(rows.find((m) => m.id === id)?.running, 'builtin', id)
    for (const path of ['/panel/bootstrap', '/panel/state', '/panel/config', '/panel/console-addresses', '/models', '/models?refresh=1']) {
      const response = await fetch(origin + '/aurabot/api' + path, {
        headers: { authorization },
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      })
      assert.equal(response.status, 200, path)
      const data = await response.json()
      if (path === '/panel/console-addresses') assert.equal(data.canEditPermissions, true, path)
      else assert.equal(data.ok, true, path)
      if (path === '/panel/bootstrap') assert.equal(data.version, expected.version)
      if (path === '/models') {
        assert.deepEqual(data.list, [])
        assert.match(data.issue, /暂无可用模型/)
        fake.ctx.llm.listModels = listModels
      }
      if (path === '/models?refresh=1') {
        assert.ok(data.list.length)
        assert.equal(data.issue, undefined)
      }
      console.log(path, response.status)
    }
    console.log(rows.length, '个模块，启动错误 0')
  } finally {
    try {
      await fake.dispose()
    } finally {
      await server.dispose()
    }
  }
}

try {
  await install()
  await activate()
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 3 })
}
