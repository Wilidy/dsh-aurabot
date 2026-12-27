import test from 'node:test'
import assert from 'node:assert/strict'
import { loadPanel, find, findAll, text } from '../helpers/panel-render.js'
import { themes } from '../../src/core/config/themes.ts'
import { validTheme } from '../../src/core/config/plugin-themes.ts'
import { twistFrame } from '../../client/core/ui/brand-motion.ts'
import { navigationBrand } from '../../client/tabs/system/theme-state.ts'

test('四套默认配色切换标识和深浅色，保留框架名称和版本名', () => {
  const { render } = loadPanel(['BrandMark'])
  for (const [accent, light, dark] of [
    ['ocean', '#0964e5', '#74a6ff'],
    ['mono', '#121213', '#f6f6f6'],
    ['ink', '#09b5b6', '#61e4d8'],
    ['coffee', '#ce613b', '#f29169'],
  ]) {
    for (const mode of ['light', 'dark']) {
      const brand = navigationBrand('default-' + mode, accent)
      assert.equal(brand.name, 'AuraBot')
      assert.equal(brand.subtitle, 'Canvas')
      const { tree } = render('BrandMark', { brand })
      const svg = find(tree, n => n.type === 'svg')
      assert.equal(svg.props.viewBox, '0 0 24 24')
      const color = mode === 'light' ? light : dark
      if (accent === 'ink') {
        const stops = findAll(svg, n => n.type === 'stop')
        assert.equal(stops.length, 4)
        assert.equal(stops[0].props.stopColor, color)
        const gradient = find(svg, n => n.type === 'linearGradient')
        assert.equal(find(svg, n => n.type === 'path').props.fill, 'url(#' + gradient.props.id + ')')
      } else {
        assert.equal(svg.props.stroke || svg.props.fill, color)
      }
    }
  }
})

test('扩展配色可以只替换图标，另一模式继承文字并覆盖图标', () => {
  const icon = [{ d: 'M12 2L22 21H2Z', fill: '#ffeeaa' }]
  const id = 'ext-spring'
  const theme = {
    ...themes['mono-dark'], brand: { name: '小鲸鱼', subtitle: '新春', icon },
    alternate: { ...themes['mono-light'], brand: { icon: [{ ...icon[0], fill: '#cc2233' }] } },
  }
  assert.ok(validTheme(id, theme))
  const { store, env, panelTest } = loadPanel(['usePanelPreferences'])
  store.set('aurabot.theme', id)
  store.set('aurabot.mode', 'light')
  env.window.addEventListener = () => {}
  const { brand } = panelTest.usePanelPreferences({ themes: { [id]: theme } })
  const { render, env: nav } = loadPanel(['NavBar'])
  nav.window.matchMedia = () => ({ matches: false, addEventListener() {} })
  nav.window.addEventListener = () => {}
  const tabs = [{ id: 'overview', label: '概览' }]
  const { tree } = render('NavBar', { brand, tabs, cur: tabs[0], go() {}, mark: () => null })
  const header = find(tree, n => n.type === 'header')
  assert.equal(text(header), '小鲸鱼新春')
  assert.equal(find(header, n => n.type === 'path').props.fill, '#cc2233')
  const defaults = navigationBrand(id, 'coffee', { icon })
  assert.equal(defaults.name, 'AuraBot')
  assert.equal(defaults.subtitle, 'Canvas')
  assert.equal(defaults.icon, icon)
})

test('两种模式的标识均只接受短文本和受限 SVG 路径', () => {
  for (const brand of [
    null, [], { name: '  ' }, { subtitle: 'a'.repeat(49) }, { icon: '<svg />' },
    { icon: [{ d: 'M0 0H1V1Z', fill: 'url(https://example.com)' }] },
  ]) {
    assert.equal(validTheme('ext-test', { ...themes['mono-dark'], brand }), false)
    assert.equal(validTheme('ext-test', {
      ...themes['mono-dark'], alternate: { ...themes['mono-light'], brand },
    }), false)
  }
})
test('扭转过渡首尾贴合原图和目标轮廓，中间各段有不同的曲率', () => {
  const circle = radius => Array.from({ length: 96 }, (_, i) => {
    const angle = 2 * Math.PI * i / 96
    return { x: 12 + radius * Math.cos(angle), y: 12 + radius * Math.sin(angle) }
  })
  const from = circle(10), to = circle(9)
  const frame = t => twistFrame(from, to, t).slice(7, -3).split('L').map(point => point.split(' ').map(Number))
  const start = frame(0), middle = frame(.5), end = frame(1)
  assert.equal(middle.length, from.length)
  for (let i = 0; i < from.length; i++) {
    const target = to[(i + 24) % 96]
    assert.ok(Math.hypot(start[i][0] - from[i].x, start[i][1] - from[i].y) < .01)
    assert.ok(Math.hypot(end[i][0] - target.x, end[i][1] - target.y) < .01)
  }
  const radii = middle.map(([x, y]) => Math.hypot(x - 12, y - 12))
  assert.ok(Math.max(...radii) - Math.min(...radii) > 1)
})
