import { createUpdateChecker, changelogSection } from '../../../../src/core/runtime/update.ts'
import { installedCommit } from '../../../../src/core/runtime/revision.ts'
import { join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { moveWorkspace, grantOwner } from '../../../../src/core/runtime/workspace-move.ts'
import { workspaceDirOf } from '../../../../src/core/config/workspace.ts'

export function registerUpdateRoutes({ PKG, log, getConfig, http, ROOT, VERSION }) {
  const { route, query, readBody } = http

  const check = createUpdateChecker({
    pkg: PKG, log, commit: installedCommit(ROOT),
    channel: () => getConfig().update?.channel === 'stable' ? 'stable' : 'development',
  })
  route('/update/check', (req) => check({ force: query(req).force === '1' }))
  route('/changelog', async () => {
    const file = join(ROOT, 'lib', 'release-notes.json')
    if (existsSync(file)) {
      const release = JSON.parse(readFileSync(file, 'utf8'))
      if (release.version === VERSION) return { ok: true, version: VERSION, notes: release.notes }
    }
    try {
      const response = await fetch(
        'https://raw.githubusercontent.com/aureth-labs/dsh-aurabot-qq-docs/main/CHANGELOG.md',
        { signal: AbortSignal.timeout(5000) },
      )
      if (!response.ok) throw Error('HTTP ' + response.status)
      return { ok: true, version: VERSION, notes: changelogSection(await response.text(), VERSION) }
    } catch (error) {
      log.debug('读取文档仓库更新记录失败', String(error))
      return { ok: false, version: VERSION, notes: '' }
    }
  })
  route('/workspace/move', async (req) => {
    const r = moveWorkspace(workspaceDirOf(getConfig()), (await readBody(req)).to)
    if (r.ok) {
      await grantOwner(r.target, log)
      log.info(r.message)
    }
    return r
  })
  return check
}
