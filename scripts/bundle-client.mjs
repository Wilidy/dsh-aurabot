import { build, buildSync, context } from 'esbuild'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { watchChanges } from '../src/core/support/changes.ts'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { changedInputs, reloadLines } from '../src/core/support/log/dev-reload.ts'
import { ROOT, AFFECT_ENTRY, AFFECT_FILE, MERGE_ENTRY, MERGE_FILE, baseOptions, wrap, wrapAffect, wrapMerge } from './client-options.mjs'

function panelOptions(outFile) {
  return {
    ...baseOptions,
    entryPoints: [...baseOptions.entryPoints, AFFECT_ENTRY, MERGE_ENTRY],
    outdir: dirname(outFile),
  }
}

async function writeClient(outFile, { outputFiles }) {
  const files = new Map(outputFiles.map((file) => [basename(file.path), file.text]))
  if (!files.has('index.js') || !files.has('catalog.js') || !files.has(MERGE_FILE)) throw Error('前端构建产物不完整')
  const dir = dirname(outFile)
  await mkdir(dir, { recursive: true })
  for (const [file, source] of [
    [join(dir, AFFECT_FILE), wrapAffect(files.get('catalog.js'))],
    [join(dir, MERGE_FILE), wrapMerge(files.get(MERGE_FILE))],
    [outFile, wrap(files.get('index.js'))],
  ]) {
    const temporary = `${file}.${process.pid}.tmp`
    try {
      await writeFile(temporary, source, 'utf8')
      await rename(temporary, file)
    } finally {
      await rm(temporary, { force: true })
    }
  }
  return files.get('index.js').length
}

export async function bundleClient(outFile) {
  return writeClient(outFile, await build(panelOptions(outFile)))
}

export function bundleClientSync() {
  const result = buildSync({ ...baseOptions, write: false })
  return wrap(result.outputFiles[0].text)
}

export async function watchClient(outFile, onBuild) {
  const ctx = await context({
    ...panelOptions(outFile),
    absWorkingDir: ROOT,
    metafile: true,
  })
  const stamp = (file) => {
    const stat = statSync(file, { bigint: true, throwIfNoEntry: false })
    return stat && `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`
  }
  let previous
  let failed = false
  let closed = false
  let queue = Promise.resolve()
  async function rebuild(files) {
    if (closed) return
    const began = Date.now()
    try {
      const result = await ctx.rebuild()
      const inputs = new Map()
      for (const name of Object.keys(result.metafile.inputs)) {
        if (name.split('/').includes('node_modules')) continue
        const file = resolve(ROOT, name)
        inputs.set(file, stamp(file))
      }
      await writeClient(outFile, result)
      const changed = previous && changedInputs(previous, inputs)
      onBuild?.(
        previous ? (changed.length ? changed : files).map((file) => relative(ROOT, file)) : null,
        Date.now() - began,
      )
      failed = false
      previous = inputs
    } catch (error) {
      failed = true
      const paths = files.length ? files.map((file) => relative(ROOT, file)) : ['client/index.ts']
      console.error(reloadLines('前端编译失败', paths, { failed: true }))
      console.error(error.message)
    }
  }
  const watcher = watchChanges(
    ['client', 'packages', 'src'].map((name) => join(ROOT, name)),
    (batch) => {
      const files = batch
        ? [...batch].filter((file) => failed || !previous || previous.has(file))
        : [...(previous?.keys() || [])].filter((file) => stamp(file) !== previous.get(file))
      if (!files.length && (batch || !failed)) return
      queue = queue.then(() => rebuild(files))
      return queue
    },
    (message) => console.warn('[dev]', message),
  )
  queue = rebuild([])
  await queue
  return {
    async dispose() {
      closed = true
      watcher.close()
      await queue
      await ctx.dispose()
    },
  }
}
