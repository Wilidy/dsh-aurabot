import { parse } from 'acorn'
import { basename, dirname, join, relative } from 'node:path'

export function compiledManifest(code) {
  const pkg = JSON.parse(code)
  if (pkg.aurabot?.kind !== 'adapter' || !pkg.main?.endsWith('.ts')) return code
  pkg.main = pkg.main.replace(/\.ts$/, '.js')
  return JSON.stringify(pkg, null, 2) + '\n'
}

export function resolveBuiltinImports(lib, file, code) {
  if (basename(file) === 'package.json') return compiledManifest(code)
  if (!/\.[jt]s$/.test(file) || !code.includes('aurabot')) return code
  const local = relative(lib, file).replaceAll('\\', '/')
  if (!local.startsWith('packages/modules/')) return code
  const program = parse(code, { sourceType: 'module', ecmaVersion: 'latest' })
  const api = file.endsWith('.ts') ? 'public-api.ts' : 'public-api.js'
  const target = relative(dirname(file), join(lib, 'src/core/module', api)).replaceAll(
    '\\',
    '/',
  )
  for (const statement of program.body.reverse()) {
    if (statement.source?.value !== 'aurabot') continue
    code =
      code.slice(0, statement.source.start) +
      JSON.stringify(target) +
      code.slice(statement.source.end)
  }
  return code
}
