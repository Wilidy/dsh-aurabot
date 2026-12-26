import test from 'node:test'
import assert from 'node:assert/strict'
import { find, findAll, loadPanel } from '../helpers/panel-render.js'

test('主题共享一对明暗按钮，切换配色沿用明暗，单色插件不显示切换', () => {
  const ui = loadPanel(['Appearance'])
  const saved = []
  const colors = '#121212 #333 #444 #fff #ddd #ccc #111 #eee #dae #333'
  const props = {
    appearance: { scheme: 'default', accent: 'ocean', mode: 'dark', fontSize: 16 },
    changeAppearance: next => saved.push({ ...next }),
    extraThemes: {
      'ext-red': { name: '春联', mode: 'dark', colors, alternate: { mode: 'light', colors } },
      'ext-only': { name: '单色', mode: 'light', colors },
    },
  }
  const draw = () => ui.render('Appearance', props).tree
  const button = (tree, name) => find(tree, node => node.type === 'button' && node.props?.['aria-label'] === name)
  const tiles = tree => findAll(tree, node => node.props?.['data-palette']).map(node => node.props['data-palette'])
  const before = draw()
  assert.deepEqual([...tiles(before)], ['ocean', 'mono', 'ink', 'coffee', 'ext-red', 'ext-only'])
  assert.equal(button(before, '深色').props['aria-checked'], true)
  assert.equal(findAll(before, n => n.props?.['aria-label'] === '浅色').length, 1)
  assert.equal(findAll(before, node => node.props?.className === 'window-mini').length, 6)
  const after = draw()
  assert.deepEqual(tiles(after), tiles(before))
  assert.equal(saved.length, 0)
  button(after, '哈基米').props.onClick()
  button(after, '浅色').props.onClick()
  button(after, '春联').props.onClick()
  button(after, '单色').props.onClick()
  const single = ui.render('Appearance', { ...props, appearance: saved.at(-1) }).tree
  assert.equal(button(single, '深色'), null)
  assert.deepEqual(saved, [
    { ...props.appearance, accent: 'ink' },
    { ...props.appearance, mode: 'light' },
    { ...props.appearance, scheme: 'ext-red', mode: 'dark' },
    { ...props.appearance, scheme: 'ext-only', mode: 'light' },
  ])
})

test('主题快照准备期间立即反选，过时的回调不能覆盖最后一次选择', async () => {
  const ui = loadPanel(['Appearance'])
  const saved = []
  const { tree } = ui.render('Appearance', {
    appearance: { scheme: 'default', mode: 'dark', accent: 'ocean' },
    changeAppearance: value => saved.push(value),
  })
  let update
  let skipped = false
  const root = {
    ownerDocument: {
      documentElement: { dataset: {} },
      defaultView: { CSS: { supports: () => true } },
      startViewTransition(fn) {
        update = fn
        return { ready: Promise.resolve(), finished: Promise.resolve(), skipTransition() { skipped = true } }
      },
    },
    style: { removeProperty() {} },
  }
  tree.props.ref.current.closest = () => root
  const click = name => find(tree, node => node.type === 'button' && node.props?.['aria-label'] === name).props.onClick()
  click('哈基米')
  click('哦鲸鲸')
  assert.equal(skipped, true)
  await update()
  assert.deepEqual(saved, [])
  assert.deepEqual(root.ownerDocument.documentElement.dataset, {})
})

test('切页只移动固定渐变和内容层，连续切换回收旧动画并保留新动画', async () => {
  const ui = loadPanel(['revealPage'])
  ui.env.CSS = { supports: () => true }
  const animations = []
  function animate(frames, timing) {
    const done = Promise.withResolvers()
    const record = { frames, timing, finished: done.promise, finish: done.resolve, cancel() { this.cancelled = true } }
    animations.push(record)
    return record
  }
  const mask = { animate, dataset: {}, classList: { contains: key => key === 'ab-reveal-mask' } }
  const content = { parentElement: mask, animate, querySelector: () => ({ isConnected: true }) }
  const stop = ui.panelTest.revealPage(content, false)
  ui.panelTest.revealPage(content, false)
  stop()
  assert.equal(animations.length, 4)
  assert.ok(animations.slice(0, 2).every(a => a.cancelled))
  assert.ok(animations.slice(2).every(a => !a.cancelled))
  assert.ok(animations.every(a => a.frames.every(frame => Object.keys(frame).join() === 'transform')))
  assert.equal(animations[2].timing, animations[3].timing)
  assert.ok('revealing' in mask.dataset)
  animations[2].finish()
  await Promise.resolve()
  assert.ok(animations.every(a => a.cancelled))
  assert.equal('revealing' in mask.dataset, false)
})
