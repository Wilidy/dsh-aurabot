import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readdirSync,
  statSync,
  writeFileSync,
  readFileSync,
} from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compiledManifest, resolveBuiltinImports } from './builtin-imports.mjs'
import { changelogSection } from '../src/core/runtime/update.ts'
import { bundleClient } from './bundle-client.mjs'
import { bundleSdk } from './bundle-sdk.mjs'
import { bundleDriver } from '../packages/modules/browser/driver.ts'
import { bundleAdapters } from './bundle-adapters.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const COPY_EXT = new Set([
  '.json',
  '.yml',
  '.yaml',
  '.md',
  '.txt',
  '.tpl',
  '.html',
  '.css',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.wav',
  '.mp3',
  '.py',
  '.mjs',
])
const isDecl = (name) => name.endsWith('.d.ts')

function tsc(project, outDir) {
  const bin = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  const result = spawnSync(process.execPath, [bin, '-p', project, '--outDir', outDir], {
    cwd: ROOT,
    stdio: 'inherit',
  })

  if (result.error) {
    console.error('[build] tsc 起不来：', result.error.message)
    process.exit(1)
  }
  if (result.status !== 0)
    console.warn(`[build] ${project} 有类型错误，产物已生成；跑 pnpm run check 看明细`)
}

function copyAssets(from, to) {
  if (!existsSync(from)) return
  for (const entry of readdirSync(from)) {
    const src = join(from, entry)
    const dst = join(to, entry)
    const stat = statSync(src)
    if (stat.isDirectory()) {
      copyAssets(src, dst)
      continue
    }
    if (!isDecl(entry) && !COPY_EXT.has(extname(entry).toLowerCase())) continue
    mkdirSync(dirname(dst), { recursive: true })
    if (entry === 'package.json') {
      writeFileSync(dst, compiledManifest(readFileSync(src, 'utf8')))
      continue
    }
    copyFileSync(src, dst)
  }
}

const buildRoot = join(ROOT, '.build')
mkdirSync(buildRoot, { recursive: true })
const staging = mkdtempSync(join(buildRoot, 'run-'))
process.on('exit', () => rmSync(staging, { recursive: true, force: true, maxRetries: 3 }))
const STAGE = { lib: join(staging, 'lib'), dist: join(staging, 'dist') }
mkdirSync(STAGE.lib, { recursive: true })
mkdirSync(STAGE.dist, { recursive: true })
if (process.env.GITHUB_ACTIONS && /^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA || ''))
  writeFileSync(join(STAGE.lib, 'revision.txt'), process.env.GITHUB_SHA)

const history = join(ROOT, '..', 'dsh-aurabot-qq-docs', 'CHANGELOG.md')
if (existsSync(history)) {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const notes = changelogSection(readFileSync(history, 'utf8'), version)
  if (notes)
    writeFileSync(join(STAGE.lib, 'release-notes.json'), JSON.stringify({ version, notes }))
}

tsc('tsconfig.json', STAGE.lib)
function resolveBuiltins(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) resolveBuiltins(file)
    else if (entry.name.endsWith('.js')) {
      const code = readFileSync(file, 'utf8')
      const resolved = resolveBuiltinImports(STAGE.lib, file, code)
      if (code !== resolved) writeFileSync(file, resolved)
    }
  }
}
resolveBuiltins(join(STAGE.lib, 'packages/modules'))

tsc('tsconfig.types.json', STAGE.lib)
await bundleClient(join(STAGE.dist, 'client.js'))
await bundleDriver(join(STAGE.lib, 'packages/modules/browser/puppeteer.mjs'))
await bundleAdapters(ROOT, join(STAGE.dist, 'adapters'))
await bundleSdk(ROOT, join(STAGE.dist, 'sdk'))

copyAssets(join(ROOT, 'src'), join(STAGE.lib, 'src'))
copyAssets(join(ROOT, 'packages'), join(STAGE.lib, 'packages'))
cpSync(
  join(STAGE.dist, 'adapters/@aurabot-plugin/adapter-sandbox/web'),
  join(STAGE.lib, 'packages/adapters/sandbox/web'),
  { recursive: true },
)
copyAssets(join(STAGE.dist, 'sdk/types'), join(STAGE.lib, 'packages/sdk/types'))
copyAssets(join(ROOT, 'client'), STAGE.dist)

function syncDir(stage, target) {
  const keep = new Set()
  const walk = (from, to) => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const src = join(from, entry.name)
      const dst = join(to, entry.name)
      if (entry.isDirectory()) {
        mkdirSync(dst, { recursive: true })
        walk(src, dst)
        continue
      }
      keep.add(dst)

      copyFileSync(src, dst)
    }
  }
  if (existsSync(stage)) walk(stage, target)

  const prune = (dir) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        prune(path)
        try {
          if (!readdirSync(path).length) rmSync(path, { recursive: true, force: true })
        } catch {}
      } else if (!keep.has(path)) {
        rmSync(path, { force: true })
      }
    }
  }
  mkdirSync(target, { recursive: true })
  prune(target)
}

if (!existsSync(join(STAGE.lib, 'packages', 'app', 'index.js')))
  throw Error('AuraBot 宿主入口未生成')
syncDir(STAGE.lib, join(ROOT, 'lib'))
syncDir(STAGE.dist, join(ROOT, 'dist'))

const entry = join(ROOT, 'index.mjs')
try {
  writeFileSync(entry, readFileSync(entry))
} catch {}

console.log('[build] src -> lib, client -> dist 完成')
