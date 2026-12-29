import { readdirSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { backupsDir, checkPath, dataBoundary } from './backup-files.ts'
import type { BackupResult } from './create-backup.ts'

const latest = 'aurabot-backup.zip'
const dated = /^aurabot-backup-\d{8}-\d{4}(?:\d{5})?\.zip$/

// Only rotate completed full exports. Uploaded archives, config ZIPs and snapshots are separate.
export function rotateLocalArchives(result: BackupResult, committed: boolean) {
  const dir = backupsDir()
  const root = dataBoundary(dir)
  if (!dated.test(result.name) || result.file !== join(dir, result.name)) throw Error('无效的本地备份路径')
  const current = checkPath(root, result.name)
  const previous = checkPath(root, latest)
  if (committed) {
    renameSync(current.path, previous.path)
    result.file = previous.path
    result.name = latest
  } else if (previous.info) {
    // Git disappeared. Keep the last successful export as one of the three dated copies.
    const stamp = previous.info.mtime.toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 18)
    const archived = checkPath(root, 'aurabot-backup-' + stamp + '.zip')
    if (!archived.info) renameSync(previous.path, archived.path)
  }
  const others = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && dated.test(entry.name) && entry.name !== result.name)
    .map(entry => entry.name).sort().reverse()
  const keep = committed ? 0 : checkPath(root, latest).info ? 1 : 2
  for (const name of others.slice(keep)) unlinkSync(checkPath(root, name).path)
}
