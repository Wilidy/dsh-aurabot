import {
  existsSync,
  closeSync,
  openSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  watch,
} from 'node:fs'
import { spawn } from 'node:child_process'
import { join, dirname } from 'node:path'
import { storageRoot } from '../src/core/store/version-root.ts'
import { reloadLines } from '../src/core/support/log/dev-reload.ts'
import { importPreviousV2 } from '../src/core/store/import-version.ts'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const dataRoot = storageRoot()
importPreviousV2(dataRoot)
const DATA_DIR = existsSync(join(dataRoot, 'config/.layout-v2'))
  ? join(dataRoot, 'data/framework')
  : dataRoot
const PID_FILE = join(DATA_DIR, 'dev-build.pid')
const LOCK_FILE = join(DATA_DIR, 'dev-build.lock')
const OUT_FILE = join(ROOT, 'dist', 'client.js')

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function runningPids() {
  try {
    return readFileSync(PID_FILE, 'utf8').trim().split(/\s+/).map(Number).filter(Boolean)
  } catch {
    return []
  }
}

function lockHeldByOther() {
  try {
    const pid = Number(readFileSync(LOCK_FILE, 'utf8').trim())
    return pid > 0 && pid !== process.pid && alive(pid)
  } catch {
    return false
  }
}

function writePidFile(pids) {
  try {
    if (pids.length) writeFileSync(PID_FILE, pids.join(' '), 'utf8')
    else rmSync(PID_FILE, { force: true })
  } catch {}
}

mkdirSync(DATA_DIR, { recursive: true })

const existing = runningPids()
if (existing.length && existing.every(alive)) {
  console.log(`[dev] 后台编译已在运行 (pid ${existing.join(', ')})`)
  process.exit(0)
}

if (lockHeldByOther()) {
  console.log('[dev] 另一个实例正在启动后台编译，交给它')
  process.exit(0)
}

let lockFd
try {
  rmSync(LOCK_FILE, { force: true })
  lockFd = openSync(LOCK_FILE, 'wx')
  writeFileSync(lockFd, String(process.pid))
} catch {
  console.log('[dev] 抢锁失败，另一个实例已经在起了')
  process.exit(0)
}

function releaseLock() {
  try {
    closeSync(lockFd)
  } catch {}
  try {
    rmSync(LOCK_FILE, { force: true })
  } catch {}
}

rmSync(PID_FILE, { force: true })

let watchClient
try {
  ;({ watchClient } = await import('./bundle-client.mjs'))
} catch (error) {
  releaseLock()
  console.error('[dev] 前端打包器加载失败：' + error.message)
  process.exit(1)
}

let context
try {
  context = await watchClient(OUT_FILE, (files, duration) => {
    if (!files) return console.log('[dev] 前端首次构建完成')
    console.log(reloadLines(`前端重新打包 (${duration} ms)`, files.length ? files : ['dist/client.js']))
  })
} catch (error) {
  releaseLock()
  console.error('[dev] 前端 watch 没起来：' + error.message)
  process.exit(1)
}

writePidFile([process.pid])
process.once('exit', () => {
  if (runningPids().includes(process.pid)) writePidFile([])
})
releaseLock()
console.log('[dev] 已启动后台编译：src/packages -> lib（tsc）、client -> dist（esbuild）')

let building = false
const pending = new Set()
const queued = new Set()
let rebuildTimer = null
function schedule() {
  clearTimeout(rebuildTimer)
  rebuildTimer = setTimeout(() => {

    console.log(reloadLines('后端源码变更', [...pending]))
    for (const file of pending) queued.add(file)
    pending.clear()
    rebuild()
  }, 100)
  rebuildTimer.unref?.()
}
function rebuild() {
  if (building || !queued.size) return
  const paths = [...queued]
  queued.clear()
  building = true
  const began = Date.now()
  const proc = spawn(
    process.execPath,
    [join(ROOT, 'scripts', 'compile-dev.mjs')],
    { cwd: ROOT, stdio: 'inherit', windowsHide: true },
  )
  proc.on('error', (error) => console.error('[dev] 后端编译器启动失败：' + error.message))
  proc.once('close', (code) => {
    building = false
    if (code !== 0) console.error(reloadLines('后端编译失败', paths, { failed: true }))
    else console.log(reloadLines(`后端编译完成 (${Date.now() - began} ms)`, paths))
    rebuild()
  })
}
const backendWatchers = []
for (const dir of ['src', 'packages']) {
  try {
    const w = watch(join(ROOT, dir), { recursive: true }, (_event, file) => {
      if (!file || !file.endsWith('.ts') || file.endsWith('.d.ts')) return
      if (file.split(/[\\/]/).some((part) => part === '.aurabot-cache' || part === 'node_modules')) return
      if (dir === 'packages' && /^[^\\/]+[\\/][^\\/]+[\\/]web[\\/]/.test(file)) return
      pending.add(join(dir, file))
      schedule()
    })
    w.on?.('error', (error) => console.error('[dev] 后端监听出错：' + error.message))
    backendWatchers.push(w)
  } catch (error) {
    console.error(`[dev] 监听 ${dir} 失败：${error.message}`)
  }
}

const parentPid = process.ppid
const parentCheck = setInterval(() => {
  if (!alive(parentPid)) void stop()
}, 3000)
parentCheck.unref()

async function stop() {
  clearInterval(parentCheck)
  for (const w of backendWatchers) {
    try {
      w.close()
    } catch {}
  }
  clearTimeout(rebuildTimer)
  try {
    await context.dispose()
  } catch {}
  process.exit(0)
}

process.on('SIGINT', stop)
process.on('SIGTERM', stop)
