import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GITHUB_MIRRORS } from '../../src/core/config/github-mirrors.ts'
import { validCommit } from '../../src/core/runtime/update.ts'

const repo = 'https://github.com/aureth-labs/dsh-aurabot'
const versionPattern = /^2\.\d+\.\d+(?:-[\w.-]+)?$/
const validSize = (size) => Number.isSafeInteger(size) && size > 0 && size <= 128 * 1024 * 1024

export function buildIndexes(snapshot, rows, sha) {
  const { name, version, commit, size, sha256, history } = snapshot
  if (name !== 'dsh-aurabot-qq' || !versionPattern.test(version) || commit !== sha ||
      !validCommit(commit) || !validSize(size) || !/^[a-f0-9]{64}$/.test(sha256) ||
      !Array.isArray(history) || history[0]?.sha !== commit)
    throw Error('Invalid verified source snapshot')
  const releases = []
  const seen = new Set()
  for (const row of rows) {
    if (row.draft !== false || !row.tag_name?.startsWith('v2.')) continue
    const tag = row.tag_name
    if (!versionPattern.test(tag.slice(1)) || seen.has(tag)) continue
    const file = 'aurabot-' + tag.slice(1) + '.tgz'
    const url = repo + '/releases/download/' + tag + '/' + file
    const asset = row.assets?.find((item) => item.name === file && item.state === 'uploaded' &&
      item.browser_download_url === url && validSize(item.size) && /^sha256:[a-f0-9]{64}$/.test(item.digest))
    if (!asset) continue
    seen.add(tag)
    releases.push({
      tag_name: tag, prerelease: row.prerelease === true,
      assets: [{ name: file, state: 'uploaded', browser_download_url: url, size: asset.size, digest: asset.digest }],
    })
  }
  const current = releases.find((row) => row.tag_name === 'v' + version)?.assets[0]
  const alias = rows.find((row) => row.tag_name === 'v2-latest' && !row.draft)?.assets
    ?.find((item) => item.name === 'aurabot.tgz' && item.state === 'uploaded')
  if (!current || current.digest !== alias?.digest || current.size !== alias?.size)
    throw Error('Missing verified release or mismatched fixed installer')
  const build = snapshot.package
  if (!validSize(build?.size) || !/^[a-f0-9]{64}$/.test(build.sha256))
    throw Error('Invalid package metadata')
  const matches = (asset) => asset.size === build.size && asset.digest === 'sha256:' + build.sha256
  const file = 'aurabot-' + build.sha256 + '.tgz'
  const asset = matches(current) ? current :
    rows.find((row) => row.tag_name === 'v2-development' && row.draft === false)?.assets
      ?.find((item) => item.name === file && item.state === 'uploaded' && matches(item) &&
        item.browser_download_url === repo + '/releases/download/v2-development/' + file)
  if (!asset) throw Error('Missing verified development package')
  const installer = { url: asset.browser_download_url, size: build.size, sha256: build.sha256 }
  return {
    development: { name, version, commit, size, sha256, history, releases, installer },
    catalog: { name, version, releases },
    current,
  }
}

export function writePages(folder, snapshot, rows, sha) {
  const { development, catalog, current } = buildIndexes(snapshot, rows, sha)
  const dir = join(folder, 'v2')
  mkdirSync(dir, { recursive: true })
  const json = (file, data) => writeFileSync(join(dir, file), JSON.stringify(data) + '\n')
  json('development.json', development)
  json('releases.json', catalog)
  const mirrors = GITHUB_MIRRORS.filter((m) => ['edgeone', 'hk', 'ghproxy'].includes(m.id))
    .map((m) => '<a href="' + m.base + current.browser_download_url + '">' + m.label + '</a>').join(' · ')
  const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AuraBot V2 安装包</title>
<style>body{font:16px/1.7 system-ui;margin:8vh auto;max-width:42rem;padding:0 1.2rem;background:#f6f8fb;color:#16293c}a{color:#175ca1}code{overflow-wrap:anywhere}main{background:white;padding:1.5rem;border-radius:16px}h1{margin:0}.label{font-size:.9rem;color:#50657a}</style>
<main><h1>AuraBot V2</h1>
<p>当前发行包 <a href="${repo}/releases/tag/v${catalog.version}">v${catalog.version}</a></p>
<p>下载后，在 DeepSeek Harness 的「插件」中选择本地安装包。</p>
<p>${mirrors} · <a href="${current.browser_download_url}">GitHub</a></p>
<p class="label">SHA-256<br><code>${current.digest.slice(7)}</code></p>
<p>也可将下方固定地址粘贴到「添加插件」。</p>
<code>${repo}/releases/download/v2-latest/aurabot.tgz</code>
</main></html>`
  writeFileSync(join(dir, 'index.html'), html)
  writeFileSync(join(folder, 'index.html'), html)
}

if (import.meta.main) {
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
  writePages(process.argv[2] || '_site', read('development.json'), read('release-pages.json').flat(), process.argv[3] || process.env.GITHUB_SHA)
}
