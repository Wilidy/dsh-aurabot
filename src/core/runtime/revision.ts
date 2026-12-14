import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validCommit } from './update.ts'

export function installedCommit(root: string) {
  const path = existsSync(join(root, 'lib/packages/app/index.js'))
    ? 'lib/revision.txt' : 'src/core/runtime/revision.txt'
  try {
    const revision = readFileSync(join(root, path), 'utf8').trim()
    return validCommit(revision) ? revision : ''
  } catch {
    return ''
  }
}
