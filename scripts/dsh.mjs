import { safeLaunch } from '../src/core/runtime/safe-mode.ts'
import { launchMode } from './launch-mode.mjs'
import { listenForStop } from './launcher-control.mjs'
import { formatRuntimeLabel, resolveHarnessRuntime } from './resolve-harness.mjs'
import { availablePort, launcherNetwork } from './console-network.mjs'
import { spawn, spawnSync } from 'node:child_process'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'
import { colorReloadLine, shouldDisplayReloadLine } from '../src/core/support/log/dev-reload.ts'
import { join } from 'node:path'
import { AFFECT_FILE, MERGE_FILE } from './client-options.mjs'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const { checkout, development, AURABOT_DEV } = launchMode(process.argv.slice(2))
const safe = safeLaunch(process.argv.slice(3))
const network = launcherNetwork(process.env)

const repository =
  development &&
  process.argv.find((arg) => arg.startsWith('--plugin-repo='))?.slice('--plugin-repo='.length)
const env = {
  ...process.env,
  AURABOT_SAFE_MODE: safe ? '1' : '0',
  AURABOT_DEV,
  AURABOT_SOURCE_PREVIEW: checkout && !development ? '1' : '0',
  AURABOT_DEV_REPOSITORY: repository || '',
  AURABOT_DEV_PLUGINS: development ? join(import.meta.dirname, '..', 'plugins') : '',
}

const children = []
const logDir = join(import.meta.dirname, '..', 'data')
if (checkout) mkdirSync(logDir, { recursive: true })
const logFile = (name) => createWriteStream(join(logDir, name), { flags: 'a', mode: 0o600 })
const outLog = checkout ? logFile('dev.out.log') : null
const errLog = checkout ? logFile('dev.err.log') : null

function forwardStream(source, output, file) {
  const color = process.env.FORCE_COLOR
  const useColor = color != null
    ? color !== '0' && color !== 'false'
    : output.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb'
  if (checkout) {
    createInterface({ input: source, crlfDelay: Infinity }).on('line', (line) => {
      file?.write(line + '\n')
      if (!shouldDisplayReloadLine(line)) return
      output.write((useColor ? colorReloadLine(line) : line) + '\n')
    })
  } else {
    if (file) source.pipe(file, { end: false })
    source.pipe(output, { end: false })
  }
}

function forward(child) {
  forwardStream(child.stdout, process.stdout, outLog)
  forwardStream(child.stderr, process.stderr, errLog)
  children.push(child)
}

process.once('beforeExit', () => {
  outLog?.end()
  errLog?.end()
})

async function hostArgs(bin) {
  const args = [bin, '--profile', 'web']
  if (!checkout) return args
  args.unshift('--import', new URL('./builtin-resolution.mjs', import.meta.url).href)
  const root = join(import.meta.dirname, '..')
  const client = join(root, 'dist', 'client.js')
  if (!existsSync(client) || [AFFECT_FILE, MERGE_FILE].some(file => !existsSync(join(root, 'dist', file)))) {
    const { bundleClient } = await import('./bundle-client.mjs')
    await bundleClient(client)
  }
  const harness = createRequire(bin)
  const { loadProfileDirectory, resolveProfileDir } = await import(
    pathToFileURL(harness.resolve('@deepseek-ai/dsh-app-boot')).href
  )
  const web = resolveProfileDir('web')
  const profile = existsSync(join(web, 'package.json'))
    ? loadProfileDirectory('dsh', web, harness.resolve('@deepseek-ai/dsh/package.json'), {
        userLayer: false,
      })
    : undefined
  const installed = profile?.layers.find((layer) => layer.packageName === 'dsh-aurabot-qq')
  const base = pathToFileURL(root + '/').href
  const patches = [
    { id: 'hmr', disabled: false, config: { base, root: ['src', 'packages', 'dev.mjs'] } },
  ]
  if (!installed) args.push('--patch', join(root, 'cordis.patch.yml'))
  else if (readFileSync(join(installed.packageDir, 'cordis.patch.yml'), 'utf8').includes('id: aurabot-dev'))
    patches.push({ id: 'aurabot-dev', disabled: true })
  patches.push(
    { id: 'aurabot', disabled: true },
    { insert: [{ id: 'aurabot-checkout', name: new URL('dev.mjs', base).href }] },
  )
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-hmr-'))
  const patch = join(dir, 'hmr.yml')
  writeFileSync(patch, JSON.stringify(patches))
  args.push('--patch', patch)
  process.once('exit', () => {
    try {
      unlinkSync(patch)
      rmdirSync(dir)
    } catch {}
  })
  return args
}
let compiler
async function startConsole(runtime, args, firstPort, lastPort) {
  let port
  try {
    port = await availablePort(network.host, firstPort, lastPort)
  } catch (error) {
    if (
      firstPort >= network.preferredPort &&
      network.portStart < network.preferredPort &&
      lastPort === network.portEnd &&
      error.message === '配置范围内的控制台端口均被占用'
    )
      return startConsole(runtime, args, network.portStart, network.preferredPort - 1)
    throw error
  }
  const runEnv = { ...env, ...runtime.env, AURABOT_DSH_NODE_ACTIVE: '1' }
  if (checkout && !compiler) {
    compiler = spawn(runtime.nodeExec, [join(import.meta.dirname, 'dev.mjs')], {
      stdio: ['inherit', 'pipe', 'pipe'],
      env: runEnv,
    })
    forward(compiler)
    compiler.once('exit', (code) => {
      if (code && process.exitCode == null) {
        console.error('[dev] 编译监听器退出，退出码 ' + code)
        process.exitCode = code
        stop()
      }
    })
  }
  const child = spawn(
    runtime.nodeExec,
    [
      ...args,
      '--no-open',
      ...(process.env.DSH_HOST ? ['--host', network.host] : []),
      '--port',
      String(port),
    ],
    { stdio: ['inherit', 'pipe', 'pipe'], env: { ...runEnv, AURABOT_CONSOLE_PORT: String(port) } },
  )
  forward(child)
  let conflict = false
  for (const source of [child.stdout, child.stderr]) {
    let tail = ''
    source.on('data', (chunk) => {
      const message = tail + chunk.toString()
      if (message.includes('EADDRINUSE') && message.includes(String(port))) conflict = true
      tail = message.slice(-256)
    })
  }
  const label = development ? '开发' : checkout ? '生产（本地源码热编译）' : '生产'
  const status = `[dsh] ${label}模式，监听 ${process.env.DSH_HOST || 'DSH 配置地址'}，端口 ${port || '自动分配'}`
  console.log(status)
  outLog?.write(status + '\n')
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  if (code && conflict && port && port <= lastPort)
    return startConsole(runtime, args, port + 1, lastPort)
  return code ?? 0
}

const stop = () => {
  children.forEach((c) => {
    if (c.exitCode !== null) return
    if (process.platform === 'win32' && c.pid) {
      try {
        spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 3000,
        })
        return
      } catch {}
    }
    try {
      c.kill()
    } catch {}
  })
}
process.on('SIGBREAK', () => {
  stop()
  process.exit(0)
})
process.on('SIGINT', () => {
  stop()
  process.exit(0)
})
process.on('SIGTERM', () => {
  stop()
  process.exit(0)
})

let closeControl
let releaseLauncher
try {
  const { reserveLauncher } = await import('../src/core/runtime/instance.ts')
  if (repository) {
    const { repositoryModules } = await import('../src/core/module/dev-repositories.ts')
    const modules = repositoryModules(repository)
    if (!modules) throw Error('插件仓库下未找到 data/modules 或 modules 目录：' + repository)
    console.log('[dev] 主框架 ' + process.cwd() + '\n[dev] 社区插件源码 ' + modules)
  }
  releaseLauncher = reserveLauncher()
  if (safe) console.log('[dsh] 本次以安全模式启动，仅载入内置插件。下次正常启动时恢复原有配置。')
  closeControl = listenForStop(() => {
    stop()
    process.exit(0)
  })
  const runtime = await resolveHarnessRuntime({
    configure: process.argv.includes('--configure'),
    requireHarness: true,
  })
  const rtInfo = `[dsh] Harness ${runtime.version || runtime.bin} · 运行时：${formatRuntimeLabel(runtime)}`
  console.log(rtInfo)
  outLog?.write(rtInfo + '\n')
  const result = await startConsole(
    runtime,
    await hostArgs(runtime.bin),
    network.preferredPort,
    network.portEnd,
  )
  process.exitCode ??= result
} catch (error) {
  console.error('[dsh]', error.message)
  errLog?.write('[dsh] ' + error.message + '\n')
  process.exitCode = 1
} finally {
  stop()
  closeControl?.()
  releaseLauncher?.()
}
