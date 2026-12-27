import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPluginContext } from '../../src/core/module/context/plugin-context.ts'
import { edgeInstalled, installEdge } from '../../packages/modules/voice/tts/index.ts'
import { createPythonRuntime } from '../../src/core/runtime/python/index.ts'
import { normalize } from '../../src/core/config/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'

function setup() {
  const service = createPythonRuntime({
    scope: { run: (fn, signal) => fn(signal || new AbortController().signal) },
  })
  return { service }
}

test('检测环境无需注册服务，不会从旧自主计划设置新建 Python 配置', () => {
  assert.equal(normalize({ ext: { autotelic: { pythonBin: 'previous' } } }).ext.python, undefined)
})

test('明确指定失效解释器时不会退回宿主；拒绝相对环境目录', async () => {
  const { service } = setup()
  assert.equal(service.detect({ executable: process.execPath }), null)
  assert.equal(service.detect({ executable: 'aurabot-missing-python-for-test' }), null)
  await assert.rejects(service.prepare('relative'), /绝对路径/)
})

test('检测真实解释器、版本和模块，准备并复用独立虚拟环境', async (t) => {
  const { service } = setup()
  const host = service.detect({ modules: ['json', 'aurabot_missing_module', 'ensurepip'] })
  if (!host) return t.skip('此宿主没有 Python 3')
  assert.ok(isAbsolute(host.path))
  assert.match(host.version, /^3\.\d+\.\d+$/)
  assert.equal(host.modules.json, true)
  assert.equal(host.modules.aurabot_missing_module, false)
  assert.equal(service.detect({ force: true }).path, host.path)
  if (!host.modules.ensurepip) return t.skip('此宿主缺少 venv 的 ensurepip 组件')
  const root = mkdtempSync(join(tmpdir(), 'aurabot-python-'))
  t.after(() => cleanupDir(root))
  const dir = join(root, 'plugin env')
  const bin = await service.prepare(dir, { version: host.version })
  assert.notEqual(bin, host.path)
  assert.equal(service.detect({ executable: bin }).version, host.version)
  assert.equal(await service.prepare(dir), bin)
})

test('不暴露 ctx.python，Edge TTS 可独立检测插件环境', async (t) => {
  const ctx = await createPluginContext(
    {
      id: 'consumer',
      log: {},
      http: {},
      onDispose(fn) {
        t.after(fn)
        return fn
      },
    },
    {},
  )
  assert.throws(() => ctx.python, /without inject/)
  assert.equal((await installEdge(null, null)).ok, false)
  const runtime = {
    detect({ executable, modules, userSite }) {
      if (executable === undefined) {
        assert.equal(userSite, true)
        return null
      }
      assert.ok(isAbsolute(executable))
      assert.deepEqual(modules, ['edge_tts'])
      return { path: executable, version: '3.12.9', modules: { edge_tts: true } }
    },
  }
  assert.ok(edgeInstalled(runtime))
})
