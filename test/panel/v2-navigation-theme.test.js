import test from 'node:test'
import assert from 'node:assert/strict'
import {
  environmentReady,
  emptyOrder,
  mergedOrder,
  moveEntry,
  ordered,
  resetOrder,
  collapsedFor,
} from '../../client/core/nav-order.ts'
import { sidebarBounds, sidebarWidth } from '../../client/core/nav-resize.ts'
import { readAppearance, resolvedKey } from '../../client/tabs/system/theme-state.ts'
import { themes, tokens } from '../../src/core/config/themes.ts'
import { schemeIds } from '../../src/core/config/appearance-css.ts'

test('只自动收纳已正常运行且检测通过的内置环境服务', () => {
  const base = {
    builtin: true,
    enabled: true,
    running: 'builtin',
    serviceState: 'configured',
    id: 'browser',
  }
  for (const id of ['browser', 'ffmpeg', 'silk', 'python']) {
    assert.equal(environmentReady({ ...base, id }), true)
    assert.equal(environmentReady({ ...base, id, serviceState: 'ready' }), true)
  }
  for (const patch of [
    { id: 'voice' },
    { builtin: false },
    { running: null },
    { enabled: false },
    { serviceState: 'testing' },
    { serviceState: 'untested' },
    { serviceState: 'failed' },
  ])
    assert.equal(environmentReady({ ...base, ...patch }), false)
})

test('恢复顺序，保留手动排序，合并后来安装与已卸载的插件', () => {
  assert.deepEqual(mergedOrder(['b', 'a', 'c'], ['a', 'gone', 'b']), ['a', 'b', 'c'])
  const defaults = ['a', 'b', 'c'],
    base = emptyOrder()
  assert.equal(moveEntry(base, '插件', 'a', '服务', 'b', defaults), base)
  const next = moveEntry(base, '插件', 'c', '插件', 'a', defaults)
  assert.deepEqual(ordered(next, '插件', defaults), ['c', 'a', 'b'])
  assert.deepEqual(resetOrder(next, '插件'), base)
  assert.deepEqual(resetOrder({ ...next, groups: ['平台'] }), base)
})

test('窄屏抽屉始终展开，桌面只在用户手动收起时折叠且切页不自动收起', () => {
  for (const wide of [false, true])
    for (const manual of [null, false, true]) {
      assert.equal(collapsedFor(wide, true, manual), false)
      assert.equal(collapsedFor(wide, false, manual), manual === true)
    }
})

test('桌面侧栏默认 280px，拖动范围从 140px 到可用宽度的一半', () => {
  assert.deepEqual(sidebarBounds(1345), { min: 140, max: 672 })
  assert.equal(sidebarWidth(1345, null), 280)
  assert.equal(sidebarWidth(1345, -10), 140)
  assert.equal(sidebarWidth(1345, 900), 672)
  assert.equal(sidebarWidth(1345, 213), 213)
})

test('窄屏抽屉不超过半屏，窗口变宽后可恢复原先的宽度', () => {
  assert.equal(sidebarWidth(355, null), 177)
  assert.equal(sidebarWidth(355, 154), 154)
  assert.deepEqual(sidebarBounds(260), { min: 130, max: 130 })
  const preferred = 320
  assert.equal(sidebarWidth(480, preferred), 240)
  assert.equal(sidebarWidth(960, preferred), 320)
})

test('首次打开使用墨青默认主题', () => {
  const values = new Map()
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  }
  assert.equal(readAppearance(storage).scheme, 'default')
  assert.equal(readAppearance(storage).accent, 'ink')
})

test('首次打开迁移旧外观，保留旧值，后续只读取新方案', () => {
  const map = new Map([['aurabot.appearance', '{"palette":"rose","mode":"dark"}']])
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) }
  assert.deepEqual(readAppearance(storage), {
    scheme: 'default',
    mode: 'dark',
    accent: 'rose',
    reducedMotion: false,
  })
  map.set('aurabot.theme', 'nord')
  assert.equal(readAppearance(storage).scheme, 'nord')
  assert.ok(map.has('aurabot.appearance'))
})

function luminance(hex) {
  const [r, g, b] = hex
    .slice(1)
    .match(/../g)
    .map((x) => parseInt(x, 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function contrast(a, b) {
  const x = luminance(a),
    y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
test('12 套主题与默认明暗的色值完整，正文和状态文字对比度至少 4.5', () => {
  assert.equal(schemeIds.length, 12)
  assert.equal(resolvedKey({ scheme: 'mono', mode: 'system' }, true), 'mono-dark')
  assert.equal(resolvedKey({ scheme: 'mono', mode: 'light' }, true), 'mono-light')
  for (const [id, theme] of Object.entries(themes)) {
    const colors = theme.colors.split(' '),
      keys = tokens.split(' ')
    assert.equal(colors.length, keys.length)
    const c = Object.fromEntries(keys.map((k, i) => [k, colors[i]]))
    for (const [key, bg] of [
      ['ink', 'surface'],
      ['sub', 'surface'],
      ['acc', 'surface'],
      ['ok', 'okBg'],
      ['warn', 'warnBg'],
      ['err', 'errBg'],
      ['off', 'offBg'],
      ['accInk', 'accFill'],
    ]) {
      assert.ok(
        contrast(c[key], c[bg]) >= 4.5,
        id + ' ' + key + ' / ' + bg + ' = ' + contrast(c[key], c[bg]),
      )
    }
  }
})
