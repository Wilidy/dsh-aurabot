import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import {
  emptyOrder,
  mergedOrder,
  moveEntry,
  ordered,
  resetOrder,
} from '../../client/core/nav-order.ts'
import { sidebarBounds, sidebarWidth } from '../../client/core/nav-resize.ts'
import { activeAccent, readAppearance, resolvedKey, writeAppearance } from '../../client/tabs/system/theme-state.ts'
import { themes, tokens } from '../../src/core/config/themes.ts'
import { validTheme, themeVariant } from '../../src/core/config/plugin-themes.ts'
import { paletteCss, schemeIds } from '../../src/core/config/appearance-css.ts'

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

test('插件部件只作用于对应的主题，样式和 SVG 支持原有的校验限制', () => {
  const styles = Object.fromEntries(['button', 'dialog', 'distribution', 'segments', 'deck', 'feedback', 'pointerLight', 'disclosure', 'pending', 'retry', 'value', 'steps']
    .map(name => [name, { 'border-radius': '16px' }]))
  const candidate = { ...themes['mono-dark'], styles }
  assert.ok(validTheme('ext-check', candidate))
  const css = paletteCss(['ext-check', candidate])
  assert.match(css, /\.ab-root\[data-scheme="ext-check"\] dialog:is\(\.ab-dialog,\.ab-add-bot,\.ab-path-dialog,\.ab-welcome-appearance,\.v2-palette\)\{border-radius:16px\}/)
  for (const name of ['button', 'breakdown', 'segments', 'deck', 'toast', 'pointer-light', 'disclosure', 'pending', 'retry', 'value', 'steps'])
    assert.ok(css.includes('.ab-root[data-scheme="ext-check"] [data-ui="' + name + '"]{border-radius:16px}'))
  for (const styles of [{ unknown: {} }, { feedback: { position: 'fixed' } }, { button: { background: 'url(a)' } }])
    assert.equal(validTheme('ext-check', { ...candidate, styles }), false)
})

test('桌面侧栏默认 221px，拖动范围从 140px 到可用宽度的一半', () => {
  assert.deepEqual(sidebarBounds(1345), { min: 140, max: 672 })
  assert.equal(sidebarWidth(1345, null), 221)
  assert.equal(sidebarWidth(1345, 266), 266)
  assert.equal(sidebarWidth(1345, -10), 140)
  assert.equal(sidebarWidth(1345, 900), 672)
  assert.equal(sidebarWidth(1345, 213), 213)
})

test('窄桌面侧栏不超过半屏，窗口变宽后可恢复原先的宽度', () => {
  assert.equal(sidebarWidth(355, null), 177)
  assert.equal(sidebarWidth(355, 154), 154)
  assert.deepEqual(sidebarBounds(260), { min: 130, max: 130 })
  const preferred = 320
  assert.equal(sidebarWidth(480, preferred), 240)
  assert.equal(sidebarWidth(960, preferred), 320)
})

test('手机抽屉为四字菜单和操作按钮留足空间，旧的半屏偏好按新范围限制', () => {
  assert.deepEqual(sidebarBounds(320, true), { min: 244, max: 272 })
  assert.equal(sidebarWidth(320, null, true), 272)
  assert.equal(sidebarWidth(390, 160, true), 244)
  assert.equal(sidebarWidth(390, null, true), 280)
  assert.equal(sidebarWidth(640, 320, true), 320)
  assert.equal(sidebarWidth(260, null, true), 212)
})

test('首次打开使用哦鲸鲸深色，界面字体按浏览器保存', () => {
  const values = new Map()
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  }
  assert.equal(readAppearance(storage).scheme, 'default')
  const initial = readAppearance(storage)
  assert.equal(initial.accent, 'ocean')
  assert.equal(initial.mode, 'dark')
  for (const font of ['maple', 'deng', 'sans']) {
    writeAppearance(storage, { ...initial, font })
    assert.equal(readAppearance(storage).font, font)
  }
  values.set('aurabot.font', 'unknown')
  assert.equal(readAppearance(storage).font, undefined)
})

test('首次打开迁移旧外观，保留旧值，后续只读取新方案', () => {
  const map = new Map([['aurabot.appearance', '{"palette":"rose","mode":"dark"}']])
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) }
  assert.deepEqual(readAppearance(storage), {
    scheme: 'default',
    mode: 'dark',
    accent: 'rose',
  })
  map.set('aurabot.theme', 'nord')
  assert.equal(readAppearance(storage).scheme, 'nord')
  assert.ok(map.has('aurabot.appearance'))
})

test('四套内置主题分别支持手动浅色和深色', () => {
  const values = new Map()
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) }
  const css = readFileSync(new URL('../../src/core/config/appearance.css', import.meta.url), 'utf8')
  for (const accent of ['ocean', 'mono', 'ink', 'coffee']) {
    for (const mode of ['light', 'dark']) {
      writeAppearance(storage, { scheme: 'default', mode, accent })
      const saved = readAppearance(storage)
      assert.equal(saved.mode, mode)
      const key = resolvedKey(saved)
      assert.equal(key, 'default-' + mode)
      assert.equal(activeAccent(saved.accent, key), accent)
      const rule = css.split(`[data-scheme="${key}"][data-accent=${accent}]`)[1]?.split('}')[0]
      assert.ok(rule, key + '/' + accent)
      const c = Object.fromEntries([...rule.matchAll(/--([a-z-]+): (#[0-9a-f]{6});/gi)].map(([, k, v]) => [k, v]))
      for (const field of ['ink', 'sub', 'acc']) assert.ok(contrast(c[field], c.surface) >= 4.5, key + '/' + accent + '/' + field)
      assert.ok(contrast(c['acc-ink'], c['acc-fill']) >= 4.5)
    }
  }
})

test('旧跟随系统选项回退到深色，保留已选主题和字体', () => {
  const values = new Map([
    ['aurabot.theme', 'default'], ['aurabot.accent', 'coffee'],
    ['aurabot.mode', 'system'], ['aurabot.font', 'sans'],
  ])
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) }
  const saved = readAppearance(storage)
  assert.deepEqual(saved, { scheme: 'default', mode: 'dark', accent: 'coffee', font: 'sans' })
  assert.equal(resolvedKey(saved), 'default-dark')
  writeAppearance(storage, saved)
  assert.equal(values.get('aurabot.mode'), 'dark')
  assert.equal(resolvedKey({ ...saved, scheme: 'ext-rain' }, { 'ext-rain': {} }), 'ext-rain')
})

test('小克刷新后保持浅色，正文、按钮和状态文字对比度至少 4.5', () => {
  const map = new Map()
  const storage = { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) }
  writeAppearance(storage, { scheme: 'default', mode: 'light', accent: 'coffee' })
  const saved = readAppearance(storage)
  assert.equal(saved.accent, 'coffee')
  assert.equal(resolvedKey(saved), 'default-light')
  const css = readFileSync(new URL('../../src/core/config/appearance.css', import.meta.url), 'utf8')
  const rules = css.split('[data-scheme="default-light"][data-accent=coffee]')[1].split('}')[0]
  const colors = Object.fromEntries([...rules.matchAll(/--([a-z-]+): (#[0-9a-f]{6});/gi)].map(([, key, value]) => [key, value]))
  for (const key of ['ink', 'sub', 'acc']) assert.ok(contrast(colors[key], colors.canvas) >= 4.5)
  for (const key of ['ok', 'warn', 'err', 'off']) assert.ok(contrast(colors[key], colors[key + '-bg']) >= 4.5)
  assert.ok(contrast(colors['acc-ink'], colors['acc-fill']) >= 4.5)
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
test('标签使用成对的主题色，普通、运行、停用、警告和错误标签对比度至少 4.5', () => {
  const styles = readFileSync(new URL('../../client/core/ui/base-styles.css', import.meta.url), 'utf8')
  const accents = readFileSync(new URL('../../src/core/config/appearance.css', import.meta.url), 'utf8')
  const colors = rule => Object.fromEntries([...rule.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})/gi)]
    .map(([, key, value]) => [key, value]))
  const rules = ['', '.ok', '.dim', '.warn', '.err'].map(state => {
    const rule = styles.split('.ab-badge' + state + ' {')[1]?.split('}')[0]
    assert.ok(rule, state)
    const [, override, fg] = rule.match(/color: var\(--(badge-\w+), var\(--(\w+)\)\)/)
    const [, bg] = rule.match(/background: var\(--([\w-]+)\)/)
    return { state, override, fg, bg }
  })
  function check(id, palette) {
    for (const { state, override, fg, bg } of rules) {
      const ratio = contrast(palette[override] ?? palette[fg], palette[bg])
      assert.ok(ratio >= 4.5, id + ' .ab-badge' + state + ' = ' + ratio)
    }
  }
  for (const [id, theme] of Object.entries(themes)) {
    const base = colors(paletteCss([id, theme]))
    check(id, base)
    if (!id.startsWith('default-')) continue
    for (const accent of ['ocean', 'mono', 'ink', 'coffee']) {
      const rule = accents.split('[data-scheme="' + id + '"][data-accent=' + accent + ']')[1].split('}')[0]
      check(id + '/' + accent, { ...base, ...colors(rule) })
    }
  }
  for (const hex of ['#F6F6F6', '#141414', '#777777']) {
    const theme = { mode: 'dark', colors: tokens.split(' ').map(() => hex).join(' ') }
    check('ext-check/' + hex, colors(paletteCss(['ext-check', theme])))
  }
})

test('12 套主题与默认明暗的色值完整，正文和状态文字对比度至少 4.5', () => {
  assert.equal(schemeIds.length, 12)
  assert.equal(resolvedKey({ scheme: 'mono', mode: 'dark' }), 'mono-dark')
  assert.equal(resolvedKey({ scheme: 'mono', mode: 'light' }), 'mono-light')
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

test('主题接受旧色板和受限 SVG 路径，拒绝外链填充及超大图层', () => {
  const valid = artwork => validTheme('ext-check', { ...themes['mono-dark'], artwork })
  const path = { d: 'M0 0 L1600 0 L0 900 Z', fill: '#f0d7b6' }
  assert.ok(valid(undefined))
  assert.ok(valid([path]))
  assert.equal(valid([{ ...path, fill: 'url(#external)' }]), false)
  assert.equal(valid([{ ...path, d: '<svg />' }]), false)
  assert.equal(valid(Array(17).fill(path)), false)
})

test('扩展主题支持成对模式，拒绝同色模式及主题目录以外的图片', () => {
  const alternate = { ...themes['mono-light'], scene: '/ext/community/festival/theme/paper.svg' }
  const pair = { ...themes['mono-dark'], alternate }
  assert.ok(validTheme('ext-check', pair))
  const idleScene = '/ext/community/festival/theme/breeze.svg'
  assert.ok(validTheme('ext-check', { ...pair, alternate: { ...alternate, idleScene } }))
  assert.equal(validTheme('ext-check', { ...pair, idleScene }), false)
  for (const path of ['https://example.org/a.svg', '/ext/x/theme/../a.svg', '/ext/x/theme/a.webp'])
    assert.equal(validTheme('ext-check', { ...pair, alternate: { ...alternate, idleScene: path } }), false)
  assert.equal(themeVariant(pair, 'light'), alternate)
  assert.equal(themeVariant(pair, 'dark'), pair)
  assert.equal(validTheme('ext-check', { ...pair, alternate: themes['mono-dark'] }), false)
  for (const scene of ['https://example.org/a.webp', '/ext/x/theme/../a.svg', '/ext/x/theme/a.svg?param'])
    assert.equal(validTheme('ext-check', { ...pair, alternate: { ...alternate, scene } }), false)
})
