import assert from 'node:assert/strict'
import test from 'node:test'
import { resolve } from 'node:path'
import { registerUpdateRoutes } from '../../packages/app/panel/system/update.ts'
import { sameWorkspaceFolder } from '../../client/tabs/workspace/folder.ts'
import { configIcons, pageIcons } from '../../client/core/ui/config-icons.ts'
import { navSections } from '../../client/core/nav-sections.ts'
import { isPanelTabChange } from '../../client/core/plugin-tabs.ts'

test('侧栏系统入口和重复的扩展图标使用不同的简洁线稿', () => {
  const pages = Array.from({ length: 35 }, (_, i) =>
    ({ id: String(i), path: [configIcons.about, undefined, 'M2 4h4', 'M'.repeat(300)][i % 4] }))
  const reserved = navSections.map(section => section.icon)
  const folders = Array.from({ length: 12 }, (_, i) => ({ id: 'folder:' + i }))
  const ext = [...folders, ...pages, { id: 'duplicate', path: reserved[0] }, { id: 'empty', path: {} }]
  const all = [...reserved, ...Object.values(configIcons), ...pageIcons(ext, reserved).values()]
  assert.equal(new Set(all).size, all.length)
  assert.ok(all.every(icon => icon.startsWith('M') && icon.length < 100))
})

test('市场与同分组的组合插件共享页面，独立配置仍走页面切换', () => {
  const market = ['market', 'market:personas', 'market:scripts', 'modules']
  for (const a of market) for (const b of market) assert.equal(isPanelTabChange(a, b, []), a !== b)
  const pair = [{ id: 'voice' }, { id: 'asr' }]
  assert.equal(isPanelTabChange('voice', 'ext:asr', pair), true)
  assert.equal(isPanelTabChange('ext:asr', 'voice', pair), true)
  assert.equal(isPanelTabChange('voice', 'ext:asr', pair, {
    rootId: 'root', instances: [{ moduleId: 'voice', groupId: 'sub' }],
  }), false)
  assert.equal(isPanelTabChange('ext:gif-to-grid', 'ext:image-recovery',
    [{ id: 'gif-to-grid' }, { id: 'image-recovery', configured: false }]), true)
  assert.equal(isPanelTabChange('market', 'memory', []), false)
  assert.equal(isPanelTabChange('ext:one', 'ext:two', []), false)
})

test('工作区路径按宿主机区分 Windows 和 POSIX，取消或没有图形界面不执行文件操作', async () => {
  assert.equal(sameWorkspaceFolder('C:\\data\\Chat', 'c:/DATA/chat/ '), true)
  assert.equal(sameWorkspaceFolder('/data/Chat', '/data/chat'), false)
  assert.equal(sameWorkspaceFolder('/data/chat/', '/data/chat'), true)
  assert.equal(sameWorkspaceFolder('', '/'), false)
  const routes = new Map()
  const current = resolve('test', 'workspace-before')
  let count = 0, finish
  const cfg = { workspaceDir: current }
  registerUpdateRoutes({
    http: { route: (path, fn) => routes.set(path, fn) }, ROOT: process.cwd(), PKG: { version: '1.0.0' },
    getConfig: () => cfg,
    pick: async opts => {
      count++
      assert.ok(opts.directoryOnly)
      assert.equal(opts.initialDir, current)
      return new Promise(resolve => { finish = resolve })
    },
  })
  const pick = method => routes.get('/workspace/pick')({ method })
  assert.equal((await pick('GET')).ok, false)
  const pending = pick('POST')
  assert.equal((await pick('POST')).ok, false)
  assert.equal(count, 1)
  finish({ ok: true, cancelled: true })
  assert.equal((await pending).cancelled, true)
  const headless = pick('POST')
  finish({ ok: false, fallback: true })
  assert.equal((await headless).fallback, true)
  const finallySelected = pick('POST')
  finish({ ok: true, path: resolve('new-chat') })
  assert.equal((await finallySelected).path, resolve('new-chat'))
  assert.deepEqual(cfg, { workspaceDir: current })
})
