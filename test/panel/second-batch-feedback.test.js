import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalize } from '../../src/core/config/index.ts'
import { GLOBAL_CONFIG_DEFAULTS } from '../../src/core/config/global.ts'
import { supportsAdapterScope } from '../../client/tabs/system/bot-scope-state.ts'
import { readAppearance } from '../../client/tabs/system/theme-state.ts'
import * as personaMod from '../../packages/modules/persona/index.ts'
import * as databaseMod from '../../packages/modules/database/index.ts'
import * as databaseSqliteMod from '../../packages/modules/database-sqlite/index.ts'
import * as loggerMod from '../../packages/modules/logger/index.ts'
import * as llmMod from '../../packages/modules/llm/index.ts'
import { registerPersonaRoutes } from '../../packages/app/panel/agent/personas.ts'
import { personaDir } from '../../src/persona/personas.ts'

const read = (rel) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8')

test('1. 侧边栏平滑动画 & 2. 内置锁定插件不显示「内置核心」文案', () => {
  const tideCss = read('client/core/ui/tide.css')
  assert.match(tideCss, /transition:\s*grid-template-columns\s+220ms/)
  assert.match(tideCss, /\.v2-nav[\s\S]*?overflow:\s*hidden/)

  const pluginControls = read('client/core/ui/PluginControls.tsx')
  const modulePanels = read('client/tabs/system/ModulePanels.tsx')
  assert.ok(!pluginControls.includes('内置核心'), 'PluginControls 不应显示内置核心提示语')
  assert.ok(!modulePanels.includes('内置核心'), 'ModulePanels 不应显示内置核心提示语')
})

test('3 & 4. export const botScoped = false 协议生效，且大标题下方渲染醒目的 AdapterScopeStrip', () => {
  for (const [name, mod] of [
    ['persona', personaMod],
    ['database', databaseMod],
    ['database-sqlite', databaseSqliteMod],
    ['logger', loggerMod],
    ['llm', llmMod],
  ]) {
    assert.equal(mod.botScoped, false, `${name} 应具名导出 botScoped = false`)
  }
  assert.equal(supportsAdapterScope({ id: 'persona', kind: 'plugin', botScoped: false }), false)
  assert.equal(supportsAdapterScope({ id: 'custom-plugin', kind: 'plugin' }), true)
  assert.equal(supportsAdapterScope({ id: 'custom-plugin', kind: 'plugin', botScoped: true }), true)

  const loaderSrc = read('src/core/module/loader.ts')
  const catalogSrc = read('src/core/module/kernel/catalog.ts')
  const panelSrc = read('client/shell/Panel.tsx')
  const scopeBarSrc = read('client/tabs/system/BotScopeBar.tsx')
  assert.match(loaderSrc, /botScoped:\s*typeof mod\.botScoped === 'boolean'/)
  assert.match(catalogSrc, /botScoped:\s*def\.botScoped !== false/)
  assert.match(panelSrc, /<AdapterScopeStrip\b/)
  assert.ok(scopeBarSrc.includes('全部适配器'))
  assert.ok(scopeBarSrc.includes('为适配器单独配置'))
})

test('5. 未保存离开弹窗：右下角默认主按钮为「留在此页」而非「保存并离开」', () => {
  const dialogSrc = read('client/core/ui/dialog.ts')
  assert.match(
    dialogSrc,
    /\[\s*\['discard', options\.discard\],\s*\['accept', options\.accept \|\| '确定'\],\s*\['cancel', '留在此页'\],?\s*\]/,
    '三按钮顺序应把「留在此页」放在右下角最后一位',
  )
  assert.match(
    dialogSrc,
    /const primaryAction = options\.discard \? 'cancel' : 'accept'/,
    '存在 discard 按钮时应默认高亮并聚焦「留在此页」',
  )
})

test('6. Koishi 风格常驻「⋯」字段菜单（编辑 JSON / 撤销更改 / 恢复默认值）与 browser.useDshSidebar 绑定', () => {
  const controlsSrc = read('client/core/ui/Controls.tsx')
  const dialogSrc = read('client/core/ui/dialog.ts')
  const browserPanelSrc = read('packages/modules/browser/web/Panel.tsx')
  const panelSrc = read('client/shell/Panel.tsx')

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

test('7 & 8. 人格插件提供「打开人格卡文件夹目录」按钮与 /personas/open 路由，且全局唤醒词彻底移除', async () => {
  assert.equal('wakeWords' in GLOBAL_CONFIG_DEFAULTS, false)
  assert.equal('wakeWords' in normalize({ wakeWords: ['旧词'] }), false)

  const personaPanelSrc = read('packages/modules/persona/web/Panel.tsx')
  assert.ok(personaPanelSrc.includes('打开人格卡文件夹目录'))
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

test('10. 保存提示统一顶部居中单条 toast，不再渲染底部重复打勾浮层', () => {
  const tideCss = read('client/core/ui/tide.css')
  const panelSrc = read('client/shell/Panel.tsx')
  assert.ok(!panelSrc.includes('v2-saved'), 'Panel 不再渲染底部 .v2-saved 浮层')
  assert.match(tideCss, /\.ab-toast\s*\{[\s\S]*?top:\s*max\(16px,\s*env\(safe-area-inset-top\)\)/)
})

test('11. 前端性能优化：移除顶层 :has(...)、星图去掉 ctx.filter blur、保留鼠标跟随眼睛、支持精简动效开关', () => {
  for (const cssFile of [
    'client/core/ui/brand-mark.css',
    'client/core/ui/console-controls.css',
    'client/core/ui/tide.css',
  ]) {
    const css = read(cssFile)
    assert.doesNotMatch(css, /\.ab-root:has\(/, `${cssFile} 不应再使用顶层 .ab-root:has(...)`)
  }
  const panelSrc = read('client/shell/Panel.tsx')
  assert.match(panelSrc, /data-saved=/)
  assert.match(panelSrc, /data-sandbox=/)
  assert.match(panelSrc, /data-reduced-motion=/)

  const brandMarkSrc = read('client/core/ui/BrandMark.tsx')
  assert.match(brandMarkSrc, /pointermove/, '应保留鼠标跟随小眼睛')
  assert.match(
    brandMarkSrc,
    /hasRect\s*=\s*false[\s\S]*measure\s*=\s*\(\)/,
    '小眼睛应缓存边界矩形避免频繁重排',
  )

  const appearanceSrc = read('client/tabs/appearance/Panel.tsx')
  assert.ok(appearanceSrc.includes('精简动效'), '外观设置应提供「精简动效」开关')

  const map = new Map([
    ['aurabot.theme', 'mono'],
    ['aurabot.reducedMotion', '1'],
  ])
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) }
  assert.equal(readAppearance(storage).reducedMotion, true)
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

  const controls = read('client/core/ui/Controls.tsx')
  assert.match(
    controls,
    /hasBaseline\s*=\s*hasSaved\s*\|\|\s*hasDefault/,
    'BoundField 在未落盘字段上也应能识别未保存改动',
  )
  assert.match(controls, /data-dirty=\{dirty \? '' : undefined\}/)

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
