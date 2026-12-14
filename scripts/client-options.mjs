import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PANEL_ID = 'dsh-aurabot-qq'

export function wrap(code) {
  return `window.__ModuleLoader__.load({
  id: '${PANEL_ID}',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
${code}
    return module.exports
  },
})
`
}

export const baseOptions = {
  entryPoints: [join(ROOT, 'client', 'index.ts')],
  bundle: true,
  loader: { '.css': 'text', '.worker.js': 'text' },
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',

  external: ['react'],

  minify: false,
  minifyWhitespace: true,
  legalComments: 'none',

  charset: 'utf8',
  logLevel: 'silent',
}
