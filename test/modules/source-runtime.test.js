import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { ROOT } from '../../scripts/client-options.mjs'

test('源码版按实际前端依赖复用缓存，失败时保留可用产物', async (t) => {
  mkdirSync(join(ROOT, '.build'), { recursive: true })
  const dir = mkdtempSync(join(ROOT, '.build', 'source-runtime-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  for (const name of ['scripts', 'client', 'packages', 'dist']) mkdirSync(join(dir, name))
  for (const file of ['client-options.mjs', 'source-runtime.mjs', 'builtin-imports.mjs'])
    copyFileSync(join(ROOT, 'scripts', file), join(dir, 'scripts', file))
  const write = (path, text) => writeFileSync(join(dir, path), text)
  const output = () => readFileSync(join(dir, 'dist/client.js'), 'utf8')
  write('package.json', '{"version":"2.0.0-beta.34"}')
  write('client/index.ts', "import css from '../packages/theme.css'\nexport default css")
  write('packages/theme.css', '.first {}')
  write('dist/client.js', 'old build')
  const { buildClient } = await import(pathToFileURL(join(dir, 'scripts/source-runtime.mjs')))
  assert.equal(await buildClient(), true)
  assert.match(output(), /\.first/)
  assert.equal(await buildClient(), false)
  assert.equal(await buildClient({ force: true }), true)
  assert.equal(await buildClient(), false)
  write('packages/theme.css', '.other {}')
  assert.equal(await buildClient(), true)
  assert.match(output(), /\.other/)
  write('package.json', '{"version":"2.0.0-beta.35"}')
  assert.equal(await buildClient(), true)
  write('dist/client.js', 'truncated')
  assert.equal(await buildClient(), true)
  const valid = output()
  write('client/index.ts', 'export const =')
  await assert.rejects(buildClient())
  assert.equal(output(), valid)
  assert.equal(readdirSync(join(dir, 'dist')).some((name) => name.includes('.tmp-')), false)
  write('client/index.ts', 'export default "recovered"')
  assert.equal(await buildClient(), true)
  assert.match(output(), /recovered/)
  assert.equal(await buildClient(), false)
})
