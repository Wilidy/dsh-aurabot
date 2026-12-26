import { execFileSync } from 'node:child_process'
import { betaParts } from '../../src/core/runtime/release-policy.ts'

function compareBeta(left, right) {
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1
  }
  return 0
}

function asset(row, name) {
  return row?.assets.find(a => a.name === name && a.state === 'uploaded' && a.size > 0)
}

export function obsoleteBetas(rows, tag) {
  const version = betaParts(tag)
  if (version === null) return []
  const releases = rows.filter(row => row.draft === false && row.prerelease === true)
  const betas = releases.flatMap(row => {
    const parts = betaParts(row.tag_name)
    return parts ? [{ row, order: compareBeta(parts, version) }] : []
  })
  if (betas.some(entry => entry.order > 0)) return []

  const current = releases.find(row => row.tag_name === tag)
  const installer = releases.find(row => row.tag_name === 'v2-latest')
  const digest = asset(current, 'aurabot-' + tag.slice(1) + '.tgz')?.digest
  if (!/^sha256:[a-f0-9]{64}$/.test(digest) || asset(installer, 'aurabot.tgz')?.digest !== digest)
    throw Error('Installer and versioned release must have the same verified digest')
  for (const name of ['model.onnx', 'vocab.txt', 'LICENSE.txt', 'README.md']) {
    if (!asset(current, 'debouncer-small-' + name)) throw Error('Missing model asset ' + name)
  }

  return betas
    .filter(({ row, order }) => order < 0 && Number.isSafeInteger(row.id) && row.id > 0)
    .map(({ row }) => row)
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY, TAG } = process.env
  const repo = 'repos/' + GITHUB_REPOSITORY
  const api = (...args) => execFileSync('gh', ['api', ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  const pkg = JSON.parse(api(repo + '/contents/package.json?ref=v2'))
  const version = JSON.parse(Buffer.from(pkg.content, 'base64').toString()).version
  if ('v' + version === TAG) {
    const pages = JSON.parse(api(repo + '/releases?per_page=100', '--paginate', '--slurp'))
    for (const row of obsoleteBetas(pages.flat(), TAG)) {
      console.log('Removing superseded release (keeping Git tag):', row.tag_name)
      api('--method', 'DELETE', repo + '/releases/' + row.id, '--silent')
    }
  } else {
    console.log('Skipping superseded workflow for', TAG)
  }
}
