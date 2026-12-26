import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'

export function storageBase() {
  return resolve(
    process.env.AURABOT_DATA_DIR ||
      join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'plugins-data', 'aurabot'),
  )
}

export function storageRoot() {
  const base = storageBase()
  const leaf = basename(base)
  return leaf === 'v2' || leaf === 'canvas' ? base : join(base, 'canvas')
}
