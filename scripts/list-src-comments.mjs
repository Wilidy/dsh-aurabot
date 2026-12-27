import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from '@typescript/typescript6'

const root = fileURLToPath(new URL('../', import.meta.url))
const src = join(root, 'src')
const reportDir = join(root, '.futures')
const report = join(reportDir, 'src-comments.md')

async function files(dir) {
  const result = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) result.push(...(await files(path)))
    else if (entry.isFile() && /\.(?:ts|tsx|mts|cts)$/.test(entry.name)) result.push(path)
  }
  return result.sort()
}

function commentGroups(path, text) {
  const ast = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ast.languageVariant, text)
  const groups = []
  const line = (pos) => ast.getLineAndCharacterOfPosition(pos).line + 1

  function visit(node) {
    if (ts.isJSDoc(node)) return
    if (node.kind > ts.SyntaxKind.LastToken) {
      for (const child of node.getChildren(ast)) visit(child)
      return
    }
    const end = node.getStart(ast)
    scanner.setTextPos(node.getFullStart())
    while (scanner.getTextPos() < end) {
      const kind = scanner.scan()
      if (
        kind !== ts.SyntaxKind.SingleLineCommentTrivia &&
        kind !== ts.SyntaxKind.MultiLineCommentTrivia
      )
        continue
      const pos = scanner.getTokenPos()
      const stop = scanner.getTextPos()
      const previous = groups.at(-1)
      const comment = text.slice(pos, stop)
      if (previous && line(pos) <= previous.last + 1 && !text.slice(previous.end, pos).trim()) {
        previous.last = line(stop - 1)
        previous.end = stop
        previous.text += '\n' + comment
      } else {
        groups.push({ first: line(pos), last: line(stop - 1), end: stop, text: comment })
      }
    }
  }

  visit(ast)
  return groups
}

const entries = []
const sources = await files(src)
for (const path of sources) {
  for (const group of commentGroups(path, await readFile(path, 'utf8'))) {
    entries.push({ ...group, path: relative(root, path).replaceAll('\\', '/') })
  }
}
const dense = entries.filter((e) => e.last > e.first)
dense.sort((a, b) => b.last - b.first - (a.last - a.first))
const singles = entries.filter((e) => e.last === e.first)
const lines = [
  '# src 中的 TypeScript 注释',
  '',
  `扫描 ${sources.length} 个文件，找到 ${entries.length} 组注释。连续占两行及以上的有 ${dense.length} 组，按行数从多到少排列。行号对应生成清单时的源码。`,
  '',
  '在框架根目录运行 `node scripts/list-src-comments.mjs` 可重新生成。',
  '',
]
for (const [title, rows] of [
  ['多行注释', dense],
  ['单行注释', singles],
]) {
  lines.push('## ' + title, '')
  for (const entry of rows) {
    const label =
      entry.path + ':' + entry.first + (entry.last > entry.first ? '–' + entry.last : '')
    const fence = '`'.repeat(
      Math.max(3, ...Array.from(entry.text.matchAll(/`+/g), (m) => m[0].length + 1)),
    )
    lines.push(
      `[${label}](../${entry.path}#L${entry.first})`,
      '',
      fence + 'ts',
      entry.text,
      fence,
      '',
    )
  }
}
await mkdir(reportDir, { recursive: true })
await writeFile(report, lines.join('\n'), 'utf8')
console.log(
  `${sources.length} 个文件，${dense.length} 组多行注释，${singles.length} 组单行注释。报告见 ${relative(root, report)}`,
)
