import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { harnessAt } from '../../scripts/resolve-harness.mjs'
import { newestHarness, syncHarness } from '../../scripts/sync-harness.mjs'

const tags = { latest: '0.2.2-rc.5', next: '0.3.0-rc.1' }

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-harness-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { cached: {}, managedDir: dir }
}

function fakeInstall(dir, version) {
  const root = join(dir, 'node_modules', '@deepseek-ai', 'dsh')
  mkdirSync(join(root, 'lib'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh', version, bin: { dsh: 'lib/bin.js' },
  }))
  writeFileSync(join(root, 'lib', 'bin.js'), '')
}

test('Harness 比较正式版和 RC，忽略 alpha、非法标签及降级', () => {
  assert.equal(newestHarness(tags), tags.next)
  assert.equal(newestHarness({ ...tags, latest: '0.3.0' }), '0.3.0')
  assert.equal(newestHarness({ ...tags, next: '0.4.0-alpha.1' }), tags.latest)
  assert.equal(newestHarness(tags, '0.3.0-rc.10'), '0.3.0-rc.10')
  assert.equal(newestHarness({ latest: '0.3.0-rc.9', next: '0.3.0-rc.10' }), '0.3.0-rc.10')
  assert.equal(newestHarness({ next: '0.4.0 & test' }), undefined)
})

test('首次安装和后续检查使用相同目录，重复执行不重装', async (t) => {
  const settings = fixture(t)
  let checks = 0
  const installed = []
  for (const next of [tags.next, tags.next, '0.3.0-rc.2']) {
    await syncHarness({
      env: {}, settings,
      getTags: async () => {
        checks++
        return { ...tags, next }
      },
      installVersion(dir, version) {
        installed.push(version)
        fakeInstall(dir, version)
      },
    })
  }
  assert.equal(checks, 3)
  assert.deepEqual(installed, [tags.next, '0.3.0-rc.2'])
  assert.equal(harnessAt(settings.managedDir).version, '0.3.0-rc.2')
})

test('未取到标签时不修改现有安装，缺失新入口不能报告成功', async (t) => {
  const settings = fixture(t)
  fakeInstall(settings.managedDir, tags.latest)
  const options = { env: {}, settings, installVersion: () => {} }
  await assert.rejects(syncHarness({ ...options, getTags: async () => ({}) }), /npm/)
  await assert.rejects(syncHarness({ ...options, getTags: async () => tags }), /启动入口/)
  assert.equal(harnessAt(settings.managedDir).version, tags.latest)
})

test('CI、跳过更新或显式选用其他 Harness 时不联网', async (t) => {
  const settings = fixture(t)
  const getTags = () => assert.fail('不应访问 npm')
  for (const env of [{ CI: 'true' }, { DSH_BIN: 'manual' }, { AURABOT_SKIP_HARNESS_UPDATE: '1' }])
    await syncHarness({ env, settings, getTags })
  const other = fixture(t)
  fakeInstall(other.managedDir, tags.latest)
  settings.cached.bin = harnessAt(other.managedDir).bin
  await syncHarness({ env: {}, settings, getTags })
})
