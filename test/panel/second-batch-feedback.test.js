import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalize } from '../../src/core/config/index.ts'
import { GLOBAL_CONFIG_DEFAULTS } from '../../src/core/config/global.ts'
import { readAppearance } from '../../client/tabs/system/theme-state.ts'
import * as personaMod from '../../packages/modules/persona/index.ts'
import * as databaseMod from '../../packages/modules/database/index.ts'
import * as databaseSqliteMod from '../../packages/modules/database-sqlite/index.ts'
import * as loggerMod from '../../packages/modules/logger/index.ts'
import * as llmMod from '../../packages/modules/llm/index.ts'
import { registerPersonaRoutes } from '../../packages/app/panel/agent/personas.ts'
import { personaDir } from '../../src/persona/personas.ts'
import { askDialog } from '../../client/core/ui/dialog.ts'
import { dialogDocument } from '../helpers/dialog-document.js'

const read = (rel) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8')
const moduleFiles = ['ModulePanels.tsx', 'ExtensionPage.tsx', 'PluginMarket.tsx']
  .map(file => 'client/tabs/system/' + file)
const shellFiles = [
  'Panel.tsx', 'PanelLayout.tsx', 'PanelContent.tsx', 'PanelSidebar.tsx', 'PluginNotices.tsx',
  'panel-pages.ts', 'plugin-actions.ts', 'use-panel-data.ts', 'use-panel-edits.ts', 'use-panel-preferences.ts',
].map(file => 'client/shell/' + file)

test('1. 侧边栏平滑动画 & 2. 内置锁定插件不显示「内置核心」文案', () => {
  const tideCss = read('client/core/ui/tide.css')
  assert.match(tideCss, /transition:\s*grid-template-columns\s+220ms/)
  assert.match(tideCss, /\.v2-nav[\s\S]*?overflow:\s*hidden/)

  const pluginControls = read('client/core/ui/PluginControls.tsx')
  assert.ok(!pluginControls.includes('内置核心'), 'PluginControls 不应显示内置核心提示语')
  for (const file of moduleFiles) assert.doesNotMatch(read(file), /内置核心/, file)
})

test('配置入口只显示当前实例，旧账号覆盖和运行方案入口已移除', () => {
  for (const file of [...shellFiles, ...moduleFiles, 'client/core/ui/PluginControls.tsx'])
    assert.doesNotMatch(read(file), /AdapterScopeStrip|RuntimeProfiles|botOverrides|activeBotScope|group-roles/)
  assert.doesNotMatch(read('src/core/module/loader.ts'), /botScoped/)
  assert.doesNotMatch(read('src/core/module/kernel/catalog.ts'), /botScoped/)
})

test('5. 离开未保存的页面默认聚焦留在此页，删除默认聚焦取消', async (t) => {
  const previous = globalThis.document
  const doc = globalThis.document = dialogDocument()
  t.after(() => {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  })
  const leave = askDialog({ title: '未保存', message: '有改动', discard: '撤销并离开', accept: '保存并离开' })
  const actions = doc.body.children[0].querySelector('div').children
  assert.deepEqual(actions.map(button => button.textContent), ['撤销并离开', '保存并离开', '留在此页'])
  assert.equal(doc.activeElement, actions[2])
  assert.match(doc.activeElement.className, /primary/)
  doc.activeElement.onclick()
  assert.equal((await leave).action, 'cancel')
  const remove = askDialog({ title: '删除配置', message: '确定要删除？', destructive: true, accept: '删除' })
  assert.equal(doc.activeElement.textContent, '取消')
  doc.activeElement.onclick()
  assert.equal((await remove).action, 'cancel')
})

test('6. Koishi 风格常驻「⋯」字段菜单（编辑 JSON / 撤销更改 / 恢复默认值）与 browser.useDshSidebar 绑定', () => {
  const controlsSrc = read('client/core/ui/SettingsField.tsx')
  const dialogSrc = read('client/core/ui/dialog.ts')
  const browserPanelSrc = read('packages/modules/browser/web/Panel.tsx')
  const panelSrc = read('client/shell/PanelContent.tsx')

  assert.ok(controlsSrc.includes('FieldSaved'), 'Controls 应提供已保存基线上下文 FieldSaved')
  assert.ok(controlsSrc.includes('<span>编辑 JSON</span>'), '密码和普通字符串共用编辑 JSON 菜单')
  assert.ok(dialogSrc.includes("h3.textContent = '编辑 JSON'"), '密码和普通字符串共用编辑 JSON 标题')
  assert.ok(controlsSrc.includes('撤销更改'), '菜单应包含「撤销更改」')
  assert.ok(controlsSrc.includes('恢复默认值'), '菜单应包含「恢复默认值」')
  assert.ok(dialogSrc.includes('export function editJsonDialog'), 'dialog.ts 应导出 editJsonDialog')
  assert.ok(dialogSrc.includes('复制到剪贴板'), 'JSON 编辑器弹窗应包含「复制到剪贴板」')
  assert.ok(dialogSrc.includes('保存更改'), 'JSON 编辑器弹窗应包含「保存更改」')
  assert.match(
    browserPanelSrc,
    /BoundField\s+path="browser\.useDshSidebar"/,
    'useDshSidebar 应包裹在 BoundField 中从而拥有右侧菜单',
  )
  assert.match(panelSrc, /<FieldSaved\.Provider\b/)
})

test('7 & 8. 人格插件提供「打开人格文件夹」按钮与 /personas/open 路由，且全局唤醒词彻底移除', async () => {
  assert.equal('wakeWords' in GLOBAL_CONFIG_DEFAULTS, false)
  assert.equal('wakeWords' in normalize({ wakeWords: ['旧词'] }), false)

  const personaPanelSrc = read('packages/modules/persona/web/Panel.tsx')
  assert.ok(personaPanelSrc.includes('打开人格文件夹'))
  assert.ok(personaPanelSrc.includes('/personas/open'))

  const routes = new Map()
  let openedDir = ''
  registerPersonaRoutes({
    http: {
      send: () => {},
      route: (path, handler) => routes.set(path, handler),
      query: () => ({}),
      readRaw: async () => Buffer.alloc(0),
      readBody: async () => ({}),
    },
    ctx: {},
    generate: async () => '',
    getConfig: () => normalize({}),
    bridge: {},
    use: () => null,
    hub: {},
    setConfig: () => {},
    log: { info() {}, warn() {}, debug() {}, error() {} },
    community: {},
    openFolder: async (dir) => {
      openedDir = dir
      return { ok: true, dir }
    },
  })
  assert.ok(routes.has('/personas/open'), '应注册 /personas/open 路由')
  const res = await routes.get('/personas/open')({ method: 'POST' }, {})
  assert.equal(res.ok, true)
  assert.equal(openedDir, personaDir())
})

test('10. 操作反馈统一顶部居中，不再渲染底部重复打勾浮层', () => {
  const feedbackCss = read('client/core/ui/visuals.css')
  const panelSrc = shellFiles.map(read).join('\n')
  assert.ok(!panelSrc.includes('v2-saved'), 'Panel 不再渲染底部 .v2-saved 浮层')
  assert.match(feedbackCss, /\.ab-feedback\s*\{[\s\S]*?top:\s*max\(16px,\s*env\(safe-area-inset-top\)\)/)
})

test('11. 前端性能优化：移除顶层 :has(...)、静态标识和系统减少动态效果', () => {
  for (const cssFile of [
    'client/core/ui/brand-mark.css',
    'client/core/ui/console-controls.css', 'client/core/ui/field-actions.css',
    'client/core/ui/tide.css',
  ]) {
    const css = read(cssFile)
    assert.doesNotMatch(css, /\.ab-root:has\(/, `${cssFile} 不应再使用顶层 .ab-root:has(...)`)
  }
  const panelSrc = shellFiles.map(read).join('\n')
  assert.match(panelSrc, /data-saved=/)
  assert.doesNotMatch(panelSrc, /data-sandbox=/, '独立的沙盒页面不应切换整个面板的布局')
  assert.doesNotMatch(panelSrc, /data-(reduced|full)-motion=|aurabot\.animations/)

  const brandMarkSrc = read('client/core/ui/BrandMark.tsx')
  assert.doesNotMatch(brandMarkSrc, /pointermove|requestAnimationFrame|setInterval/)

  const appearanceSrc = read('client/tabs/appearance/Panel.tsx')
  assert.doesNotMatch(appearanceSrc, /精简动效|减少动态效果|界面动效|背景光影/)
  for (const sheet of [
    'client/tabs/overview/companion.css', 'client/core/ui/canvas-theme.css', 'client/core/ui/panel-motion.css',
    'client/core/ui/canvas-panels.css', 'client/core/ui/canvas-navigation.css',
    'client/core/ui/canvas-reveal.css', 'client/core/ui/canvas-responsive.css',
    'client/affectui/segments.css', 'client/affectui/dialog.css',
    'client/affectui/cover-flow.css', 'client/affectui/components.css', 'client/affectui/canvas.css',
  ]) {
    assert.doesNotMatch(read(sheet), /prefers-reduced-motion|data-(reduced|full)-motion|\$\{/, sheet)
  }

  const map = new Map([
    ['aurabot.theme', 'mono'],
    ['aurabot.reducedMotion', '1'],
    ['aurabot.animations', '0'],
    ['aurabot.fullMotion', '1'],
  ])
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) }
  const appearance = readAppearance(storage)
  for (const key of ['reducedMotion', 'animations', 'fullMotion']) assert.equal(key in appearance, false)
})

test('12. 左侧绿色状态竖线仅在未保存改动(data-dirty)时亮起，保存后清除，且自定义面板全部接入', () => {
  const css = read('client/core/ui/console-controls.css')
  assert.doesNotMatch(
    css,
    /\.ab-setting-actions\[data-modified\]\)::before/,
    '保存后(data-modified)不应再保持绿色竖线',
  )
  assert.match(css, /\.ab-row\[data-dirty\]::before/, 'Row 支持直接通过 data-dirty 点亮绿色竖线')
  assert.match(
    css,
    /\.ab-setting-actions\[data-dirty\]\)::before/,
    'BoundField 未保存改动应点亮绿色竖线',
  )

  const controls = read('client/core/ui/SettingsField.tsx')
  assert.match(
    controls,
    /hasBaseline\s*=\s*hasSaved\s*\|\|\s*hasDefault/,
    'BoundField 在未落盘字段上也应能识别未保存改动',
  )
  assert.match(controls, /dirty=\{isDirty\}/)
  assert.match(read('client/core/ui/ControlLayout.tsx'), /data-dirty=\{dirty \? '' : undefined\}/)

  const purpose = read('packages/modules/purpose/web/Panel.tsx')
  assert.match(
    purpose,
    /<FieldSaved\.Provider\s+value=\{scopedSaved\}>/,
    '主动私聊自定义面板应向 BoundField 提供按账号作用域的已保存配置',
  )

  const memeWiki = read('packages/modules/meme-wiki/web/Panel.tsx')
  assert.match(
    memeWiki,
    /BoundField\s+path="ext\.meme-wiki\.maxSyncPages"/,
    '梗知识库自定义面板应接入 BoundField',
  )
})
