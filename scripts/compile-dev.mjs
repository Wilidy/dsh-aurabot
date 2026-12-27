import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import ts from '@typescript/typescript6'
import { resolveBuiltinImports } from './builtin-imports.mjs'

const root = dirname(import.meta.dirname)
const project = join(root, 'tsconfig.json')
const config = ts.readConfigFile(project, ts.sys.readFile)
const parsed = ts.parseJsonConfigFileContent(config.config ?? {}, ts.sys, root, {}, project)
const diagnostics = config.error ? [config.error] : [...parsed.errors]
const output = new Map()
if (!diagnostics.length) {
  const program = ts.createProgram(parsed.fileNames, parsed.options)
  diagnostics.push(...ts.getPreEmitDiagnostics(program))
  if (!diagnostics.length) {
    const result = program.emit(undefined, (file, text, bom) => {
      output.set(file, (bom ? '\uFEFF' : '') + text)
    })
    diagnostics.push(...result.diagnostics)
  }
}
if (diagnostics.length) {
  console.error(ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => root,
    getNewLine: () => '\n',
  }))
  process.exitCode = 1
} else {
  for (const [file, code] of output) {
    const content = resolveBuiltinImports(parsed.options.outDir, file, code)
    try {
      if (readFileSync(file, 'utf8') === content) continue
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      mkdirSync(dirname(file), { recursive: true })
    }
    const temp = `${file}.${process.pid}.tmp`
    try {
      writeFileSync(temp, content, 'utf8')
      renameSync(temp, file)
    } finally {
      rmSync(temp, { force: true })
    }
  }
}
