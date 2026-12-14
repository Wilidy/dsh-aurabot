import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const isWin = process.platform === 'win32'
const isMac = process.platform === 'darwin'

function cleanPath(input) {
  if (!input || typeof input !== 'string') return ''
  return resolve(input.trim().replace(/^"(.*)"$/, '$1'))
}

function isFile(filePath) {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function looksLikeElectron(execPath) {
  const name = basename(execPath).toLowerCase()
  return name !== 'node' && name !== 'node.exe'
}

function runtimeEntry(execPath, source) {
  const resolved = cleanPath(execPath)
  if (!resolved || !isFile(resolved)) return null
  const real = (() => {
    try {
      return realpathSync(resolved)
    } catch {
      return resolved
    }
  })()
  const isElectron = looksLikeElectron(real)
  const env = isElectron ? { ELECTRON_RUN_AS_NODE: '1' } : {}
  return {
    nodeExec: real,
    isElectron,
    env,
    source,
  }
}

export function harnessAt(input) {
  if (!input) return
  const path = cleanPath(input)
  if (!path) return
  const roots =
    basename(path).toLowerCase() === 'bin.js'
      ? [dirname(dirname(path))]
      : [
          path,
          join(path, 'node_modules/@deepseek-ai/dsh'),
          join(path, 'dsh/node_modules/@deepseek-ai/dsh'),
          join(path, 'resources/app/node_modules/@deepseek-ai/dsh'),
          join(path, 'resources/dsh/node_modules/@deepseek-ai/dsh'),
          join(path, 'Contents/Resources/app/node_modules/@deepseek-ai/dsh'),
        ]
  for (const root of roots) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
      if (pkg.name !== '@deepseek-ai/dsh' || !pkg.bin?.dsh) continue
      const bin = realpathSync(join(root, pkg.bin.dsh))
      if (
        !statSync(bin).isFile() ||
        (basename(path).toLowerCase() === 'bin.js' && realpathSync(path) !== bin)
      )
        continue

      let harnessDir = dirname(dirname(bin))
      const norm = harnessDir.replace(/\\/g, '/')
      const nmIdx = norm.lastIndexOf('/node_modules/@deepseek-ai/dsh')
      if (nmIdx > 0) harnessDir = resolve(norm.slice(0, nmIdx))
      return { bin, version: pkg.version, harnessDir }
    } catch {}
  }
}

function desktopRuntimeCandidates(harnessDir) {
  const list = []
  const addDir = (dir) => {
    if (!dir) return
    const d = cleanPath(dir)
    if (!d) return
    if (isWin) {
      list.push(
        { path: join(d, 'node', 'node.exe'), source: 'harness-node' },
        { path: join(d, 'runtime', 'node', 'node.exe'), source: 'harness-node' },
        { path: join(d, 'resources', 'node', 'node.exe'), source: 'harness-node' },
        { path: join(d, 'bin', 'node.exe'), source: 'harness-node' },
        { path: join(d, 'DeepSeek Harness.exe'), source: 'harness-desktop' },
        { path: join(d, 'DeepSeekHarness.exe'), source: 'harness-desktop' },
        { path: join(d, 'dsh-desktop.exe'), source: 'harness-desktop' },
      )
    } else if (isMac) {
      list.push(
        { path: join(d, 'node', 'bin', 'node'), source: 'harness-node' },
        { path: join(d, 'runtime', 'node', 'bin', 'node'), source: 'harness-node' },
        { path: join(d, 'Contents', 'MacOS', 'DeepSeek Harness'), source: 'harness-desktop' },
        {
          path: join(d, 'DeepSeek Harness.app', 'Contents', 'MacOS', 'DeepSeek Harness'),
          source: 'harness-desktop',
        },
      )
    } else {
      list.push(
        { path: join(d, 'node', 'bin', 'node'), source: 'harness-node' },
        { path: join(d, 'runtime', 'node', 'bin', 'node'), source: 'harness-node' },
        { path: join(d, 'bin', 'node'), source: 'harness-node' },
        { path: join(d, 'deepseek-harness'), source: 'harness-desktop' },
        { path: join(d, 'dsh-desktop'), source: 'harness-desktop' },
      )
    }
  }

  if (harnessDir) {
    addDir(harnessDir)
    addDir(dirname(harnessDir))
    addDir(dirname(dirname(harnessDir)))
  }
  if (process.env.DSH_HOME) addDir(process.env.DSH_HOME)
  if (isWin) {
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local')
    const pf = process.env.ProgramFiles || 'C:/Program Files'
    addDir(join(local, 'Programs', 'DeepSeek Harness'))
    addDir(join(local, 'Programs', 'DeepSeekHarness'))
    addDir(join(local, 'Programs', 'dsh'))
    addDir(join(local, 'DeepSeek Harness'))
    addDir(join(pf, 'DeepSeek Harness'))
    addDir('D:/software_apps/DeepSeekharness')
    addDir('D:/software_apps/DeepSeekharness/dsh')
  } else if (isMac) {
    addDir('/Applications/DeepSeek Harness.app')
    addDir(join(homedir(), 'Applications', 'DeepSeek Harness.app'))
  } else {
    addDir('/opt/DeepSeek Harness')
    addDir('/opt/deepseek-harness')
    addDir(join(homedir(), '.local/share/deepseek-harness'))
  }
  return list
}

function resolveNodeForHarness(harnessDir, savedRuntime) {
  const explicitNode = process.env.DSH_NODE || process.env.DSH_ELECTRON
  if (explicitNode) {
    const entry = runtimeEntry(explicitNode, 'env')
    if (!entry) throw Error(`DSH_NODE / DSH_ELECTRON 指向的可执行文件不存在：${explicitNode}`)
    return entry
  }
  if (savedRuntime) {
    const entry = runtimeEntry(savedRuntime, 'cached')
    if (entry) return entry
  }
  for (const candidate of desktopRuntimeCandidates(harnessDir)) {
    const entry = runtimeEntry(candidate.path, candidate.source)
    if (entry) return entry
  }
  return {
    nodeExec: process.execPath,
    isElectron: false,
    env: {},
    source: 'host',
  }
}

export function probeNodeVersion(runtime) {
  if (!runtime?.nodeExec) return ''
  if (runtime.source === 'host' && runtime.nodeExec === process.execPath) return process.version
  try {
    const res = spawnSync(runtime.nodeExec, ['-v'], {
      env: { ...process.env, ...runtime.env },
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    })
    if (res.status === 0) return String(res.stdout || '').trim()
  } catch {}
  return ''
}

export function formatRuntimeLabel(runtime) {
  const ver = runtime.runtimeVersion || probeNodeVersion(runtime)
  const tag =
    runtime.source === 'host'
      ? '宿主机 Node（未检测到 Harness 内置 Node / 桌面端，可设 DSH_NODE 或运行 pnpm dev --configure）'
      : runtime.isElectron
        ? 'DeepSeek Harness 内置 Electron Node（ELECTRON_RUN_AS_NODE=1）'
        : 'DeepSeek Harness 内置 Node'
  return `${tag}${ver ? ` ${ver}` : ''} [${runtime.nodeExec}]`
}

function readCache(cachePath) {
  try {
    const raw = JSON.parse(readFileSync(cachePath, 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

export function harnessSettings() {
  const configDir =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local')
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  const cache = join(configDir, 'AuraBot', 'dev-harness.json')
  const cached = readCache(cache)
  const managedDir = cached.managedDir || join(configDir, 'AuraBot', 'dev-harness')
  return { cache, cached, managedDir }
}

export async function resolveHarnessRuntime({ configure = false, requireHarness = true } = {}) {
  const { cache, cached, managedDir } = harnessSettings()
  const saved = harnessAt(cached.bin)
  const explicit = process.env.DSH_BIN
  if (explicit && !configure) {
    if (!statSync(explicit, { throwIfNoEntry: false })?.isFile())
      throw Error('DSH_BIN 应指向 Harness 的 Node 入口文件')
    const resolvedBin = resolve(explicit)
    const parsed = harnessAt(resolvedBin) || {
      bin: resolvedBin,
      version: '',
      harnessDir: dirname(dirname(resolvedBin)),
    }
    const rt = resolveNodeForHarness(parsed.harnessDir, cached.runtime)
    return { ...parsed, ...rt }
  }
  const candidates = [process.cwd(), process.env.DSH_HOME]
  for (const entry of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
    try {
      candidates.push(realpathSync(join(entry, 'dsh')))
    } catch {}
    candidates.push(
      entry,
      join(entry, '../lib'),
      basename(entry) === '.bin' ? dirname(dirname(entry)) : undefined,
    )
  }
  if (process.platform === 'win32') {
    candidates.push(
      join(homedir(), 'AppData/Local/Programs'),
      join(homedir(), 'AppData/Local/Programs/DeepSeek Harness'),
      'D:/software_apps/DeepSeekharness/dsh',
      'D:/software_apps/DeepSeekharness',
    )
  }
  let found = harnessAt(explicit) || saved || harnessAt(managedDir) || candidates.map(harnessAt).find(Boolean)
  if (!configure) {
    if (found) {
      const rt = resolveNodeForHarness(found.harnessDir, cached.runtime)
      return { ...found, ...rt }
    }
    if (!requireHarness) {
      const rt = resolveNodeForHarness('', cached.runtime)
      return { bin: '', version: '', harnessDir: '', ...rt }
    }
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    if (!requireHarness) {
      const rt = resolveNodeForHarness(found?.harnessDir || '', cached.runtime)
      return {
        bin: found?.bin || '',
        version: found?.version || '',
        harnessDir: found?.harnessDir || '',
        ...rt,
      }
    }
    throw Error(
      '找不到可用的 Harness 安装。请设置 DSH_BIN 指向 @deepseek-ai/dsh/lib/bin.js，或在终端运行 pnpm dev --configure。',
    )
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  const lines = terminal[Symbol.asyncIterator]()
  try {
    while (true) {
      if (found) console.log(`检测到 DeepSeek Harness ${found.version}\n  ${found.bin}`)
      process.stdout.write(
        found
          ? '回车确认，或输入其他 Harness 安装路径：'
          : '请输入 DeepSeek Harness 安装目录或 lib/bin.js 的路径：',
      )
      const line = await lines.next()
      if (line.done) throw Error('已取消选择 Harness。')
      const input = line.value.trim()
      if (!input && found) {
        let rt = resolveNodeForHarness(found.harnessDir, cached.runtime)
        console.log(`当前 Node 运行时：${formatRuntimeLabel(rt)}`)
        process.stdout.write(
          '回车确认该运行时，或输入 DeepSeek Harness 内置 node / 桌面端可执行文件路径：',
        )
        const rtLine = await lines.next()
        let runtimePath = rt.source === 'host' ? '' : rt.nodeExec
        if (!rtLine.done && rtLine.value.trim()) {
          const chosen = runtimeEntry(rtLine.value.trim(), 'cached')
          if (chosen) {
            rt = chosen
            runtimePath = chosen.nodeExec
          } else {
            console.log('未找到该可执行文件，沿用自动检测到的运行时。')
          }
        }
        mkdirSync(dirname(cache), { recursive: true })
        writeFileSync(
          cache,
          JSON.stringify({ managedDir, bin: found.bin, ...(runtimePath ? { runtime: runtimePath } : {}) }) +
            '\n',
          'utf8',
        )
        return { ...found, ...rt }
      }
      found = harnessAt(input)
      if (!found) console.log('没有找到有效的 @deepseek-ai/dsh 包和启动文件，请重新输入。')
    }
  } finally {
    terminal.close()
  }
}

export async function resolveHarness(configure) {
  const resolved = await resolveHarnessRuntime({ configure, requireHarness: true })
  return resolved.bin
}
