import { readFileSync, realpathSync, statSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { parse, type Expression } from 'acorn'
import { isSchema, Schema, schemaToSettings } from '../../config/shape/schema.ts'
import type { ModuleDef, UserModule } from '../loader.ts'

const factories = new Set([
  'object',
  'array',
  'dict',
  'tuple',
  'union',
  'intersect',
  'const',
  'string',
  'number',
  'boolean',
  'natural',
  'percent',
  'date',
  'path',
  'dynamic',
  'bot',
  'channel',
  'bitset',
])
const modifiers = new Set([
  'default',
  'role',
  'title',
  'description',
  'required',
  'min',
  'max',
  'step',
  'hidden',
  'disabled',
  'collapse',
  'experimental',
  'deprecated',
  'visibleWhen',
  'requiredUnless',
])

function declarations(source: string) {
  const reexports = new Map<string, { file: string; key: string }>()
  const values = new Map<string, Expression>()
  const exposed = new Map<string, string>()
  const imports = new Map<string, { file: string; key: string }>()
  const schemaNames = new Set<string>()
  for (const statement of parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body) {
    if (statement.type === 'ImportDeclaration' && String(statement.source.value).startsWith('./')) {
      for (const spec of statement.specifiers) {
        if (spec.type === 'ImportSpecifier' && spec.imported.type === 'Identifier')
          imports.set(spec.local.name, { file: String(statement.source.value), key: spec.imported.name })
      }
    }
    if (
      statement.type === 'ImportDeclaration' &&
      ['aurabot', '@aurabot/plugin-api'].includes(String(statement.source.value))
    ) {
      for (const spec of statement.specifiers)
        if (
          spec.type === 'ImportSpecifier' &&
          spec.imported.type === 'Identifier' &&
          spec.imported.name === 'Schema'
        )
          schemaNames.add(spec.local.name)
    }
    const exported = statement.type === 'ExportNamedDeclaration'
    if (exported)
      for (const spec of statement.specifiers)
        if (spec.exported.type === 'Identifier' && spec.local.type === 'Identifier') {
          exposed.set(spec.exported.name, statement.source ? '' : spec.local.name)
          if (statement.source)
            reexports.set(spec.exported.name, { file: String(statement.source.value), key: spec.local.name })
        }
    const decl = exported ? statement.declaration : statement
    if (decl?.type !== 'VariableDeclaration' || decl.kind !== 'const') continue
    for (const { id, init } of decl.declarations) {
      if (id.type !== 'Identifier' || !init) continue
      values.set(id.name, init)
      if (exported) exposed.set(id.name, id.name)
    }
  }

  for (const [name, local] of exposed) {
    const node = values.get(local)
    const ref = imports.get(node?.type === 'Identifier' ? node.name : local)
    if (ref) reexports.set(name, ref)
  }
  let budget = 4096
  function read(node: Expression, depth = 0): any {
    if (--budget < 0 || depth > 48) throw Error('声明过大')
    const next = (child: Expression) => read(child, depth + 1)
    if (
      node.type === 'Literal' &&
      (node.value === null || ['string', 'number', 'boolean'].includes(typeof node.value))
    )
      return node.value
    if (node.type === 'TemplateLiteral' && !node.expressions.length)
      return node.quasis[0].value.cooked
    if (node.type === 'Identifier' && values.has(node.name)) return next(values.get(node.name)!)
    if (
      node.type === 'UnaryExpression' &&
      node.operator === '-' &&
      node.argument.type === 'Literal' &&
      typeof node.argument.value === 'number'
    )
      return -node.argument.value
    if (node.type === 'ArrayExpression')
      return node.elements.map((element) => {
        if (!element || element.type === 'SpreadElement') throw Error('非静态数组')
        return next(element)
      })
    if (node.type === 'ObjectExpression') {
      const result: Record<string, unknown> = {}
      for (const prop of node.properties) {
        if (prop.type !== 'Property' || prop.computed || prop.method || prop.kind !== 'init')
          throw Error('非静态属性')
        const key =
          prop.key.type === 'Identifier'
            ? prop.key.name
            : prop.key.type === 'Literal'
              ? String(prop.key.value)
              : ''
        if (!key || ['__proto__', 'constructor', 'prototype'].includes(key))
          throw Error('不支持的属性')
        result[key] = next(prop.value as Expression)
      }
      return result
    }
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
      const { object, property, computed } = node.callee
      if (computed || property.type !== 'Identifier' || object.type === 'Super')
        throw Error('非静态方法')
      const method = property.name
      const factory = object.type === 'Identifier' && schemaNames.has(object.name)
      const target = factory ? Schema : next(object)
      if (factory ? factories.has(method) : isSchema(target) && modifiers.has(method))
        return target[method](
          ...node.arguments.map((arg) => {
            if (arg.type === 'SpreadElement') throw Error('非静态参数')
            return next(arg)
          }),
        )
    }
    throw Error('非静态声明')
  }
  return {
    reexports,
    has: (name: string) => exposed.has(name),
    get(name: string) {
      const node = values.get(exposed.get(name) ?? '')
      if (!node) return
      try {
        return read(node)
      } catch {
        return undefined
      }
    },
  }
}

function staticSchema(root: string, file: string, data: ReturnType<typeof declarations>, key: string, depth = 0) {
  const schema = data.get(key)
  if (isSchema(schema) || depth >= 4) return schema
  const ref = data.reexports.get(key)
  if (!ref || !/^\.\/(?:[\w-]+\/)*[\w-]+(?:\.(?:m?js|ts))?$/.test(ref.file)) return
  const entry = resolve(dirname(file), ref.file)
  const candidates = /\.(?:m?js|ts)$/.test(entry)
    ? file.endsWith('.ts') ? [entry.replace(/\.js$/, '.ts'), entry] : [entry]
    : [entry + '.ts', entry + '.js', entry + '.mjs']
  const path = candidates.find(candidate => statSync(candidate, { throwIfNoEntry: false })?.isFile())
  if (!path) return
  const actual = realpathSync(path)
  const rel = relative(root, actual)
  if (isAbsolute(rel) || rel.startsWith('..' + sep) || statSync(actual).size > 2 * 1024 * 1024) return
  const text = readFileSync(actual, 'utf8')
  const next = declarations(actual.endsWith('.ts') ? stripTypeScriptTypes(text) : text)
  return staticSchema(root, actual, next, ref.key, depth + 1)
}

export function panelMetadata(source: UserModule): ModuleDef {
  const def: ModuleDef = { ...source.manifest, id: source.id }
  try {
    const file = realpathSync(String(source.file))
    const path = relative(realpathSync(source.dir), file)
    if (isAbsolute(path) || path.startsWith('..' + sep)) return def
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return def
    const code = readFileSync(file, 'utf8')
    const data = declarations(file.endsWith('.ts') ? stripTypeScriptTypes(code) : code)
    for (const key of ['reusable', 'scoped'] as const) {
      if (!data.has(key)) continue
      const value = data.get(key)
      if (typeof value !== 'boolean' || (def[key] !== undefined && def[key] !== value)) {
        def.reusable = false
        def.scoped = false
        def.configUnavailable = true
        return def
      }
      def[key] = value
    }
    for (const key of ['name', 'description', 'version', 'usage', 'panel'] as const) {
      if (def[key] && key !== 'panel') continue
      const value = data.get(key)
      if (typeof value === 'string') def[key] = value
    }
    if (!def.configSections) {
      const sections = data.get('configSections')
      if (Array.isArray(sections))
        def.configSections = sections.filter(
          (s) =>
            typeof s?.title === 'string' &&
            Array.isArray(s.fields) &&
            s.fields.every((k: unknown) => typeof k === 'string'),
        )
    }
    if (!def.settings?.length && (data.has('config') || data.has('Config'))) {
      const key = data.has('config') ? 'config' : 'Config'
      const schema = staticSchema(realpathSync(source.dir), file, data, key)
      if (isSchema(schema)) {
        def.config = schema
        def.settings = schemaToSettings(schema)
      } else def.configUnavailable = true
    }
  } catch {
    if (!def.settings?.length) def.configUnavailable = true
  }
  return def
}
