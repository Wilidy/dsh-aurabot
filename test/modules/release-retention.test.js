import test from 'node:test'
import assert from 'node:assert/strict'
import { sameFrameworkChannel, usesCanvasLayout, v2ReleaseKind } from '../../src/core/runtime/release-policy.ts'
import { createUpdateChecker } from '../../src/core/runtime/update.ts'
import { obsoleteBetas } from '../../.github/scripts/prune-betas.mjs'

const tag = 'v2.0.0-beta.45'
const row = (tag_name, id = 1) => ({ tag_name, id, prerelease: true, draft: false, assets: [] })
const asset = name => ({ name, digest: 'sha256:' + 'a'.repeat(64), state: 'uploaded', size: 123 })
function fixture(currentTag = tag) {
  const current = row(currentTag, 50)
  current.assets = [
    asset('aurabot-' + currentTag.slice(1) + '.tgz'),
    ...['model.onnx', 'vocab.txt', 'LICENSE.txt', 'README.md'].map(n => asset('debouncer-small-' + n)),
  ]
  return [current, { ...row('v2-latest'), assets: [asset('aurabot.tgz')] }, row('v2.0.0-beta.44', 44)]
}

test('only remove older numeric V2 beta releases, never aliases, drafts or stable releases', () => {
  const rows = [
    ...fixture(), row('v2.0.0-beta.9', 9), row('v2-development'), row('v2.0.0'), row('v1.3.2'),
    row('v2.0.0-beta.1-extra'), row('v2.0.0-rc.1'),
    { ...row('v2.0.0-beta.42'), prerelease: false }, { ...row('v2.0.0-beta.43'), draft: true },
  ]
  assert.deepEqual(obsoleteBetas(rows, tag).map(r => r.id), [44, 9])
  assert.deepEqual(obsoleteBetas(rows, 'v2.0.0'), [])
  assert.deepEqual(obsoleteBetas([...rows, row('v2.0.0-beta.100')], tag), [])
  assert.deepEqual(obsoleteBetas(rows.slice(0, 2), tag), [])
})

test('incomplete releases and stale installers prevent all cleanup', () => {
  for (const change of [
    rows => rows.shift(),
    rows => rows[0].assets.pop(),
    rows => { rows[0].assets[0].state = 'new' },
    rows => { rows[1].assets[0].digest = 'sha256:' + 'b'.repeat(64) },
  ]) {
    const rows = fixture()
    change(rows)
    assert.throws(() => obsoleteBetas(rows, tag))
  }
})

test('V2 beta retention compares minor, patch and build numbers across all 2.x versions', () => {
  const latest = 'v2.10.0-beta.1'
  const rows = [
    ...fixture(latest),
    row('v2.0.0-beta.45', 45),
    row('v2.9.99-beta.200', 46),
    row('v2.1.0-Beta.9', 47),
    row('v2.10.0-candy.1'),
    row('v2.0.0-Candy.1'),
    row('v2.0.0-candy'),
    row('v1.3.4-beta.1'),
    row('v3.0.0-beta.1'),
    row('v2.7.0-beta.2-extra'),
    { ...row('v2.1.0'), prerelease: false },
    { ...row('v1.3.4'), prerelease: false },
  ]
  assert.deepEqual(obsoleteBetas(rows, latest).map(r => r.id), [44, 45, 46, 47])
  assert.deepEqual(obsoleteBetas([...rows, row('v2.10.1-beta.1')], latest), [])
  for (const protectedTag of ['v2.10.0', 'v2.10.0-candy.1', 'v1.3.4', 'v2.0.0-canvas.1', 'v2.0.0-dive.1', 'v2-latest']) {
    assert.deepEqual(obsoleteBetas(rows, protectedTag), [])
  }
})

test('Dive 沿用 Canvas 备份格式，正式版和 Candy 不会收到 Dive 更新', () => {
  const dive = '2.0.0-dive.1'
  assert.ok(usesCanvasLayout(dive))
  assert.ok(usesCanvasLayout('2.0.0-canvas.7'))
  assert.ok(!usesCanvasLayout('2.0.0-beta.67'))
  assert.ok(!sameFrameworkChannel('2.0.0', dive))
  assert.ok(!sameFrameworkChannel('2.0.0-candy.1', dive))
  assert.ok(!sameFrameworkChannel(dive, '2.0.0-dive.x'))
  assert.ok(sameFrameworkChannel(dive, '2.0.0-ember.2'))
  assert.ok(!sameFrameworkChannel(dive, '2.0.0-ember.02'))
  assert.ok(!sameFrameworkChannel('2.0.0', '2.0.0-ember.2'))
})

test('V2 stable channel includes Candy and final releases, never V1 or other previews', async () => {
  assert.equal(v2ReleaseKind('v2.0.0-Candy.2'), 'candy')
  assert.equal(v2ReleaseKind('v2.1.0-candy'), 'candy')
  assert.equal(v2ReleaseKind('v2.1.0'), 'stable')
  assert.equal(v2ReleaseKind('v2.1.0-beta.2'), 'beta')
  assert.equal(v2ReleaseKind('v2.0.0-canvas.1'), 'canvas')
  assert.equal(v2ReleaseKind('v2.0.0-canvas.x'), 'preview')
  assert.equal(v2ReleaseKind('v2.0.0-canvas.01'), 'preview')
  assert.equal(v2ReleaseKind('v2.0.0-dive.1'), 'dive')
  assert.equal(v2ReleaseKind('v2.0.0-dive.01'), 'preview')
  assert.equal(v2ReleaseKind('v2.0.0-dive.x'), 'preview')
  assert.equal(v2ReleaseKind('v2.1.0-rc.1'), 'preview')
  const rows = [
    'v1.3.4', 'v2.0.0', 'v2.1.0-candy.1', 'v2.1.0-candy.12', 'v2.1.0-candy.9',
    'v2.2.0-beta.1', 'v2.4.0-canvas.1', 'v2.4.0-dive.1', 'v2.2.0-rc.1', 'v2.3.0-candy.bad', 'v2-latest',
  ].map(tag_name => ({ tag_name, prerelease: false, draft: false }))
  const check = createUpdateChecker({
    pkg: { name: 'dsh-aurabot-qq', version: '2.0.0' },
    channel: () => 'stable',
    fetchImpl: async () => Response.json(rows),
  })
  assert.equal((await check()).latest, '2.1.0-candy.12')
  rows.push({ tag_name: 'v2.1.0', prerelease: false, draft: false })
  assert.equal((await check({ force: true })).latest, '2.1.0')
})
