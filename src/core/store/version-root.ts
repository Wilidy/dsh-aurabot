import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { ROOT } from '../support/util/root.ts'
import { v2ReleaseKind } from '../runtime/release-policy.ts'

export const V2_DATA_FOLDER = 'harbor'
export const CANVAS_DATA_FOLDER = 'canvas'
export const DIVE_DATA_FOLDER = 'dive'
export const STORAGE_FOLDERS = [CANVAS_DATA_FOLDER, DIVE_DATA_FOLDER, V2_DATA_FOLDER]
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
const phase = v2ReleaseKind('v' + version.split('+')[0])
if (phase.startsWith('e')) STORAGE_FOLDERS.push(phase)

export function storageBase() {
  return resolve(
    process.env.AURABOT_DATA_DIR ||
      join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'plugins-data', 'aurabot'),
  )
}

export function versionStorageRoot(base: string, version: string) {
  const kind = v2ReleaseKind('v' + version.split('+')[0])
  const folder = kind === 'stable' || kind === 'candy' ? V2_DATA_FOLDER
    : kind === 'dive' ? DIVE_DATA_FOLDER : kind.startsWith('e') ? kind : CANVAS_DATA_FOLDER
  const leaf = basename(base).toLowerCase()
  if (leaf === folder || (folder === CANVAS_DATA_FOLDER && leaf === 'v2')) return base
  if (STORAGE_FOLDERS.includes(leaf) || leaf === 'v2') return join(base, '..', folder)
  return join(base, folder)
}

export function storageRoot() {
  return versionStorageRoot(storageBase(), version)
}
