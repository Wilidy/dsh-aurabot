import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { controlRoot } from '../store/version-root.ts'

export function acquireInstance(kind: 'runtime' | 'launcher' = 'runtime', parent = controlRoot()) {
  mkdirSync(parent, { recursive: true })
  const db = new DatabaseSync(join(parent, '.v2-' + kind + '.sqlite'))
  try {
    db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE')
  } catch (error) {
    db.close()
    if (error.errcode === 5 || error.errcode === 6)
      throw new Error('当前已有正在运行的 AuraBot 实例，请先关闭该实例再启动。', { cause: error })
    throw error
  }
  let released = false
  return () => {
    if (released) return
    released = true
    db.close()
  }
}

export function reserveLauncher() {
  const release = acquireInstance('launcher')
  try {
    const probe = acquireInstance()
    probe()
    return release
  } catch (error) {
    release()
    throw error
  }
}
