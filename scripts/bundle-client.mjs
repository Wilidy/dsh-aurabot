import { build, buildSync, context } from 'esbuild'
import { dirname, join, relative, resolve } from 'node:path'
import { watchChanges } from '../src/core/support/changes.ts'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { changedInputs, reloadLines } from '../src/core/support/log/dev-reload.ts'
import { ROOT, baseOptions, wrap } from './client-options.mjs'

export async function bundleClient(outFile) {
  const result = await build({ ...baseOptions, outfile: outFile })
  const text = result.outputFiles[0].text
  const { writeFile, mkdir } = await import('node:fs/promises')
  await mkdir(dirname(outFile), { recursive: true })
  await writeFile(outFile, wrap(text), 'utf8')
  return text.length
}

export function bundleClientSync() {
  const result = buildSync({ ...baseOptions, write: false })
  return wrap(result.outputFiles[0].text)
}

export async function watchClient(outFile, onBuild) {
  const ctx = await context({
    ...baseOptions,
    absWorkingDir: ROOT,
    metafile: true,
    outfile: outFile,
  })
  const stamp = (file) => {
    const stat = statSync(file, { bigint: true, throwIfNoEntry: false })
    return stat && `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`
  }
  let previous
  let failed = false
  let closed = false
  let queue = Promise.resolve()
  const temporary = `${outFile}.${process.pid}.tmp`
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
      await mkdir(dirname(outFile), { recursive: true })
      await writeFile(temporary, wrap(result.outputFiles[0].text), 'utf8')
      await rename(temporary, outFile)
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
      await rm(temporary, { force: true })
    },
  }
}
