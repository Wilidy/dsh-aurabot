import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { writeAtomicText } from './atomic.ts'
import { ROOT } from '../support/util/root.ts'
import { v2ReleaseKind } from '../runtime/release-policy.ts'

export const V2_DATA_FOLDER = 'harbor'
export const CANVAS_DATA_FOLDER = 'canvas'
export const DIVE_DATA_FOLDER = 'dive'
export const STORAGE_FOLDERS = [CANVAS_DATA_FOLDER, DIVE_DATA_FOLDER, V2_DATA_FOLDER]
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
const phase = v2ReleaseKind('v' + version.split('+')[0])
if (phase.startsWith('e')) STORAGE_FOLDERS.push(phase)

export function defaultStorageBase() {
  return resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'plugins-data', 'aurabot')
}

// 启动器与宿主始终在同一位置交接，首次选择目录也不会改变运行锁的位置。
export function controlRoot() {
  const override = process.env.AURABOT_DATA_DIR
  return override ? dirname(versionStorageRoot(resolve(override), version)) : defaultStorageBase()
}

const locationFile = () => join(defaultStorageBase(), '.v2-storage.json')
let location: { file: string; directory: string }

export function savedDirectory() {
  const file = locationFile()
  if (location?.file !== file) {
    let directory = ''
    if (existsSync(file)) {
      directory = JSON.parse(readFileSync(file, 'utf8')).directory
      if (typeof directory !== 'string' || !isAbsolute(directory) || !statSync(directory, { throwIfNoEntry: false })?.isDirectory())
        throw Error('AuraBot 数据文件夹不可用，请检查磁盘或路径设置：' + file)
    }
    location = { file, directory }
  }
  return location.directory
}

export function saveDirectory(directory: string) {
  const file = locationFile()
  writeAtomicText(file, JSON.stringify({ directory }), { flush: true, mode: 0o600 })
  location = { file, directory }
}

export function storageBase() {
  return process.env.AURABOT_DATA_DIR ? resolve(process.env.AURABOT_DATA_DIR) : savedDirectory() || defaultStorageBase()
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

export const storageFolder = basename(versionStorageRoot('aurabot', version))

export function storageRoot() {
  const base = storageBase()
  // 用户从面板选择的始终是父目录，即使名字恰好是 dive 或 canvas。
  return process.env.AURABOT_DATA_DIR ? versionStorageRoot(base, version) : join(base, storageFolder)
}
