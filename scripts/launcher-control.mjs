import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { storageRoot } from '../src/core/store/version-root.ts'
import { acquireInstance } from '../src/core/runtime/instance.ts'

const controlFile = () => join(dirname(storageRoot()), '.v2-launcher.control')

function read(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
}

export function listenForStop(stop) {
  const file = controlFile()
  const id = randomUUID()
  const request = file + '.' + id
  writeFileSync(file, id, { mode: 0o600 })
  const close = () => {
    clearInterval(timer)
    process.off('exit', close)
    if (read(file) === id) unlinkSync(file)
    if (read(request) === id) unlinkSync(request)
  }
  const timer = setInterval(() => {
    if (read(request) !== id) return
    close()
    stop()
  }, 250).unref()
  process.once('exit', close)
  return close
}

function running() {
  try {
    acquireInstance('launcher')()
    return false
  } catch (error) {
    if (error.cause?.errcode === 5 || error.cause?.errcode === 6) return true
    throw error
  }
}

export async function requestStop() {
  if (!running()) return false
  const file = controlFile()
  const id = read(file)
  if (!id || !/^[a-f0-9-]{36}$/.test(id))
    throw Error('当前启动器不支持停止命令，请先在原终端按 Ctrl+C。')
  const request = file + '.' + id
  try {
    writeFileSync(request, id, { mode: 0o600, flag: 'wx' })
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
  }
  for (let i = 0; i < 100; i++) {
    await delay(100)
    const current = read(file)
    if (!running() || (current && current !== id)) return true
  }
  throw Error('启动器未确认退出，请检查原终端。')
}
