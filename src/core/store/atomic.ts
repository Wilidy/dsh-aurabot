import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'

export function sleepSync(ms: number) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {}
}

export function retryFileBusy<T>(operation: () => T): T {
  for (let delay = 5; ; delay *= 2) {
    try {
      return operation()
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        delay > 80 ||
        !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)
      ) throw error
      sleepSync(delay)
    }
  }
}

export function writeAtomicText(file: string, text: string, { flush = false, mode = 0o666 } = {}) {
  const temp = file + '.tmp-' + randomUUID()
  const fd = openSync(temp, 'wx', mode)
  try {
    try {
      writeFileSync(fd, text, 'utf8')
      if (flush) fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    retryFileBusy(() => renameSync(temp, file))
  } catch (error) {
    try {
      retryFileBusy(() => unlinkSync(temp))
    } catch {}
    throw error
  }
}
