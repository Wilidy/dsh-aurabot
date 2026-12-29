import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { launchMode } from '../../scripts/launch-mode.mjs'

const { scripts } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const cli = name => scripts[name].split(' ').slice(2)

test('开发与生产预览共用源码入口，仅显式选择开发模式时设置 AURABOT_DEV=1', () => {
  assert.deepEqual(launchMode(cli('dev')), { checkout: true, development: true, AURABOT_DEV: '1' })
  const preview = launchMode(cli('prod'))
  assert.deepEqual(preview, { checkout: true, development: false, AURABOT_DEV: '0' })
  assert.deepEqual(launchMode([...cli('dev'), '--env=production', '--safe']), preview)
  assert.deepEqual(launchMode(['dev']), preview)
  assert.deepEqual(launchMode(cli('start')), { checkout: false, development: false, AURABOT_DEV: '0' })
  assert.throws(() => launchMode(['dev', '--env=typo']), /--env/)
})
