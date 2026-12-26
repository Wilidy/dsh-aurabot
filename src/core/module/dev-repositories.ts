import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { readManifest } from './manifest.ts'
import { ID_RE, scanUser } from './loader.ts'

export const validOwner = (value: string) =>
  /^[a-z0-9][a-z0-9-]{0,38}$/i.test(value) && !reserved.test(value)
const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
export const validRepo = (value: string) =>
  /^[a-z0-9_-][a-z0-9._-]{0,99}$/i.test(value) && !value.endsWith('.') && !reserved.test(value)

export function directory(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true
}

function folders(root: string) {
  if (!directory(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort()
}

export function repositoryModules(dir: string) {
  if (directory(join(dir, 'data')) && directory(join(dir, 'data/modules')))
    return join(dir, 'data/modules')
  if (directory(join(dir, 'modules'))) return join(dir, 'modules')
}

export function repositories(root: string) {
  const repos = []
  for (const owner of folders(root).filter(validOwner)) {
    const parent = join(root, owner)
    for (const name of folders(parent).filter(validRepo)) {
      const dir = join(parent, name)
      if (!directory(join(dir, '.git'))) continue
      const modules = repositoryModules(dir)
      if (modules)
        repos.push({ owner: owner.toLowerCase(), name, dir, modules, slug: owner + '/' + name })
    }
  }
  return repos
}

type DevelopmentRepository = { modules: string; owner: string }

export function linkedRepository(dir: string): DevelopmentRepository | undefined {
  const modules = dir && repositoryModules(dir)
  if (!modules) return
  let owner = ''
  if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) {
    try {
      const url = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      }).trim()
      const match = /^(?:https?:\/\/|ssh:\/\/git@|git@)github\.com[/:]([^/]+)\/[^/]+\/?$/i.exec(url)
      if (match && validOwner(match[1])) owner = match[1].toLowerCase()
    } catch {}
  }
  return { modules, owner }
}

export function developmentPlugins(root: string, linked?: DevelopmentRepository) {
  const plugins = scanUser(root).filter((source) => !source.single && source.manifest)
  const repos: DevelopmentRepository[] = repositories(root)
  if (linked && !repos.some((r) => r.modules === linked.modules)) repos.unshift(linked)
  for (const repo of repos) {
    const { modules } = repo
    for (const name of folders(modules)) {
      const dir = join(modules, name)
      const { manifest } = readManifest(dir)
      if (!manifest) continue
      const owner = repo.owner || manifest.owner
      const id = owner ? owner + '/' + manifest.id.split('/').at(-1) : manifest.id
      if (!ID_RE.test(id)) continue
      const src = join(dir, 'src/index.ts')
      const file =
        directory(join(dir, 'src')) && lstatSync(src, { throwIfNoEntry: false })?.isFile()
          ? src
          : manifest.entry
      if (!file) continue
      plugins.push({
        id,
        dir,
        file,
        developmentRoot: modules,
        manifest: { ...manifest, id, owner, entry: file },
      })
    }
  }
  return plugins
}

export function panelEntry(dir: string) {
  const entry = join(dir, 'client/client.ts')
  if (directory(join(dir, 'client')) && lstatSync(entry, { throwIfNoEntry: false })?.isFile())
    return entry
}

export function buildDevelopmentPanel(
  entry: string,
  dir: string,
  inputs?: (files: string[]) => void,
) {
  const { buildSync } = createRequire(import.meta.url)('esbuild') as typeof import('esbuild')
  const react = [
    join(dir, 'host-react.js'),
    join(dir, '../../scripts/host-react.js'),
    join(dir, '../../../scripts/host-react.js'),
  ].find((file) => lstatSync(file, { throwIfNoEntry: false })?.isFile())
  const result = buildSync({
    absWorkingDir: dir,
    metafile: true,
    logLevel: 'silent',
    entryPoints: [entry],
    write: false,
    bundle: true,
    alias: { react: react || './host-react.js' },
    format: 'iife',
    globalName: 'AuraPanel',
    footer: { js: 'return AuraPanel.Setup ? AuraPanel : AuraPanel.default;' },
    loader: { '.css': 'text' },
    platform: 'browser',
    target: 'es2022',
    charset: 'utf8',
  })
  inputs?.(Object.keys(result.metafile.inputs).map((name) => join(dir, name)))
  return result.outputFiles[0].text
}
