import { registerAdaptersTests } from './module-instances-adapters.cases.js'
import { registerRestartTests } from './module-instances-restart.cases.js'
import { registerCleanupTests } from './module-instances-cleanup.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModules } from '../../src/core/module/index.ts'
import { setTimeout as delay } from 'node:timers/promises'

const silent = { info() {}, debug() {}, warn() {}, error() {} }

function fixture(t, ext = {}, builtins = [], core = {}, readGroups) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-instances-'))
  const previousDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  let cfg = {
    modules: Object.fromEntries(builtins.map((def) => [def.id, { enabled: true }])),
    ext,
    safeMode: false,
    debug: false,
  }
  const warnings = []
  const modules = createModules({
    ctx: {},
    core,
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = next
    },
    logger: { child: () => ({ ...silent, warn: (...args) => warnings.push(args.join(' ')) }) },
    version: 'test',
    builtins,
    readGroups,
  })
  t.after(() => {
    modules.dispose()
    if (previousDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previousDir
  })
  return {
    dir,
    modules,
    warnings,
    config: () => cfg,
    setConfig(next) {
      cfg = next
    },
    setExt(next) {
      cfg = { ...cfg, ext: { ...cfg.ext, ...next } }
    },
    write(id, code) {
      cfg.modules[id] = { enabled: true }
      const path = join(dir, 'modules', id)
      mkdirSync(path, { recursive: true })
      writeFileSync(
        join(path, 'package.json'),
        JSON.stringify({ name: id, type: 'module', main: 'index.mjs', aurabot: { api: 3 } }),
      )
      writeFileSync(join(path, 'index.mjs'), code)
    },
  }
}

test('冷启动、重载和重复保存不实测；手动开启和测试均实测，业务错误和恢复唤醒面板', async (t) => {
  let checks = 0,
    tests = 0
  let issue = false
  const f = fixture(t, {}, [
    {
      id: 'broken',
      kind: 'service',
      apply() {
        throw Error('缺少依赖')
      },
    },
    {
      id: 'svc',
      kind: 'service',
      apply(ctx) {
        ctx.provide('generator', {
          async generate() {
            if (issue) throw Error('HTTP 503')
            return 'image'
          },
        })
        return {
          checkService() {
            checks++
            return false
          },
          testService() {
            tests++
            return true
          },
        }
      },
    },
  ])
  await f.modules.boot()
  const rows = (id) =>
    [f.modules.status(), f.modules.summarizeModules().modules].map((list) =>
      list.find((row) => row.id === id),
    )
  for (const row of rows('broken')) assert.equal(row.serviceError, '缺少依赖')
  for (const row of rows('svc')) assert.equal(row.serviceState, 'failed')
  await f.modules.reload('svc')
  assert.deepEqual([checks, tests], [1, 0])
  const on = f.config(),
    off = { ...on, modules: { ...on.modules, svc: { enabled: false } } }
  f.setConfig(off)
  await f.modules.sync()
  f.setConfig(on)
  await f.modules.sync()
  f.modules.testEnabledServices(off, on)
  f.modules.testEnabledServices(on, on)
  await delay(0)
  assert.deepEqual([checks, tests], [1, 1])
  assert.equal((await f.modules.testService('svc')).ok, true)
  assert.equal(tests, 2)
  const service = f.modules.services.require('generator')
  let view = await f.modules.healthUpdates(-1)
  assert.equal(view.entries.svc.serviceState, 'ready')
  issue = true
  const failed = f.modules.healthUpdates(view.revision)
  await assert.rejects(service.generate(), /503/)
  view = await failed
  assert.equal(view.entries.svc.serviceError, 'HTTP 503')
  await f.modules.reload('svc')
  for (const row of rows('svc')) assert.equal(row.serviceState, 'failed')
  const recovered = f.modules.healthUpdates(view.revision)
  issue = false
  assert.equal(await f.modules.services.require('generator').generate(), 'image')
  assert.equal((await recovered).entries.svc.serviceState, 'ready')
  assert.deepEqual([checks, tests], [1, 2])
})

function multiModuleSource(key, { reusable = true } = {}) {
  return `
    const { Schema } = globalThis.aurabot
    const state = globalThis[${JSON.stringify(key)}]
    import { join } from 'node:path'
    export const name = 'multi'
    export const reusable = ${reusable}
    export const kind = 'adapter'
    export const config = Schema.object({ tag: Schema.string().title('Tag') })
    export function apply(ctx, config) {
      if (ctx.dataDir() !== join(ctx.baseDir, 'data')) throw Error('实例的数据目录不在 baseDir/data')
      state.runs.push({ id: ctx.id, tag: ctx.config.tag, dir: ctx.dataDir() })
      ctx.server.get('/who', () => ({ tag: ctx.config.tag }))
      return { dispose() { state.disposed++ } }
    }
  `
}

function state(t, modules, key) {
  const previous = globalThis[key]
  const value = { runs: [], disposed: 0 }
  globalThis[key] = value
  t.after(() => {
    if (previous === undefined) delete globalThis[key]
    else globalThis[key] = previous
  })
  return { value, get: () => globalThis[key] }
}

registerAdaptersTests({ fixture, state, multiModuleSource })

registerRestartTests({ fixture, state, multiModuleSource })

registerCleanupTests({ fixture, state, multiModuleSource })
