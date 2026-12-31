import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ROOT, AFFECT_ENTRY, AFFECT_FILE, MERGE_ENTRY, MERGE_FILE, baseOptions, wrap, wrapAffect, wrapMerge } from './client-options.mjs'
import { resolveBuiltinImports } from './builtin-imports.mjs'

const roots = ['src', 'packages'].map((dir) => new URL('../' + dir + '/', import.meta.url).href)

function fingerprint(inputs, ...outputs) {
  const hash = createHash('sha256')
  for (const output of outputs) hash.update(output).update('\0')
  for (const path of ['package.json', 'scripts/client-options.mjs', 'scripts/source-runtime.mjs', ...inputs]) {
    const data = readFileSync(join(ROOT, path))
    hash.update(JSON.stringify([path, data.length])).update(data)
  }
  return hash.digest('hex')
}

export async function buildClient({ force = false } = {}) {
  const output = join(ROOT, 'dist', 'client.js')
  const affect = join(ROOT, 'dist', AFFECT_FILE)
  const merge = join(ROOT, 'dist', MERGE_FILE)
  if (existsSync(join(ROOT, 'lib/packages/app/index.js')) || existsSync(join(ROOT, 'lib/revision.txt'))) {
    for (const file of [output, affect, merge]) {
      const client = statSync(file, { throwIfNoEntry: false })
      if (!client?.isFile() || !client.size) throw Error('安装包缺少控制台前端，请重新安装 V2 发行包')
    }
    return false
  }
  const cache = output + '.inputs.json'
  if (!force) {
    try {
      const { inputs, digest } = JSON.parse(readFileSync(cache, 'utf8'))
      if (Array.isArray(inputs) && inputs.length &&
          fingerprint(inputs, readFileSync(output), readFileSync(affect), readFileSync(merge)) === digest)
        return false
    } catch {}
  }
  const prefix = 'client.tmp-' + randomUUID() + '-'
  const temporary = join(ROOT, 'dist', prefix + 'index.js')
  const temporaryCatalog = join(ROOT, 'dist', prefix + 'catalog.js')
  const temporaryMerge = join(ROOT, 'dist', prefix + MERGE_FILE)
  const meta = temporary + '.meta'
  const stamp = temporary + '.inputs'
  const { entryPoints, external, loader, format, platform, target, charset, legalComments } = baseOptions
  const args = [
    fileURLToPath(import.meta.resolve('esbuild-wasm/bin/esbuild')),
    ...entryPoints, AFFECT_ENTRY, MERGE_ENTRY,
    '--bundle', '--minify-whitespace',
    '--metafile=' + meta,
    '--outdir=' + join(ROOT, 'dist'),
    '--entry-names=' + prefix + '[name]',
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
    const catalog = wrapAffect(readFileSync(temporaryCatalog, 'utf8'))
    const editor = wrapMerge(readFileSync(temporaryMerge, 'utf8'))
    const digest = fingerprint(inputs, bundle, catalog, editor)
    await writeFile(temporary, bundle)
    await writeFile(temporaryCatalog, catalog)
    await writeFile(temporaryMerge, editor)
    await writeFile(stamp, JSON.stringify({ inputs, digest }), { flag: 'wx' })
    await rename(temporaryMerge, merge)
    await rename(temporaryCatalog, affect)
    await rename(temporary, output)
    await rename(stamp, cache)
    return true
  } finally {
    await Promise.all([temporary, temporaryCatalog, temporaryMerge, stamp, meta].map((path) => rm(path, { force: true })))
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
