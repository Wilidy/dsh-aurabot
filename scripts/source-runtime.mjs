import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ROOT, baseOptions, wrap } from './client-options.mjs'
import { resolveBuiltinImports } from './builtin-imports.mjs'

const roots = ['src', 'packages'].map((dir) => new URL('../' + dir + '/', import.meta.url).href)

function fingerprint(inputs, bundle) {
  const hash = createHash('sha256').update(bundle)
  for (const path of ['package.json', 'scripts/client-options.mjs', 'scripts/source-runtime.mjs', ...inputs]) {
    const data = readFileSync(join(ROOT, path))
    hash.update(JSON.stringify([path, data.length])).update(data)
  }
  return hash.digest('hex')
}

export async function buildClient({ force = false } = {}) {
  const output = join(ROOT, 'dist', 'client.js')
  const cache = output + '.inputs.json'
  if (!force) {
    try {
      const { inputs, digest } = JSON.parse(readFileSync(cache, 'utf8'))
      if (Array.isArray(inputs) && inputs.length && fingerprint(inputs, readFileSync(output)) === digest)
        return false
    } catch {}
  }
  const temporary = output + '.tmp-' + randomUUID()
  const meta = temporary + '.meta'
  const stamp = temporary + '.inputs'
  const { entryPoints, external, loader, format, platform, target, charset, legalComments } = baseOptions
  const args = [
    fileURLToPath(import.meta.resolve('esbuild-wasm/bin/esbuild')),
    ...entryPoints,
    '--bundle', '--minify-whitespace',
    '--metafile=' + meta,
    '--outfile=' + temporary,
    '--format=' + format, '--platform=' + platform, '--target=' + target,
    '--charset=' + charset, '--legal-comments=' + legalComments,
    ...external.map((name) => '--external:' + name),
    ...Object.entries(loader).map(([ext, type]) => '--loader:' + ext + '=' + type),
  ]
  await mkdir(join(ROOT, 'dist'), { recursive: true })
  try {
    await promisify(execFile)(process.execPath, args, {
      cwd: ROOT,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      timeout: 120000,
    })
    const inputs = Object.keys(JSON.parse(readFileSync(meta, 'utf8')).inputs)
    const bundle = wrap(readFileSync(temporary, 'utf8'))
    const digest = fingerprint(inputs, bundle)
    await writeFile(temporary, bundle)
    await writeFile(stamp, JSON.stringify({ inputs, digest }), { flag: 'wx' })
    await rename(temporary, output)
    await rename(stamp, cache)
    return true
  } finally {
    await Promise.all([temporary, stamp, meta].map((path) => rm(path, { force: true })))
  }
}

export async function loadSource() {
  await buildClient()
  registerHooks({
    load(url, context, next) {
      if (!roots.some((root) => url.startsWith(root)) || !new URL(url).pathname.endsWith('.ts'))
        return next(url, context)
      const file = fileURLToPath(url)
      const code = stripTypeScriptTypes(readFileSync(file, 'utf8'))
      return {
        format: 'module',
        shortCircuit: true,
        source: resolveBuiltinImports(ROOT, file, code),
      }
    },
  })
  return import('../packages/app/index.ts')
}
