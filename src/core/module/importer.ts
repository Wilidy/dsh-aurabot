import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire, registerHooks, stripTypeScriptTypes } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import './public-api.ts'
import { stampOfTarget } from './loader.ts'

type Source = { dir: string; file: string; single?: boolean; developmentRoot?: string }

function compilePlugin(file: string) {
  const source = readFileSync(file, 'utf8')
  try {
    return stripTypeScriptTypes(source)
  } catch (error) {
    if (error.code !== 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX') throw error
    const { transformSync } = createRequire(import.meta.url)('esbuild-wasm') as typeof import('esbuild-wasm')
    return transformSync(source, { loader: 'ts', target: 'esnext', sourcefile: file }).code
  }
}

export function createImporter(...roots: string[]) {
  const prefixes = roots.map((root) => pathToFileURL(resolve(root) + sep).href)
  const inRoots = (url?: string) => prefixes.some((prefix) => url?.startsWith(prefix))
  const versions = new Map<
    string,
    { path: string; directory: string; root?: string; shared: Set<string> }
  >()
  const dependencies = new Map<string, Set<string>>()
  const consumers = new Map<string, Set<string>>()
  const empty: ReadonlySet<string> = new Set()
  function record(directory: string, shared: Set<string>, file: string) {
    shared.add(file)
    if (dependencies.get(directory) !== shared) return
    if (!consumers.has(file)) consumers.set(file, new Set())
    consumers.get(file)!.add(directory)
  }
  function forget(directory: string) {
    for (const file of dependencies.get(directory) || []) {
      const owners = consumers.get(file)
      owners?.delete(directory)
      if (!owners?.size) consumers.delete(file)
    }
    dependencies.delete(directory)
  }
  function stamp(source: Source, files?: Map<string, string>) {
    const own = stampOfTarget(source, files)
    const shared = dependencies.get(source.dir)
    if (!shared?.size) return own
    return (
      own + ':' + [...shared].map((file) => stampOfTarget({ file, single: true }, files)).join(':')
    )
  }
  const host = randomUUID()
  const extension = new URL(import.meta.url).pathname.endsWith('.ts') ? 'ts' : 'js'
  const apiUrl = new URL('./public-api.' + extension, import.meta.url).href
  let hooks: ReturnType<typeof registerHooks> | undefined
  let closed = false
  let pending = 0

  function enableResolution() {
    hooks ??= registerHooks({
      resolve(specifier, context, next) {
        if (!inRoots(context.parentURL)) return next(specifier, context)
        const parent = new URL(context.parentURL)
        const version = parent.searchParams.get('aurabot')
        const scope = versions.get(version)
        if (!scope) return next(specifier, context)

        if (specifier === 'aurabot' || specifier === '@aurabot/plugin-api') {
          return { shortCircuit: true, format: 'module', url: apiUrl }
        }
        if (specifier.startsWith('.') && specifier.endsWith('.js')) {
          const js = new URL(specifier, parent)
          const ts = new URL(js.href.slice(0, -3) + '.ts')
          if (!existsSync(fileURLToPath(js)) && existsSync(fileURLToPath(ts))) specifier = ts.href
        }
        const result = next(specifier, context)
        if (result.url.includes('/node_modules/')) return result
        if (!result.url.startsWith(scope.directory)) {
          if (!scope.root || !result.url.startsWith(scope.root) || !/\.[jt]s$/.test(result.url))
            return result
          record(scope.path, scope.shared, fileURLToPath(result.url))
        }
        const url = new URL(result.url)
        url.searchParams.set('aurabot', version)
        return { ...result, url: url.href }
      },
      load(url, context, next) {
        if (!inRoots(url) || !versions.has(new URL(url).searchParams.get('aurabot')))
          return next(url, context)
        const path = fileURLToPath(url)
        if (path.endsWith('.ts')) {
          return {
            format: 'module',
            shortCircuit: true,
            source: compilePlugin(path),
          }
        }
        if (path.endsWith('.js')) {
          return { format: 'module', shortCircuit: true, source: readFileSync(path, 'utf8') }
        }
        return next(url, context)
      },
    })
  }

  async function importSource(source: Source) {
    enableResolution()
    const initial = stamp(source)

    const before = initial.split(':', 1)[0]
    const directory = pathToFileURL(resolve(source.dir) + sep).href
    const version = host + ':' + directory + ':' + initial
    if (!versions.has(version)) {
      const root =
        source.developmentRoot && pathToFileURL(resolve(source.developmentRoot) + sep).href
      versions.set(version, { path: source.dir, directory, root, shared: new Set() })
    }
    const previous = dependencies.get(source.dir)
    const shared = versions.get(version)!.shared
    if (source.developmentRoot && previous !== shared) {
      forget(source.dir)
      dependencies.set(source.dir, shared)
      for (const file of shared) record(source.dir, shared, file)
    }
    const url = pathToFileURL(source.file)
    url.searchParams.set('aurabot', version)
    const mod = await import(url.href).catch((error) => {

      for (const file of previous || []) record(source.dir, shared, file)
      throw error
    })
    const loaded = source.developmentRoot ? stamp(source) : initial
    return { mod, stamp: before !== loaded.split(':', 1)[0] ? initial : loaded }
  }

  function cleanup() {
    if (!closed || pending) return
    hooks?.deregister()
    versions.clear()
    dependencies.clear()
    consumers.clear()
  }

  return {
    stamp,
    forget,
    consumers: (file: string) => consumers.get(file) || empty,
    async load(source: Source) {
      if (closed) throw new Error('插件加载器已关闭')
      pending++
      try {
        return await importSource(source)
      } catch (error) {
        if (
          error instanceof ReferenceError &&
          /(?:^|\s)(module|exports|require) is not defined/.test(error.message)
        )
          throw new Error('插件只支持 ESM；请使用 import 与具名 export', { cause: error })
        throw error
      } finally {
        pending--
        cleanup()
      }
    },
    dispose() {
      closed = true
      cleanup()
    },
  }
}
