import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { ROOT } from '../support/util/root.ts'
import { isStableV2Tag } from '../runtime/release-policy.ts'

export const V2_DATA_FOLDER = 'harbor'
export const CANVAS_DATA_FOLDER = 'canvas'
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version

export function storageBase() {
  return resolve(
    process.env.AURABOT_DATA_DIR ||
      join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'plugins-data', 'aurabot'),
  )
}

export function versionStorageRoot(base: string, version: string) {
  const stable = isStableV2Tag('v' + version.split('+')[0])
  const folder = stable ? V2_DATA_FOLDER : CANVAS_DATA_FOLDER
  const leaf = basename(base).toLowerCase()
  if (leaf === folder || (!stable && leaf === 'v2')) return base
  if (leaf === CANVAS_DATA_FOLDER || leaf === V2_DATA_FOLDER || leaf === 'v2') return join(base, '..', folder)
  return join(base, folder)
}

export function storageRoot() {
  return versionStorageRoot(storageBase(), version)
}
