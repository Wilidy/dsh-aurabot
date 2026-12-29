import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { registerBootstrap } from '../../packages/app/panel/system/bootstrap.ts'
import { hostUptime, issueEnvironment } from '../../client/shell/environment.ts'

test('宿主运行时间按整分钟、小时和天进位', () => {
  assert.equal(hostUptime(45), '45 秒')
  assert.equal(hostUptime(3599), '59 分钟')
  assert.equal(hostUptime(3600), '1 小时')
  assert.equal(hostUptime(402 * 60), '6 小时 42 分钟')
  assert.equal(hostUptime(86400), '1 天')
  assert.equal(hostUptime(86400 + 402 * 60), '1 天 6 小时 42 分钟')
})

function machineSnapshot() {
  const routes = new Map()
  registerBootstrap({
    http: { route: (path, handler) => routes.set(path, handler) },
    VERSION: '2.0.0-test',
  })
  return JSON.parse(JSON.stringify(routes.get('/panel/machine')().machine))
}

test('状态接口只公开宿主版本、系统类型与资源指标', () => {
  const machine = machineSnapshot()
  assert.deepEqual(Object.keys(machine).sort(), [
    'arch',
    'cpu',
    'cpuModel',
    'logicalCpus',
    'memory',
    'runtime',
    'system',
    'total',
    'uptime',
    'version',
  ])
  assert.equal(machine.arch, process.arch)
  assert.equal(machine.runtime.node, process.versions.node)
  assert.equal(machine.runtime.electron, process.versions.electron)
  assert.match(machine.system, /^[\w]+(?: [\d.]+)?$/)
  assert.ok(machine.total > 0 && machine.memory >= 0)
  assert.ok(machine.logicalCpus >= 0)
  assert.match(issueEnvironment(machine), /DeepSeek Harness：未识别/)
})

test('只从本次启动的 Harness 取版本，不复制本地安装路径', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-private-'))
  const original = process.argv[1]
  t.after(() => {
    process.argv[1] = original
    rmSync(root, { recursive: true, force: true })
  })
  mkdirSync(join(root, 'lib'))
  process.argv[1] = join(root, 'lib', 'bin.js')
  writeFileSync(process.argv[1], '')
  const pkg = join(root, 'package.json')
  writeFileSync(pkg, JSON.stringify({ name: 'another-cli', version: '1.0.0' }))
  assert.equal(machineSnapshot().harnessVersion, undefined)
  writeFileSync(pkg, JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2-rc.5' }))
  const text = issueEnvironment(machineSnapshot())
  assert.match(text, /DeepSeek Harness：0\.2\.2-rc\.5/)
  assert.doesNotMatch(text, /aurabot-private/)
})

test('Issue 摘要显示 Electron 内置 Node，忽略账号、路径、环境变量和其他扩展字段', () => {
  const sample = {
    ...machineSnapshot(),
    cpuModel: 'Test CPU',
    logicalCpus: 8,
    cpu: 0,
    memory: 4 * 2 ** 30,
    total: 16 * 2 ** 30,
    runtime: {
      node: '22.18.0',
      electron: '38.0.0',
      chrome: '140.0.0',
      v8: '14.0',
      private: 'SECRET',
    },
    hostname: 'SECRET',
    cwd: '/home/SECRET',
    env: { TOKEN: 'SECRET' },
    connections: [{ nickname: 'SECRET', id: '123456789' }],
  }
  const text = issueEnvironment(sample)
  assert.match(text, /AuraBot：2\.0\.0-test/)
  assert.match(text, /Electron 38\.0\.0 内置 Node\.js 22\.18\.0/)
  assert.match(text, /Chromium：140\.0\.0/)
  assert.match(text, /V8 14\.0/)
  assert.match(text, /Test CPU · 8 个逻辑处理器 · 占用 0%/)
  assert.match(text, /4\.0 GiB \/ 16\.0 GiB（25%）/)
  assert.doesNotMatch(text, /SECRET|123456789|undefined|null/)
  const native = issueEnvironment({ ...sample, runtime: { node: '24.0.0' }, cpu: null })
  assert.match(native, /宿主运行时：Node\.js 24\.0\.0/)
  assert.doesNotMatch(native, /Electron|Chromium|占用|undefined|null/)
})
